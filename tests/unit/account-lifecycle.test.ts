import { scryptSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handlePilotRequest } from "../../lib/pilot-server/http";
import { confirmPassword, openOutboxPayload, sessionCookie } from "../../lib/pilot-server/auth";
import { SESSION_COOKIE } from "../../lib/platform/request";
import { sha256, getPilotStore } from "../../lib/pilot-server/store";

const origin = "http://localhost:3000";
const password = "synthetic account password 123!";
let dir: string;
async function request(path: string, data: unknown, cookie?: string) {
  return handlePilotRequest(new Request(`${origin}/api/pilot${path}`, { method: "POST",
    headers: { origin, "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(data) }));
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "vector-lifecycle-"));
  vi.stubEnv("VECTOR_DATA_DIR", dir);
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("VECTOR_STORAGE", "json");
  vi.stubEnv("VECTOR_APP_ORIGIN", origin);
  vi.stubEnv("VECTOR_SIGN_UP", "invitation");
  vi.stubEnv("SESSION_SECRET", "synthetic-lifecycle-secret-12345678901234567890");
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(dir, { recursive: true, force: true }); });

describe("invite-only account lifecycle", () => {
  it("keeps production email verification and Secure cookies enabled during browser tests", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VECTOR_ALLOW_JSON_TEST_STORAGE", "true");
    vi.stubEnv("VECTOR_E2E_MODE", "true");
    const token = "b".repeat(43);
    await getPilotStore().mutate(state => {
      state.invitations.push({ id: "invite-test-0002", email: "member@example.test", tokenHash: sha256(token), role: "member", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 100000).toISOString() });
    });
    const registration = await request("/auth/register", { name: "Member", email: "member@example.test", password, invitationToken: token });
    expect(registration.status).toBe(201);
    expect((await registration.json()).user.emailVerified).toBe(false);
    expect(registration.headers.get("set-cookie")).not.toContain("; Secure");
    const cookie = registration.headers.get("set-cookie")!.split(";")[0];
    expect((await request("/auth/api-tokens", { name: "CLI", scopes: ["tasks:read"] }, cookie)).status).toBe(403);
    expect(sessionCookie(new Request("https://vector.example/api/pilot/auth"), token)).toContain("; Secure");
  });

  it("does not allow a public deployment to select test JSON storage", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VECTOR_APP_ORIGIN", "https://vector.example");
    vi.stubEnv("VECTOR_ALLOW_JSON_TEST_STORAGE", "true");
    vi.stubEnv("VECTOR_E2E_MODE", "false");
    vi.stubEnv("DATABASE_URL", "");
    expect(() => getPilotStore()).toThrow(/Production storage/);
  });

  it("denies signup without a single-use invitation for the exact email", async () => {
    const response = await request("/auth/register", { name: "Member", email: "member@example.test", password });
    expect(response.status).toBe(403);
    expect((await getPilotStore().read()).users).toHaveLength(0);
  });

  it("uses email-bound invitations, rotates verification links and resets credentials", async () => {
    const token = "a".repeat(43);
    await getPilotStore().mutate(state => {
      state.invitations.push({ id: "invite-test-0001", email: "member@example.test", tokenHash: sha256(token), role: "member", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 100000).toISOString() });
    });
    expect((await request("/auth/register", { name: "Member", email: "another@example.test", password, invitationToken: token })).status).toBe(403);
    const response = await request("/auth/register", { name: "Member", email: "member@example.test", password, invitationToken: token });
    expect(response.status).toBe(201);
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    const state = await getPilotStore().read();
    expect(state.users[0].emailVerifiedAt).toBeUndefined();
    expect(state.invitations[0].usedAt).toBeDefined();
    expect(state.outbox).toHaveLength(1);
    expect(state.users[0].emailVerificationSentAt).toBeDefined();
    expect(JSON.stringify(state)).not.toContain(token);
    const originalVerificationUrl = openOutboxPayload(state.outbox[0].payload.encrypted).url;
    const originalVerificationToken = new URL(originalVerificationUrl).searchParams.get("verify");
    expect((await request("/auth/resend-verification", {}, cookie)).status).toBe(429);
    await getPilotStore().mutate(next => { next.users[0].emailVerificationSentAt = new Date(Date.now() - 61_000).toISOString(); });
    expect((await request("/auth/resend-verification", {}, cookie)).status).toBe(200);
    const latest = await getPilotStore().read();
    const verificationUrl = openOutboxPayload(latest.outbox.at(-1)!.payload.encrypted).url;
    const verificationToken = new URL(verificationUrl).searchParams.get("verify");
    expect(verificationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await request("/auth/verify-email", { token: originalVerificationToken })).status).toBe(400);
    const verified = await request("/auth/verify-email", { token: verificationToken });
    expect(verified.status).toBe(200);
    expect((await getPilotStore().read()).users[0].emailVerifiedAt).toBeDefined();
    expect((await request("/auth/verify-email", { token: verificationToken })).status).toBe(400);
    const apiResponse = await request("/auth/api-tokens", { name: "CLI before recovery", scopes: ["tasks:read"] }, cookie);
    expect(apiResponse.status).toBe(201);
    const apiToken = (await apiResponse.json()).token;
    await request("/auth/forgot-password", { email: "member@example.test" });
    const resetState = await getPilotStore().read();
    const resetUrl = openOutboxPayload(resetState.outbox.at(-1)!.payload.encrypted).url;
    const resetToken = new URL(resetUrl).searchParams.get("reset");
    expect((await request("/auth/reset-password", { token: resetToken, password: "replacement password 123!" })).status).toBe(200);
    expect((await request("/auth/reset-password", { token: resetToken, password: "replacement password 456!" })).status).toBe(400);
    expect((await request("/auth/logout-all", {}, cookie)).status).toBe(401);
    const bearerRead = await handlePilotRequest(new Request(`${origin}/api/pilot/tasks`, { headers: { authorization: `Bearer ${apiToken}` } }));
    expect(bearerRead.status).toBe(401);
    expect((await request("/auth/login", { email: "member@example.test", password: "replacement password 123!" })).status).toBe(200);
  });

  it("refuses expired invitations before creating an account", async () => {
    const token = "c".repeat(43);
    await getPilotStore().mutate(state => {
      state.invitations.push({ id: "invite-test-0003", email: "member@example.test", tokenHash: sha256(token), role: "member", createdAt: new Date(Date.now() - 100000).toISOString(), expiresAt: new Date(Date.now() - 1).toISOString() });
    });
    expect((await request("/auth/register", { name: "Member", email: "member@example.test", password, invitationToken: token })).status).toBe(403);
    expect((await getPilotStore().read()).users).toHaveLength(0);
  });

  it("reset requests do not disclose account membership", async () => {
    const response = await request("/auth/forgot-password", { email: "absent@example.test" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ message: expect.stringMatching(/^If there is an account with this address, /) });
  });
});

describe("account requests that are refused", () => {
  // As stored by an earlier release, with less work.
  const salt = "5".repeat(32), stored = `scrypt$16384$8$1$${salt}$${scryptSync(password, Buffer.from(salt, "hex"), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex")}`;
  const user = (id: string, more: object = {}) => ({ id, name: "Member", email: `${id}@example.test`, createdAt: new Date().toISOString(), passwordHash: stored, role: "member" as const, ...more });
  const sessionOf = (id: string, token: string) => ({ tokenHash: sha256(token), userId: id, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 100_000).toISOString() });
  const cookieOf = (token: string) => `${SESSION_COOKIE}=${token}`;
  const [memberToken, adminToken] = ["m".repeat(43), "n".repeat(43)];
  const said = async (response: Response) => [response.status, (await response.json()).error];
  beforeEach(() => getPilotStore().mutate(state => {
    state.users.push(user("member-0001", { emailVerifiedAt: new Date().toISOString() }), user("admin-0001", { role: "admin", emailVerifiedAt: new Date().toISOString() }));
    state.sessions.push(sessionOf("member-0001", memberToken), sessionOf("admin-0001", adminToken));
  }));

  it("names what is wrong with links and addresses, and changes nothing", async () => {
    const before = JSON.stringify(await getPilotStore().read());
    const unsupported = [400, "The request contains unsupported fields."], link = [400, "The token is invalid or expired."];
    for (const [path, body, answer] of [
      ["verify-email", { token: "short" }, link], ["verify-email", { token: 7 }, link], ["verify-email", { token: "a".repeat(43), email: "x" }, unsupported],
      ["forgot-password", { email: "nobody" }, [400, "Enter a valid email address."]], ["forgot-password", { email: ["a@b.test"] }, [400, "Enter a valid email address."]],
      ["forgot-password", { email: "member-0001@example.test", to: "me" }, unsupported], ["reset-password", { token: "a".repeat(43), password, role: "admin" }, unsupported],
    ] as const) expect([path, body, await said(await request(`/auth/${path}`, body))]).toEqual([path, body, answer]);
    for (const body of [{ token: "short", password }, { token: "a".repeat(43), password: "too short" }, { token: "a".repeat(43), password: "x".repeat(257) }, { token: "a".repeat(43) }]) {
      expect((await request("/auth/reset-password", body)).status).toBe(400);
    }
    expect(JSON.stringify(await getPilotStore().read())).toBe(before);
  });

  it("lets only administrators invite, only members, and only people without an account", async () => {
    const invite = (body: unknown, token?: string) => request("/auth/invitations", body, token && cookieOf(token)).then(said);
    expect(await invite({ email: "new@example.test" })).toEqual([401, expect.any(String)]);
    expect(await invite({ email: "new@example.test" }, memberToken)).toEqual([403, "Only workspace administrators can create invitations."]);
    expect(await invite({ email: "new@example.test", role: "admin" }, adminToken)).toEqual([400, "Only member invitations can be created from the application."]);
    expect(await invite({ email: "new" }, adminToken)).toEqual([400, "Enter a valid email address."]);
    expect(await invite({ email: "new@example.test", name: "New" }, adminToken)).toEqual([400, "The request contains unsupported fields."]);
    expect(await invite({ email: "Member-0001@example.test" }, adminToken)).toEqual([409, "That email already has an account."]);
    expect((await getPilotStore().read()).invitations).toEqual([]);
    // A second invitation replaces the first one, so only the newest link works.
    const first = await (await request("/auth/invitations", { email: "new@example.test" }, cookieOf(adminToken))).json();
    const second = await (await request("/auth/invitations", { email: "new@example.test", role: "member" }, cookieOf(adminToken))).json();
    expect((await getPilotStore().read()).invitations.map(item => item.tokenHash)).toEqual([sha256(second.token)]);
    expect((await request("/auth/register", { name: "New", email: "new@example.test", password, invitationToken: first.token })).status).toBe(403);
    expect((await request("/auth/register", { name: "New", email: "new@example.test", password, invitationToken: second.token })).status).toBe(201);
  });

  it("sends no further verification email to a confirmed address or to nobody", async () => {
    expect((await request("/auth/resend-verification", {})).status).toBe(401);
    expect(await (await request("/auth/resend-verification", {}, cookieOf(memberToken))).json()).toEqual({ message: "Your email address is already verified." });
    expect((await getPilotStore().read()).outbox).toEqual([]);
  });

  it("asks for the password again, and counts and records wrong answers", async () => {
    const asked = (value: unknown, token: string | undefined = memberToken) => confirmPassword(token, value, null).then(() => "confirmed", error => [error.status, error.message]);
    for (const value of [undefined, "", 5, "x".repeat(257)]) expect(await asked(value)).toEqual([400, "Enter your password."]);
    expect(await confirmPassword(undefined, password, null).catch(error => error.status)).toBe(401);
    expect(await asked(password)).toBe("confirmed");
    expect(await asked("another password 123")).toEqual([403, "That is not the password of this account."]);
    const state = await getPilotStore().read();
    expect(state.events.filter(item => item.type === "auth.failed").map(item => item.message)).toEqual(["A password that was asked for again was wrong."]);
    // The right answer gave the account its attempt back. The limit for everybody together counts both.
    expect(state.attempts.map(item => item.count).sort()).toEqual([1, 2]);
  });

  it("keeps a recovery link that was just sent, and sends no second email", async () => {
    const ask = () => request("/auth/forgot-password", { email: "member-0001@example.test" });
    expect((await ask()).status).toBe(200);
    const { passwordResetTokenHash } = (await getPilotStore().read()).users[0];
    expect(passwordResetTokenHash).toBeDefined();
    expect((await ask()).status).toBe(200);
    const state = await getPilotStore().read();
    expect(state.users[0].passwordResetTokenHash).toBe(passwordResetTokenHash);
    expect(state.outbox.map(item => [item.to, item.type])).toEqual([["member-0001@example.test", "password-reset"]]);
  });

  it("ends every session of the account at once, and only with a session", async () => {
    expect((await request("/auth/logout-all", {})).status).toBe(401);
    expect((await request("/auth/logout-all", {}, cookieOf(memberToken))).status).toBe(200);
    expect((await getPilotStore().read()).sessions.map(item => item.userId)).toEqual(["admin-0001"]);
  });
});
