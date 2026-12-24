/**
 * Accounts on PostgreSQL (lib/pilot-server/accounts.ts, migration 028): what anybody can repeat reads and writes only its own rows,
 * attempts are counted exactly, and open sign-up cleans up after people who never confirm their address.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type pg from "pg";
import { configurationReport } from "../../lib/competitive/config";
import { countAttempt, isInvited, returnAttempt, sweepAccounts, type Bucket } from "../../lib/pilot-server/accounts";
import { attemptBuckets, confirmPassword, createInvitation, openOutboxPayload, queueEmail } from "../../lib/pilot-server/auth";
import { handlePilotRequest } from "../../lib/pilot-server/http";
import { getPilotStore, sha256 } from "../../lib/pilot-server/store";
import { poolFor } from "../../lib/platform/database";
import { signUpTerms } from "../../lib/platform/request";
import { handleVectorRequest } from "../../lib/vector/http";
import { disposableSchema, person, seedPeople, testDatabaseUrl } from "../support/pg-fixture";

const origin = "https://vector.example";
const password = "a password for the account tests";
const minute = 60_000;

function send(path: string, body?: unknown, { token, bearer, from = "203.0.113.1", method = body === undefined ? "GET" : "POST" }: { token?: string; bearer?: string; from?: string; method?: string } = {}) {
  return handlePilotRequest(new Request(`${origin}/api/pilot${path}`, { method, headers: { origin, "content-type": "application/json", "x-forwarded-for": from,
    ...(token ? { cookie: `vector_pilot_session=${token}` } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
}
const sessionOf = (response: Response) => /vector_pilot_session=([^;]+)/.exec(response.headers.get("set-cookie") ?? "")![1];

describe("who can sign up", () => {
  it("needs an invitation in production, unless the operator says otherwise", () => {
    expect(signUpTerms({ NODE_ENV: "production" })).toBe("invitation");
    expect(signUpTerms({ NODE_ENV: "production", VECTOR_SIGN_UP: "open" })).toBe("open");
    expect(signUpTerms({ NODE_ENV: "test" })).toBe("open");
    expect(signUpTerms({ VECTOR_SIGN_UP: "invitation" })).toBe("invitation");
    expect(() => signUpTerms({ VECTOR_SIGN_UP: "yes" })).toThrow(/"open" or "invitation"/);
  });

  it("is reported with the configuration, together with what it needs", () => {
    const problems = (env: Record<string, string>) => configurationReport({ NODE_ENV: "production", ...env }).problems.filter(line => line.startsWith("VECTOR_SIGN_UP"));
    expect(problems({ VECTOR_SIGN_UP: "yes" })).toHaveLength(1);
    expect(problems({ VECTOR_SIGN_UP: "open" })).toEqual([expect.stringContaining("EMAIL_PROVIDER=smtp"), expect.stringContaining("VECTOR_TRUSTED_PROXY_HOPS")]);
    expect(problems({ VECTOR_SIGN_UP: "open", EMAIL_PROVIDER: "smtp", VECTOR_TRUSTED_PROXY_HOPS: "1" })).toEqual([]);
    expect(problems({})).toEqual([]);
    expect(configurationReport({ NODE_ENV: "production", VECTOR_SIGN_UP: "open" }).notes).toContain("Anybody can create an account.");
  });

  it("lets nobody create accounts without end from one place", () => {
    const day = attemptBuckets("register", "a@example.test", "203.0.113.1").find(([label]) => label.startsWith("register:day:"));
    expect(day).toEqual(["register:day:203.0.113.1", 100, 24 * 60 * minute]);
  });
});

describe.skipIf(!testDatabaseUrl)("accounts on PostgreSQL", () => {
  let pool: pg.Pool;
  let database: string;
  const admin = person("acc-admin");

  /** An account made through the API, with a confirmed address. Each comes from a place of its own. */
  let count = 0;
  async function account(name = `person-${++count}`) {
    const email = `${name}@example.test`;
    const from = `198.51.100.${++count}`;
    vi.stubEnv("VECTOR_SIGN_UP", "open");
    const response = await send("/auth/register", { name, email, password }, { from });
    expect(response.status).toBe(201);
    const { user } = await response.json();
    await pool.query("UPDATE vector_accounts SET email_verified_at = now(), email_verification_token_hash = NULL, email_verification_expires_at = NULL, email_verification_sent_at = NULL WHERE id = $1", [user.id]);
    return { id: user.id as string, email, from, token: sessionOf(response) };
  }
  const signIn = (email: string, from: string, attempt = password) => send("/auth/login", { email, password: attempt }, { from });
  const links = async (email: string) => (await pool.query("SELECT payload FROM vector_outbox WHERE recipient = $1 ORDER BY created_at", [email])).rows.map(row => new URL(openOutboxPayload(row.payload).url));

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "accounts"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VECTOR_APP_ORIGIN", origin);
    vi.stubEnv("SESSION_SECRET", "account-test-secret-that-is-long-enough-123456");
    vi.stubEnv("VECTOR_TRUSTED_PROXY_HOPS", "1");
    await seedPeople([admin]);
    await pool.query("UPDATE vector_accounts SET role = 'admin' WHERE id = $1", [admin.id]);
  }, 30_000);
  afterEach(() => { vi.stubEnv("VECTOR_SIGN_UP", ""); });
  afterAll(async () => { vi.unstubAllEnvs(); if (database) await poolFor(database).end(); });

  it("loads all accounts for nobody who is not signed in, and not for signing in either", async () => {
    const who = await account();
    const holder = await pool.connect();
    try {
      // While somebody else holds this record, every request that needs it would wait.
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE vector_pilot_state IN ACCESS EXCLUSIVE MODE");
      expect(await (await send("/auth")).json()).toMatchObject({ user: null });
      expect(await (await send("/auth", undefined, { token: who.token })).json()).toMatchObject({ user: { id: who.id, email: who.email, emailVerified: true } });
      expect((await signIn(who.email, who.from, "a wrong password")).status).toBe(401);
      expect((await signIn("nobody@example.test", who.from)).status).toBe(401);
      const again = await signIn(who.email, who.from);
      expect(again.status).toBe(200);
      expect(await (await send("/auth", undefined, { token: sessionOf(again) })).json()).toMatchObject({ user: { id: who.id } });
      expect((await send("/auth/forgot-password", { email: who.email }, { from: who.from })).status).toBe(200);
      const unknown = randomBytes(32).toString("base64url");
      expect((await send("/auth/logout", {}, { token: unknown })).status).toBe(200);
      expect((await send("/auth/verify-email", { token: unknown })).status).toBe(400);
      expect((await send("/auth/reset-password", { token: unknown, password })).status).toBe(400);
      for (const path of ["/profile", "/auth/api-tokens", "/admin/reviewers", "/tasks", "/marketplace/tasks", "/nothing-here"]) {
        expect((await send(path)).status, path).toBe(401);
        expect((await send(path, undefined, { token: unknown })).status, path).toBe(401);
        expect((await send(path, undefined, { bearer: `vec_ext_${unknown}` })).status, path).toBe(401);
      }
      expect((await send("/auth", undefined, { bearer: `vec_ext_${unknown}` })).status).toBe(401);
      expect((await send("/auth/logout-all", {})).status).toBe(401);
    } finally { await holder.query("ROLLBACK"); holder.release(); }
  });

  it("renews a password hash from before when its owner signs in, and at no other time", async () => {
    const who = await account();
    const salt = randomBytes(16).toString("hex");
    const before = `scrypt$16384$8$1$${salt}$${scryptSync(password, Buffer.from(salt, "hex"), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex")}`;
    const work = /^scrypt\$16384\$8\$5\$/;
    const stored = async () => (await pool.query("SELECT password_hash FROM vector_accounts WHERE id = $1", [who.id])).rows[0].password_hash as string;
    const age = () => pool.query("UPDATE vector_accounts SET password_hash = $2 WHERE id = $1", [who.id, before]);
    expect(await stored()).toMatch(work);
    await age();
    expect((await signIn(who.email, who.from, "a wrong password")).status).toBe(401);
    await confirmPassword(who.token, password, who.from);
    await expect(confirmPassword(who.token, "a wrong password", who.from)).rejects.toMatchObject({ status: 403 });
    expect(await stored()).toBe(before);
    expect((await signIn(who.email, who.from)).status).toBe(200);
    const now = await stored();
    expect(now).toMatch(work);
    expect((await signIn(who.email, who.from)).status).toBe(200);
    expect(await stored()).toBe(now);
  });

  it("gives the account page's requests a budget of their own", async () => {
    const who = await account();
    vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", JSON.stringify({ discovery: 3 }));
    const statuses = [];
    for (let index = 0; index < 4; index++) statuses.push((await send("/profile", undefined, { token: who.token })).status);
    const refused = await send("/auth/api-tokens", undefined, { token: who.token });
    vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", "");
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    // Signing in and out does not depend on it.
    expect((await send("/auth", undefined, { token: who.token })).status).toBe(200);
  });

  describe("counting attempts", () => {
    const bucket = (label: string, limit: number, windowMs = 15 * minute): Bucket => [`${label}:${randomUUID()}`, limit, windowMs];
    const counted = async ([label]: Bucket) => (await pool.query("SELECT count FROM vector_auth_attempts WHERE key = $1", [sha256(label)])).rows[0]?.count ?? 0;

    it("counts in all of them or in none", async () => {
      const [small, large] = [bucket("small", 2), bucket("large", 100)];
      expect([await countAttempt([large, small]), await countAttempt([small, large])]).toEqual([0, 0]);
      const wait = await countAttempt([large, small]);
      expect(wait).toBeGreaterThan(14 * 60);
      expect(wait).toBeLessThanOrEqual(15 * 60);
      expect([await counted(small), await counted(large)]).toEqual([2, 2]);
    });

    it("lets exactly as many through as the limit says, however many come at once", async () => {
      const [one, other, shared] = [bucket("one", 8), bucket("other", 5), bucket("shared", 1000)];
      const waits = await Promise.all(Array.from({ length: 40 }, (_, index) => countAttempt(index % 2 ? [shared, one] : [other, shared])));
      expect(waits.filter(wait => wait === 0)).toHaveLength(13);
      expect([await counted(one), await counted(other), await counted(shared)]).toEqual([8, 5, 13]);
    });

    it("starts again when the window has ended, and takes back what was given back", async () => {
      const short = bucket("short", 1, 50);
      expect(await countAttempt([short])).toBe(0);
      expect(await countAttempt([short])).toBe(1);
      await new Promise(resolve => setTimeout(resolve, 80));
      expect(await countAttempt([short])).toBe(0);
      const lent = bucket("lent", 1);
      await countAttempt([lent]);
      await returnAttempt([lent[0]]);
      await returnAttempt([lent[0]]);
      expect(await counted(lent)).toBe(0);
      expect(await countAttempt([lent])).toBe(0);
      expect(await countAttempt([lent])).toBeGreaterThan(0);
    });
  });

  it("limits wrong passwords and not right ones, and records both", async () => {
    const who = await account();
    for (let index = 0; index < 10; index++) expect((await signIn(who.email, who.from)).status).toBe(200);
    for (let index = 0; index < 8; index++) expect((await signIn(who.email, who.from, "a wrong password")).status).toBe(401);
    const refused = await signIn(who.email, who.from);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await signIn(who.email, "198.51.100.250")).status).toBe(200);
    const { rows } = await pool.query("SELECT event_type, count(*)::int AS n FROM vector_audit_events WHERE resource_type = 'account' AND resource_id = $1 GROUP BY 1 ORDER BY 1", [who.id]);
    expect(rows).toEqual([{ event_type: "account.created", n: 1 }, { event_type: "auth.failed", n: 8 }, { event_type: "auth.login", n: 11 }]);
    await expect(pool.query("DELETE FROM vector_audit_events WHERE resource_id = $1", [who.id])).rejects.toThrow();
  });

  it("keeps eight sessions of an account, the newest ones", async () => {
    const who = await account();
    const tokens = [who.token];
    for (let index = 0; index < 8; index++) tokens.push(sessionOf(await signIn(who.email, who.from)));
    const valid = await Promise.all(tokens.map(async token => Boolean((await (await send("/auth", undefined, { token })).json()).user)));
    expect(valid).toEqual([false, true, true, true, true, true, true, true, true]);
    expect((await send("/auth/logout", {}, { token: tokens[8] })).status).toBe(200);
    expect(await (await send("/auth", undefined, { token: tokens[8] })).json()).toMatchObject({ user: null });
    expect(await (await send("/auth", undefined, { token: tokens[7] })).json()).toMatchObject({ user: { id: who.id } });
  });

  it("does not let a sign-in with the old password outlive a password reset that runs at the same time", async () => {
    const who = await account();
    const reset = await pool.connect();
    const newPassword = () => reset.query("UPDATE vector_accounts SET password_hash = (SELECT password_hash FROM vector_accounts WHERE id = $2) WHERE id = $1", [who.id, admin.id]);
    try {
      await reset.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await reset.query("SELECT FROM vector_accounts");
      expect((await signIn(who.email, who.from)).status).toBe(200);
      // The store starts over after this error, and then it also sees the new session.
      await expect(newPassword()).rejects.toMatchObject({ code: "40001" });
      await reset.query("ROLLBACK");

      // The other way around: the sign-in waits for the reset, and is refused.
      await reset.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await newPassword();
      const late = signIn(who.email, who.from);
      await new Promise(resolve => setTimeout(resolve, 400));
      await reset.query("COMMIT");
      expect((await late).status).toBe(401);
    } finally { reset.release(); }
  });

  it("answers a request for recovery the same way for everybody, and sends an email only to an account", async () => {
    const who = await account();
    const answers = await Promise.all([who.email, "unknown@example.test"].map(async email => (await send("/auth/forgot-password", { email }, { from: who.from })).text()));
    expect(answers[0]).toBe(answers[1]);
    expect(await links("unknown@example.test")).toEqual([]);
    const tokens = async () => (await links(who.email)).filter(link => link.searchParams.has("reset")).map(link => link.searchParams.get("reset"));
    const ask = async (from: string) => (await send("/auth/forgot-password", { email: who.email }, { from })).status;
    expect(await tokens()).toHaveLength(1);
    // Whoever keeps asking neither fills the mailbox, nor keeps the owner from getting a link, nor makes the owner's link stop working.
    expect(new Set(await Promise.all(Array.from({ length: 40 }, (_, index) => ask(`198.51.100.${index}`))))).toEqual(new Set([200]));
    expect(await tokens()).toHaveLength(1);
    const sentAgo = (minutes: number) => pool.query("UPDATE vector_accounts SET password_reset_expires_at = now() + make_interval(mins => 60 - $2) WHERE id = $1", [who.id, minutes]);
    for (const expected of [2, 3, 4, 5]) {
      await sentAgo(6);
      expect([await ask(who.from), (await tokens()).length]).toEqual([200, expected]);
    }
    // After five in a day the next one is sent when the link before it has ended.
    await sentAgo(50);
    expect([await ask(who.from), (await tokens()).length]).toEqual([200, 5]);
    await sentAgo(61);
    expect([await ask(who.from), (await tokens()).length]).toEqual([200, 6]);
    // Requests at the same moment send one email, also when there was none before.
    const busy = await account();
    await Promise.all(Array.from({ length: 10 }, (_, index) => send("/auth/forgot-password", { email: busy.email }, { from: `198.51.100.${100 + index}` })));
    expect((await links(busy.email)).filter(link => link.searchParams.has("reset"))).toHaveLength(1);
    // One place cannot ask without end, for whichever addresses.
    const greedy = [];
    for (let index = 0; index < 21; index++) greedy.push((await send("/auth/forgot-password", { email: `nobody-${index}@example.test` }, { from: "192.0.2.66" })).status);
    expect([greedy.slice(0, 20).every(status => status === 200), greedy[20]]).toEqual([true, 429]);
    const all = await tokens();
    // Only the newest link works, and it ends every session.
    expect((await send("/auth/reset-password", { token: all[4], password: "another password for it" }, { from: who.from })).status).toBe(400);
    expect((await send("/auth/reset-password", { token: all[5], password: "another password for it" }, { from: who.from })).status).toBe(200);
    expect(await (await send("/auth", undefined, { token: who.token })).json()).toMatchObject({ user: null });
    expect((await signIn(who.email, who.from)).status).toBe(401);
    expect((await signIn(who.email, who.from, "another password for it")).status).toBe(200);
  });

  it("creates an account that can do nothing until its address is confirmed", async () => {
    vi.stubEnv("VECTOR_SIGN_UP", "open");
    const response = await send("/auth/register", { name: "New", email: "new@example.test", password }, { from: "192.0.2.10" });
    expect(response.status).toBe(201);
    const token = sessionOf(response);
    expect(await response.json()).toMatchObject({ user: { emailVerified: false } });
    expect((await send("/auth/api-tokens", { name: "Agent", scopes: ["tasks:read"] }, { token })).status).toBe(403);
    expect((await send("/profile", undefined, { token })).status).toBe(403);
    const [first] = await links("new@example.test");
    expect(first.origin).toBe(origin);

    // Another link only after a minute, and few in a day. What is refused does not count.
    expect((await send("/auth/resend-verification", {}, { token })).status).toBe(429);
    const quiet = () => pool.query("UPDATE vector_accounts SET email_verification_sent_at = now() - interval '61 seconds' WHERE email = 'new@example.test'");
    const statuses = [];
    for (let index = 0; index < 6; index++) { await quiet(); statuses.push((await send("/auth/resend-verification", {}, { token })).status); }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);

    const sent = await links("new@example.test");
    expect(sent).toHaveLength(6);
    expect((await send("/auth/verify-email", { token: first.searchParams.get("verify") })).status).toBe(400);
    expect((await send("/auth/verify-email", { token: sent[5].searchParams.get("verify") })).status).toBe(200);
    expect((await send("/auth/api-tokens", { name: "Agent", scopes: ["tasks:read"] }, { token })).status).toBe(201);
    expect(await (await send("/auth/resend-verification", {}, { token })).json()).toEqual({ message: "Your email address is already verified." });
  });

  it("gives an address back to its owner when a stranger signed up with it", async () => {
    vi.stubEnv("VECTOR_SIGN_UP", "open");
    const stranger = await send("/auth/register", { name: "Stranger", email: "owner@example.test", password }, { from: "192.0.2.40" });
    expect(stranger.status).toBe(201);
    const from = "192.0.2.41";
    expect((await send("/auth/register", { name: "Owner", email: "owner@example.test", password: "the password of the owner" }, { from })).status).toBe(409);
    await send("/auth/forgot-password", { email: "owner@example.test" }, { from });
    const reset = (await links("owner@example.test")).at(-1)!.searchParams.get("reset");
    expect((await send("/auth/reset-password", { token: reset, password: "the password of the owner" }, { from })).status).toBe(200);
    // The link came to the address, so it is confirmed. The stranger is signed out, and the first link no longer does anything.
    expect(await (await signIn("owner@example.test", from, "the password of the owner")).json()).toMatchObject({ user: { emailVerified: true } });
    expect(await (await send("/auth", undefined, { token: sessionOf(stranger) })).json()).toMatchObject({ user: null });
    expect((await signIn("owner@example.test", from)).status).toBe(401);
    expect((await send("/auth/verify-email", { token: (await links("owner@example.test"))[0].searchParams.get("verify") }, { from })).status).toBe(400);
  });

  it("needs an invitation for exactly this address where people are invited", async () => {
    vi.stubEnv("VECTOR_SIGN_UP", "");
    const register = (email: string, invitationToken?: string) => send("/auth/register", { name: "Guest", email, password, ...(invitationToken ? { invitationToken } : {}) }, { from: "192.0.2.20" });
    expect(await (await send("/auth")).json()).toMatchObject({ access: { signUp: "invitation" } });
    expect((await register("guest@example.test")).status).toBe(403);
    const { token } = await createInvitation({ email: "guest@example.test" }, admin.session);
    expect([await isInvited("guest@example.test", sha256(token)), await isInvited("else@example.test", sha256(token)), await isInvited("guest@example.test", sha256("other"))]).toEqual([true, false, false]);
    expect((await register("else@example.test", token)).status).toBe(403);
    expect((await register("guest@example.test", token)).status).toBe(201);
    expect(await isInvited("guest@example.test", sha256(token))).toBe(false);
    const { token: old } = await createInvitation({ email: "late@example.test" }, admin.session);
    await getPilotStore().mutate(state => { state.invitations.find(item => item.email === "late@example.test")!.expiresAt = new Date(Date.now() - 1000).toISOString(); });
    expect(await isInvited("late@example.test", sha256(old))).toBe(false);
  });

  it("removes what has ended, and where anybody can sign up also accounts that were never confirmed", async () => {
    vi.stubEnv("VECTOR_SIGN_UP", "open");
    const register = async (name: string) => (await (await send("/auth/register", { name, email: `${name}@example.test`, password }, { from: "192.0.2.30" })).json()).user.id as string;
    const [stale, recent, named] = [await register("stale"), await register("recent"), await register("named")];
    const confirmed = await account("confirmed");
    await pool.query("UPDATE vector_accounts SET created_at = now() - interval '3 days' WHERE id = ANY($1)", [[stale, named, confirmed.id]]);
    // Something in the older record still refers to this one, so removing it would break that record.
    await pool.query("UPDATE vector_pilot_state SET payload = payload || jsonb_build_object('invitations', payload->'invitations' || jsonb_build_array(jsonb_build_object('note', $1::text)))", [named]);
    const client = await pool.connect();
    try { for (const to of ["old-email@example.test", "new-email@example.test"]) await queueEmail(client, "invitation", to, { url: origin }); } finally { client.release(); }
    await pool.query("UPDATE vector_outbox SET created_at = now() - interval '31 days' WHERE recipient = 'old-email@example.test'");
    await pool.query("INSERT INTO vector_auth_attempts VALUES ($1, 3, now() - interval '1 second'), ($2, 3, now() + interval '1 minute')", ["a".repeat(64), "b".repeat(64)]);
    await pool.query("UPDATE vector_account_sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1", [recent]);
    const ids = async () => (await pool.query("SELECT id FROM vector_accounts WHERE id = ANY($1)", [[stale, recent, named, confirmed.id]])).rows.map(row => row.id).sort();

    vi.stubEnv("VECTOR_SIGN_UP", "invitation");
    await sweepAccounts(pool);
    expect(await ids()).toEqual([stale, recent, named, confirmed.id].sort());
    expect((await pool.query("SELECT recipient FROM vector_outbox WHERE recipient LIKE '%-email@example.test'")).rows).toEqual([{ recipient: "new-email@example.test" }]);
    expect((await pool.query("SELECT key FROM vector_auth_attempts WHERE key = ANY($1)", [["a".repeat(64), "b".repeat(64)]])).rows).toEqual([{ key: "b".repeat(64) }]);
    expect((await pool.query("SELECT FROM vector_account_sessions WHERE user_id = $1", [recent])).rowCount).toBe(0);

    vi.stubEnv("VECTOR_SIGN_UP", "open");
    await sweepAccounts(pool);
    expect(await ids()).toEqual([recent, named, confirmed.id].sort());
    await pool.query("UPDATE vector_pilot_state SET payload = payload || jsonb_build_object('invitations', (SELECT jsonb_agg(i) FROM jsonb_array_elements(payload->'invitations') AS e(i) WHERE NOT i ? 'note'))");
    // The address is free again.
    expect((await send("/auth/register", { name: "Later", email: "stale@example.test", password }, { from: "192.0.2.31" })).status).toBe(201);
  });

  it("guards the older API in the same way", async () => {
    const who = await account();
    const older = "http://127.0.0.1:3000";
    for (const [name, value] of Object.entries({ NODE_ENV: "test", VECTOR_APP_ORIGIN: older, VECTOR_CHAIN_ID: "31337", VECTOR_ESCROW_ADDRESS: `0x${"a".repeat(40)}`, VECTOR_TOKEN_ADDRESS: `0x${"b".repeat(40)}` })) vi.stubEnv(name, value);
    const request = (token?: string) => handleVectorRequest(new Request(`${older}/api/vector/tasks`, { headers: token ? { cookie: `vector_pilot_session=${token}` } : {} }));
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE vector_pilot_state IN ACCESS EXCLUSIVE MODE");
      expect([(await request()).status, (await request(randomBytes(32).toString("base64url"))).status]).toEqual([401, 401]);
    } finally { await holder.query("ROLLBACK"); holder.release(); }
    vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", JSON.stringify({ discovery: 1 }));
    const statuses = [(await request(who.token)).status, (await request(who.token)).status];
    vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VECTOR_APP_ORIGIN", origin);
    expect(statuses).toEqual([200, 429]);
  });
});

describe.skipIf(!testDatabaseUrl)("migration 028 moves emails, events and counters out of the state record", () => {
  it("keeps every email and account event, and leaves the rest as it was", async () => {
    const { pool, database } = await disposableSchema(testDatabaseUrl!, "records");
    try {
      const schema = (await pool.query("SELECT current_schema() AS s")).rows[0].s;
      await pool.query(`DROP SCHEMA ${schema} CASCADE`);
      await pool.query(`CREATE SCHEMA ${schema}`);
      const migrations = (await readdir(join("db", "migrations"))).filter(file => /^\d+_.+\.sql$/.test(file)).sort();
      const apply = async (files: string[]) => { for (const file of files) await pool.query(await readFile(join("db", "migrations", file), "utf8")); };
      await apply(migrations.filter(file => file < "028"));
      const at = "2026-12-01T10:00:00.000Z";
      const message = (id: string, extra = {}) => ({ id: `message-${id}`, type: "invitation", to: `${id}@example.test`, payload: { encrypted: `sealed-${id}` }, createdAt: at, attempts: 0, ...extra });
      const event = (id: string, extra = {}) => ({ id: `event-0000${id}`, taskId: "", actorName: "Ann", type: "auth.login", message: `Event ${id}`, at, ...extra });
      await pool.query("UPDATE vector_pilot_state SET payload = payload || $1::jsonb", [JSON.stringify({
        outbox: [message("waiting"), message("sent", { sentAt: "2026-12-01T10:01:00.000Z", attempts: 2 }), message("failed", { attempts: 12, errorMessage: "No route." })],
        events: [event("1", { accountId: "account-0001" }), event("2"), event("3", { accountId: "account-0002" })],
        attempts: [{ key: "a".repeat(64), count: 3, resetAt: at }], invitations: [{ id: "kept-as-it-is" }],
      })]);
      await apply(migrations.filter(file => file >= "028"));
      expect((await pool.query("SELECT id, recipient, payload, attempts, sent_at, error_message FROM vector_outbox ORDER BY id")).rows).toEqual([
        { id: "message-failed", recipient: "failed@example.test", payload: "sealed-failed", attempts: 10, sent_at: null, error_message: "No route." },
        { id: "message-sent", recipient: "sent@example.test", payload: "sealed-sent", attempts: 2, sent_at: new Date("2026-12-01T10:01:00.000Z"), error_message: null },
        { id: "message-waiting", recipient: "waiting@example.test", payload: "sealed-waiting", attempts: 0, sent_at: null, error_message: null },
      ]);
      expect((await pool.query("SELECT resource_type, resource_id, event_type, message, created_at FROM vector_audit_events ORDER BY id")).rows).toEqual([
        { resource_type: "account", resource_id: "account-0001", event_type: "auth.login", message: "Event 1", created_at: new Date(at) },
        { resource_type: "account", resource_id: "account-0002", event_type: "auth.login", message: "Event 3", created_at: new Date(at) },
      ]);
      const { rows: [{ payload }] } = await pool.query("SELECT payload FROM vector_pilot_state");
      expect(payload).toMatchObject({ outbox: [], attempts: [], events: [event("2")], invitations: [{ id: "kept-as-it-is" }] });
    } finally { await poolFor(database).end(); }
  }, 30_000);
});
