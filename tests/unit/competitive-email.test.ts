/** The queue of emails (migration 028): each is sent once, in order, and again after a failure. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { queueEmail } from "../../lib/pilot-server/auth";
import type { OutboxMessage } from "../../lib/pilot-server/store";
import { poolFor } from "../../lib/platform/database";
import { sendNextEmail } from "../../lib/production/email";
import { disposableSchema, testDatabaseUrl } from "../support/pg-fixture";

const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string; text: string }[], fail: "", options: {} as Record<string, unknown> }));
vi.mock("nodemailer", () => ({ default: { createTransport: (options: Record<string, unknown>) => ({ sendMail: async (message: { to: string; subject: string; text: string }) => {
  mail.options = options;
  if (mail.fail) throw new Error(mail.fail);
  mail.sent.push(message);
} }) } }));

const url = "https://vector.example/workspace?verify=secret-token";

describe.skipIf(!testDatabaseUrl)("emails", () => {
  let pool: pg.Pool;
  let database: string;

  const queue = async (to: string, type: OutboxMessage["type"] = "email-verification", payload: Record<string, string> = {}) => {
    const client = await pool.connect();
    try { await queueEmail(client, type, to, { url, ...payload }); } finally { client.release(); }
  };
  const row = async (to: string) => (await pool.query("SELECT type, attempts, claimed_at, sent_at, error_message, payload FROM vector_outbox WHERE recipient = $1", [to])).rows[0];
  const earlier = (to: string, interval: string, column = "claimed_at") => pool.query(`UPDATE vector_outbox SET ${column} = ${column} - $2::interval WHERE recipient = $1`, [to, interval]);

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "email"));
    vi.stubEnv("SESSION_SECRET", "email-test-secret-that-is-long-enough-123456");
    for (const [name, value] of Object.entries({ EMAIL_PROVIDER: "smtp", SMTP_HOST: "mail.example", SMTP_PORT: "587", SMTP_USER: "vector", SMTP_PASSWORD: "test", EMAIL_FROM: "vector@example.test" })) vi.stubEnv(name, value);
  }, 30_000);
  beforeEach(async () => { mail.sent.length = 0; mail.fail = ""; await pool.query("UPDATE vector_outbox SET sent_at = clock_timestamp() WHERE sent_at IS NULL"); });
  afterAll(async () => { vi.unstubAllEnvs(); if (database) await poolFor(database).end(); });

  it("sends each once, the oldest first, and stores them sealed", async () => {
    await queue("first@example.test");
    await queue("second@example.test", "password-reset");
    expect((await row("first@example.test")).payload).not.toContain("secret-token");
    expect([await sendNextEmail(pool), await sendNextEmail(pool), await sendNextEmail(pool)]).toEqual([true, true, false]);
    expect(mail.sent.map(message => message.to)).toEqual(["first@example.test", "second@example.test"]);
    expect(mail.sent[0]).toMatchObject({ from: "vector@example.test", subject: "Verify your Vector email", text: expect.stringContaining(url) });
    expect(mail.options).toMatchObject({ host: "mail.example", port: 587, secure: false, requireTLS: true });
    expect(await row("first@example.test")).toMatchObject({ attempts: 1, sent_at: expect.any(Date), error_message: null });
  });

  it("never gives one to two workers", async () => {
    for (let index = 0; index < 6; index++) await queue(`many-${index}@example.test`);
    const worker = async () => { while (await sendNextEmail(pool)) { /* everything that waits */ } };
    await Promise.all([worker(), worker(), worker()]);
    expect(mail.sent.map(message => message.to).sort()).toEqual(Array.from({ length: 6 }, (_, index) => `many-${index}@example.test`));
  });

  it("keeps one that could not be sent and tries again later, with longer and longer breaks", async () => {
    await queue("retry@example.test", "invitation", { inviter: "Ann" });
    mail.fail = "The mail server is away.";
    expect(await sendNextEmail(pool)).toBe(true);
    expect(await row("retry@example.test")).toMatchObject({ attempts: 1, sent_at: null, error_message: "The mail server is away." });
    expect(await sendNextEmail(pool)).toBe(false);
    await earlier("retry@example.test", "121 seconds");
    expect(await sendNextEmail(pool)).toBe(true);
    await earlier("retry@example.test", "121 seconds");
    expect(await sendNextEmail(pool)).toBe(false);
    await earlier("retry@example.test", "120 seconds");
    mail.fail = "";
    // Another one is not held up by it.
    await queue("other@example.test");
    expect([await sendNextEmail(pool), await sendNextEmail(pool), await sendNextEmail(pool)]).toEqual([true, true, false]);
    expect(mail.sent).toEqual([expect.objectContaining({ to: "retry@example.test", text: expect.stringContaining("invited to Vector by Ann") }), expect.objectContaining({ to: "other@example.test" })]);
    expect(await row("retry@example.test")).toMatchObject({ attempts: 3, error_message: null });
  });

  it("gives up after ten attempts, and does not send a link that has ended", async () => {
    await queue("never@example.test", "invitation");
    await pool.query("UPDATE vector_outbox SET attempts = 10 WHERE recipient = 'never@example.test'");
    for (const type of ["email-verification", "password-reset"] as const) await queue(`late-${type}@example.test`, type);
    await earlier("late-email-verification@example.test", "61 minutes", "created_at");
    await earlier("late-password-reset@example.test", "61 minutes", "created_at");
    await queue("late-wallet@example.test", "wallet-change", { address: "0xnew", replaces: "0xold" });
    await earlier("late-wallet@example.test", "3 days", "created_at");
    expect([await sendNextEmail(pool), await sendNextEmail(pool)]).toEqual([true, false]);
    expect(mail.sent.map(message => message.to)).toEqual(["late-wallet@example.test"]);
  });

  it("tells somebody whose address was used by a stranger what to do", async () => {
    await queue("stranger@example.test");
    await sendNextEmail(pool);
    expect(mail.sent[0].text).toContain("If it was not you, do not open it.");
  });

  it("names what is missing in the settings, and without a mail server records only that there was one", async () => {
    await queue("settings@example.test");
    vi.stubEnv("SMTP_HOST", "");
    await sendNextEmail(pool);
    expect((await row("settings@example.test")).error_message).toBe("SMTP email configuration is incomplete");
    vi.stubEnv("SMTP_HOST", "127.0.0.1");
    await earlier("settings@example.test", "1 hour");
    await sendNextEmail(pool);
    expect(mail.options).toMatchObject({ requireTLS: false });
    await pool.query("UPDATE vector_outbox SET sent_at = NULL WHERE recipient = 'settings@example.test'");
    mail.sent.length = 0;
    vi.stubEnv("SMTP_HOST", "mail.example");
    vi.stubEnv("EMAIL_PROVIDER", "pigeon");
    await earlier("settings@example.test", "1 hour");
    await sendNextEmail(pool);
    expect((await row("settings@example.test")).error_message).toBe("EMAIL_PROVIDER must be smtp or log");

    vi.stubEnv("EMAIL_PROVIDER", "log");
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await earlier("settings@example.test", "1 hour");
    await sendNextEmail(pool);
    const written = output.mock.calls.map(([text]) => String(text)).join("");
    output.mockRestore();
    expect(JSON.parse(written)).toEqual({ event: "email-delivery-simulated", type: "email-verification", to: "settings@example.test" });
    expect(mail.sent).toEqual([]);
    vi.stubEnv("EMAIL_PROVIDER", "smtp");
  });
});
