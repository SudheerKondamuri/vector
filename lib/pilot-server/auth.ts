import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import type { PilotUser } from "../pilot-types.ts";
import { PilotError } from "./errors.ts";
import { audit, getPilotStore, sha256, type OutboxMessage, type PilotState, type StoredSession, type StoredUser } from "./store.ts";
import { EXTERNAL_CREDENTIAL } from "../marketplace-access.ts";
import { credentials } from "./validation.ts";

import { addSession, countAttempt, findAccount, isInvited, recordAccountEvent, returnAttempt, sessionLookup, startRecovery, startSession, waitingEmails, type Bucket } from "./accounts.ts";
import { insertEmail } from "./identity-store.ts";
import { SESSION_COOKIE, accessToken, cookieToken, signUpTerms } from "../platform/request.ts";
export { SESSION_COOKIE, accessToken, cookieToken };
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const ATTEMPT_WINDOW = 15 * 60 * 1000;
const TOKEN_SECONDS = 60 * 60;

/** How often scrypt repeats its work: the least that OWASP recommends with 16 MiB. Older hashes have 1. */
const WORK = 5;

/** Two passwords at a time, the others wait: many sign-ins at once leave half of Node's four threads to files and name lookups. */
const lanes: Promise<unknown>[] = [Promise.resolve(), Promise.resolve()];
let turns = 0;

function derive(password: string, salt: string, work: number): Promise<Buffer> {
  const lane = turns++ % lanes.length;
  const run = lanes[lane].then(() => new Promise<Buffer>((resolve, reject) => {
    scrypt(password, Buffer.from(salt, "hex"), 64, { N: 16384, r: 8, p: work, maxmem: 64 * 1024 * 1024 }, (error, result) => error ? reject(error) : resolve(result));
  }));
  lanes[lane] = run.catch(() => undefined);
  return run;
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  return `scrypt$16384$8$${WORK}$${salt}$${(await derive(password, salt, WORK)).toString("hex")}`;
}

async function passwordMatches(password: string, storedHash?: string): Promise<boolean> {
  const [, , , storedWork, salt, hash] = storedHash?.split("$") ?? [];
  const work = Number(storedWork ?? WORK);
  const actual = await derive(password, salt ?? "0".repeat(32), work);
  const matches = timingSafeEqual(actual, Buffer.from(hash ?? "0".repeat(128), "hex")) && !!storedHash;
  // A refusal takes the same work for a new hash, an older one and an account that does not exist, so its time tells nothing.
  if (!matches && work < WORK) await derive(password, "0".repeat(32), WORK - work);
  return matches;
}

/** The hash to keep for a password that was just found right: the stored one, or a new one if that is from before. */
const renewed = async (password: string, storedHash: string) => storedHash.split("$")[3] === String(WORK) ? storedHash : hashPassword(password);

export function publicUser(user: StoredUser): PilotUser {
  return { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt, emailVerified: Boolean(user.emailVerifiedAt), ...(user.role === "admin" ? { isAdmin: true } : {}) };
}

const inviteOnly = () => signUpTerms() === "invitation";

function createToken(): string { return randomBytes(32).toString("base64url"); }

/** Queued emails hold links that sign somebody in, so a deployment seals them with a secret of its own. */
function outboxKey() {
  const secret = process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === "production" && (secret?.length ?? 0) < 32) throw new Error("SESSION_SECRET needs at least 32 characters.");
  return createHash("sha256").update(secret || "development-only-vector-outbox-key").digest();
}

function seal(value: Record<string, string>): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", outboxKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return `${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${ciphertext.toString("base64url")}`;
}

export function openOutboxPayload(value: string): Record<string, string> {
  const [ivText, tagText, ciphertextText] = value.split(".");
  if (!ivText || !tagText || !ciphertextText) throw new Error("Invalid outbox payload");
  const decipher = createDecipheriv("aes-256-gcm", outboxKey(), Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  const parsed = JSON.parse(Buffer.concat([decipher.update(Buffer.from(ciphertextText, "base64url")), decipher.final()]).toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.values(parsed).some(item => typeof item !== "string")) throw new Error("Invalid outbox payload");
  return parsed as Record<string, string>;
}

const sealedEmail = (type: OutboxMessage["type"], to: string, payload: Record<string, string>): OutboxMessage =>
  ({ id: randomUUID(), type, to, payload: { encrypted: seal(payload) }, createdAt: new Date().toISOString(), attempts: 0 });

function outbox(state: PilotState, type: OutboxMessage["type"], to: string, payload: Record<string, string>): void {
  state.outbox.push(sealedEmail(type, to, payload));
}

/** Puts an email in the queue as part of a transaction, so that it is sent if and only if the transaction commits. */
export function queueEmail(client: PoolClient, type: OutboxMessage["type"], to: string, payload: Record<string, string>): Promise<void> {
  return insertEmail(client, sealedEmail(type, to, payload));
}

export function queueTaskInvitation(state: PilotState, email: string, taskId: string, inviter: string): void {
  const invitationToken = createToken();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  state.invitations = state.invitations.filter(invitation => !(invitation.email === email && !invitation.usedAt));
  state.invitations.push({ id: randomUUID(), email, tokenHash: sha256(invitationToken), role: "member", taskId, createdAt: new Date().toISOString(), expiresAt });
  outbox(state, "invitation", email, { kind: "task-invitation", url: `${process.env.VECTOR_APP_ORIGIN || "http://localhost:3000"}/workspace?invite=${invitationToken}&view=tasks&task=${encodeURIComponent(taskId)}`, inviter });
}

function actionObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PilotError(400, "A JSON object is required.");
  return value as Record<string, unknown>;
}

function actionToken(value: unknown, key: string): string {
  const input = actionObject(value);
  if (Object.keys(input).some(name => name !== key)) throw new PilotError(400, "The request contains unsupported fields.");
  if (typeof input[key] !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(input[key] as string)) throw new PilotError(400, "The token is invalid or expired.");
  return input[key] as string;
}

function actionEmail(value: unknown): string {
  const input = actionObject(value);
  if (Object.keys(input).some(name => name !== "email")) throw new PilotError(400, "The request contains unsupported fields.");
  const email = normalizedActionEmail(input.email);
  if (!email) throw new PilotError(400, "Enter a valid email address.");
  return email;
}

function normalizedActionEmail(value: unknown): string | null {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? value.trim().toLowerCase() : null;
}

function actionPassword(value: unknown): { token: string; password: string } {
  const input = actionObject(value);
  if (Object.keys(input).some(name => !["token", "password"].includes(name))) throw new PilotError(400, "The request contains unsupported fields.");
  if (typeof input.token !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(input.token) || typeof input.password !== "string" || input.password.length < 12 || input.password.length > 256) throw new PilotError(400, "The token or password is invalid.");
  return { token: input.token, password: input.password };
}

export function sessionUser(state: PilotState, token?: string): PilotUser | null {
  if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
  const session = state.sessions.find(item => item.tokenHash === sha256(token) && Date.parse(item.expiresAt) > Date.now());
  const user = state.users.find(item => item.id === session?.userId);
  return user ? publicUser(user) : null;
}

/** The account that a session belongs to, or null. */
export async function currentUser(token?: string): Promise<PilotUser | null> {
  const lookup = await sessionLookup(token);
  if (!lookup) return sessionUser(await getPilotStore().read(), token);
  return lookup.external ? null : lookup.principal?.user ?? null;
}

/** The same as `requireUser`, without reading everybody's accounts for it. */
export async function requireSession(token?: string): Promise<PilotUser> {
  const user = await currentUser(token);
  if (!user) throw new PilotError(401, "Sign in to continue.");
  if (process.env.NODE_ENV === "production" && !user.emailVerified) throw new PilotError(403, "Verify your email before using the marketplace.");
  return user;
}

export function requireUser(state: PilotState, token?: string): PilotUser {
  const user = sessionUser(state, token);
  if (!user) throw new PilotError(401, "Sign in to continue.");
  const stored = state.users.find(item => item.id === user.id);
  if (process.env.NODE_ENV === "production" && !stored?.emailVerifiedAt) throw new PilotError(403, "Verify your email before using the marketplace.");
  return user;
}

function newSession(user: PilotUser): { token: string; session: StoredSession } {
  const now = Date.now();
  const token = createToken();
  return { token, session: { tokenHash: sha256(token), userId: user.id, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + SESSION_SECONDS * 1000).toISOString() } };
}

/** What is limited: signing in, creating an account, asking for a recovery email or for another link to confirm an address, and using such a link. */
type Operation = "login" | "register" | "recover" | "resend" | "confirm";

/**
 * Throttle buckets for one attempt.
 *
 * No bucket shared by every visitor can be exhausted cheaply, so one source's failures cannot lock everyone out.
 * A single targeted account can still be locked for a window: by 8 failures from anywhere when no trusted proxy is
 * configured, or by 40 failures spread over at least 5 sources behind one. Removing that needs a second factor such
 * as emailed unlock links or a challenge. `source` is the client address from a trusted proxy (`clientAddress`),
 * or null when none is configured; forwarding headers are never trusted otherwise.
 * - With a source: per source and account (stops guessing from one place), per account (caps guessing spread over
 *   many sources) and per source (stops one place spraying many accounts).
 * - Without a source: per account only.
 * - Always: a flood backstop per minute. It bounds password-hashing work and stored counters, and it is set high enough
 *   that reaching it takes a sustained flood rather than a handful of requests.
 */
export function attemptBuckets(operation: Operation, email: string, source: string | null): Bucket[] {
  const minute = 60_000;
  const day = 24 * 60 * minute;
  // Whoever asks for a recovery email may not be the one who gets it. A limit per address would let strangers use it up and keep the
  // owner out, so there is none: `startRecovery` sends nothing while a link that was just sent still works.
  if (operation === "recover") return [...(source ? [[`recover:source:${source}`, 20, ATTEMPT_WINDOW] as const] : []), ["recover:flood", 600, minute]];
  if (operation === "resend") return [[`resend:account:${email}`, 5, day]];
  // Links hold 32 random bytes. This limit is not against guessing, it bounds the work.
  if (operation === "confirm") return [...(source ? [[`confirm:source:${source}`, 30, ATTEMPT_WINDOW] as const] : []), ["confirm:flood", 600, minute]];
  if (operation === "login") return source
    ? [[`login:pair:${source}:${email}`, 8, ATTEMPT_WINDOW], [`login:account:${email}`, 40, ATTEMPT_WINDOW], [`login:source:${source}`, 60, ATTEMPT_WINDOW], ["login:flood", 300, minute]]
    : [[`login:account:${email}`, 8, ATTEMPT_WINDOW], ["login:flood", 300, minute]];
  return source
    ? [[`register:account:${email}`, 8, ATTEMPT_WINDOW], [`register:source:${source}`, 30, ATTEMPT_WINDOW], [`register:day:${source}`, 100, day], ["register:flood", 120, minute]]
    : [[`register:account:${email}`, 8, ATTEMPT_WINDOW], ["register:flood", 120, minute]];
}

/** Counts before any expensive work. Neither forged headers nor a restart get around it. */
async function reserveAttempt(operation: Operation, email: string, source: string | null): Promise<void> {
  const blocked = await countAttempt(attemptBuckets(operation, email, source));
  if (blocked) throw new PilotError(429, "Too many attempts. Try again later.", undefined, blocked);
}

/**
 * A correct password gives back the attempt it reserved on the account's own counters, so only failures accumulate
 * there and an owner signing in repeatedly is never locked out. Source and flood counters keep it: they bound how much
 * password hashing one place can cause, whatever the outcome.
 */
const refundAccountAttempt = (email: string, source: string | null) =>
  returnAttempt(attemptBuckets("login", email, source).map(([label]) => label).filter(label => label.endsWith(`:${email}`)));

export async function register(value: unknown, source: string | null = null): Promise<{ user: PilotUser; token: string }> {
  const input = credentials(value, true);
  await reserveAttempt("register", input.email, source);
  if (inviteOnly() && !(input.invitationToken && await isInvited(input.email, sha256(input.invitationToken)))) throw new PilotError(403, "This account requires a valid invitation.");
  const passwordHash = await hashPassword(input.password);
  return getPilotStore().mutate(state => {
    if (state.users.some(user => user.email === input.email)) throw new PilotError(409, "There is already an account with this address. Sign in, or choose “Forgot password” if you do not know its password.");
    if (state.users.length >= 10_000) throw new PilotError(503, "This pilot has reached its account capacity.");
    const invitation = input.invitationToken ? state.invitations.find(item => item.email === input.email && item.tokenHash === sha256(input.invitationToken!) && !item.usedAt && Date.parse(item.expiresAt) > Date.now()) : undefined;
    if (inviteOnly() && !invitation) throw new PilotError(403, "This account requires a valid invitation.");
    if (invitation) invitation.usedAt = new Date().toISOString();
    const verificationToken = createToken();
    const now = new Date().toISOString();
    const verifiedInDevelopment = process.env.NODE_ENV !== "production" && !inviteOnly();
    const stored: StoredUser = { id: randomUUID(), name: input.name!, email: input.email, passwordHash, role: invitation?.role || "member", createdAt: now, ...(verifiedInDevelopment ? { emailVerifiedAt: now } : { emailVerificationTokenHash: sha256(verificationToken), emailVerificationExpiresAt: new Date(Date.now() + TOKEN_SECONDS * 1000).toISOString(), emailVerificationSentAt: now }) };
    state.users.push(stored);
    const user = publicUser(stored);
    const { token, session } = newSession(user);
    addSession(state, session);
    if (!verifiedInDevelopment) outbox(state, "email-verification", input.email, { kind: "email-verification", url: `${process.env.VECTOR_APP_ORIGIN || "http://localhost:3000"}/workspace?verify=${verificationToken}` });
    audit(state, user, "", "account.created", "Account created and signed in.");
    return { user, token };
  });
}

export async function login(value: unknown, source: string | null = null): Promise<{ user: PilotUser; token: string }> {
  const input = credentials(value, false);
  await reserveAttempt("login", input.email, source);
  const stored = await findAccount("email", input.email);
  const matches = await passwordMatches(input.password, stored?.passwordHash);
  if (!stored || !matches) {
    if (stored) await recordAccountEvent(publicUser(stored), "auth.failed", "A sign-in attempt failed.");
    throw new PilotError(401, "Email or password is incorrect.");
  }
  const user = publicUser(stored);
  const { token, session } = newSession(user);
  if (!(await startSession(stored, user, session, await renewed(input.password, stored.passwordHash)))) throw new PilotError(401, "Email or password is incorrect.");
  await refundAccountAttempt(input.email, source);
  return { user, token };
}

/** The password again, before something that a stolen session must not be able to do. It counts against the limits for signing in. */
export async function confirmPassword(sessionToken: string | undefined, password: unknown, source: string | null): Promise<void> {
  if (typeof password !== "string" || !password || password.length > 256) throw new PilotError(400, "Enter your password.", { password: "Enter your password." });
  const user = await currentUser(sessionToken);
  if (!user) throw new PilotError(401, "Sign in to continue.");
  await reserveAttempt("login", user.email, source);
  if (!(await passwordMatches(password, (await findAccount("email", user.email))?.passwordHash))) {
    await recordAccountEvent(user, "auth.failed", "A password that was asked for again was wrong.");
    throw new PilotError(403, "That is not the password of this account.", { password: "That is not the password of this account." });
  }
  await refundAccountAttempt(user.email, source);
}

export async function logout(token?: string): Promise<void> {
  if (await currentUser(token)) await getPilotStore().mutate(state => {
    const user = sessionUser(state, token);
    if (token) state.sessions = state.sessions.filter(session => session.tokenHash !== sha256(token));
    if (user) audit(state, user, "", "auth.logout", "Signed out and invalidated this session.");
  });
}

export async function logoutAll(token?: string): Promise<void> {
  await getPilotStore().mutate(state => {
    const user = sessionUser(state, token);
    if (!user) throw new PilotError(401, "Sign in to continue.");
    state.sessions = state.sessions.filter(session => session.userId !== user.id);
    audit(state, user, "", "auth.logout-all", "All private sessions were invalidated.");
  });
}

export async function createInvitation(value: unknown, sessionToken?: string): Promise<{ email: string; token: string; expiresAt: string }> {
  const input = actionObject(value);
  if (Object.keys(input).some(name => !["email", "role"].includes(name))) throw new PilotError(400, "The request contains unsupported fields.");
  const email = normalizedActionEmail(input.email);
  if (!email) throw new PilotError(400, "Enter a valid email address.");
  const role = input.role === undefined ? "member" : input.role;
  if (role !== "member") throw new PilotError(400, "Only member invitations can be created from the application.");
  const state = await getPilotStore().read();
  const actor = requireUser(state, sessionToken);
  const storedActor = state.users.find(user => user.id === actor.id);
  if (storedActor?.role !== "admin") throw new PilotError(403, "Only workspace administrators can create invitations.");
  const invitationToken = createToken();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await getPilotStore().mutate(next => {
    const currentActor = requireUser(next, sessionToken);
    const currentStoredActor = next.users.find(user => user.id === currentActor.id);
    if (currentStoredActor?.role !== "admin") throw new PilotError(403, "Only workspace administrators can create invitations.");
    if (next.users.some(user => user.email === email)) throw new PilotError(409, "That email already has an account.");
    next.invitations = next.invitations.filter(invitation => !(invitation.email === email && !invitation.usedAt));
    next.invitations.push({ id: randomUUID(), email, tokenHash: sha256(invitationToken), role: "member", createdAt: new Date().toISOString(), expiresAt });
    outbox(next, "invitation", email, { kind: "invitation", url: `${process.env.VECTOR_APP_ORIGIN || "http://localhost:3000"}/workspace?invite=${invitationToken}`, inviter: currentActor.name });
    audit(next, actor, "", "invitation.created", `Invitation created for ${email}.`);
  });
  return { email, token: invitationToken, expiresAt };
}

export async function verifyEmail(value: unknown, source: string | null = null): Promise<{ user: PilotUser }> {
  const raw = actionToken(value, "token");
  await reserveAttempt("confirm", "", source);
  if (!(await findAccount("emailVerificationTokenHash", sha256(raw)))) throw new PilotError(400, "The verification link is invalid or expired.");
  return getPilotStore().mutate(state => {
    const user = state.users.find(item => item.emailVerificationTokenHash === sha256(raw) && !!item.emailVerificationExpiresAt && Date.parse(item.emailVerificationExpiresAt) > Date.now());
    if (!user) throw new PilotError(400, "The verification link is invalid or expired.");
    user.emailVerifiedAt = new Date().toISOString();
    delete user.emailVerificationTokenHash;
    delete user.emailVerificationExpiresAt;
    delete user.emailVerificationSentAt;
    const publicAccount = publicUser(user);
    audit(state, publicAccount, "", "account.email-verified", "Email address verified.");
    return { user: publicAccount };
  });
}

function requireQuietMinute(account: StoredUser): void {
  const wait = account.emailVerificationSentAt ? Date.parse(account.emailVerificationSentAt) + 60_000 - Date.now() : 0;
  if (wait > 0) throw new PilotError(429, "A verification email was sent recently. Check your inbox before requesting another.", undefined, Math.ceil(wait / 1000));
}

export async function resendVerification(sessionToken?: string): Promise<{ message: string }> {
  const user = await currentUser(sessionToken);
  const stored = user && await findAccount("email", user.email);
  if (!stored) throw new PilotError(401, "Sign in to continue.");
  if (stored.emailVerifiedAt) return { message: "Your email address is already verified." };
  requireQuietMinute(stored);
  await reserveAttempt("resend", stored.email, null);
  return getPilotStore().mutate(next => {
    const current = next.users.find(item => item.id === stored.id);
    if (!current) throw new PilotError(401, "Sign in to continue.");
    if (current.emailVerifiedAt) return { message: "Your email address is already verified." };
    requireQuietMinute(current);
    const token = createToken();
    const now = Date.now();
    current.emailVerificationTokenHash = sha256(token);
    current.emailVerificationExpiresAt = new Date(now + TOKEN_SECONDS * 1000).toISOString();
    current.emailVerificationSentAt = new Date(now).toISOString();
    outbox(next, "email-verification", current.email, { kind: "email-verification", url: `${process.env.VECTOR_APP_ORIGIN || "http://localhost:3000"}/workspace?verify=${token}` });
    return { message: "A new verification email is on its way." };
  });
}

export async function e2eMailbox(emailValue: string | null): Promise<{ messages: Array<{ type: OutboxMessage["type"]; url: string }> }> {
  if (process.env.VECTOR_E2E_MODE !== "true" || process.env.VECTOR_ALLOW_JSON_TEST_STORAGE !== "true") throw new PilotError(404, "Endpoint not found.");
  const email = normalizedActionEmail(emailValue);
  if (!email) throw new PilotError(400, "Enter a valid email address.");
  const messages = (await waitingEmails(email)).map(message => ({ type: message.type, url: openOutboxPayload(message.payload.encrypted || "").url }));
  return { messages: messages.filter(message => !!message.url) };
}

export async function forgotPassword(value: unknown, source: string | null = null): Promise<{ message: string }> {
  const email = actionEmail(value);
  await reserveAttempt("recover", email, source);
  const token = createToken();
  await startRecovery(sealedEmail("password-reset", email, { kind: "password-reset", url: `${process.env.VECTOR_APP_ORIGIN || "http://localhost:3000"}/workspace?reset=${token}` }), sha256(token));
  return { message: "If there is an account with this address, a link to set a new password arrives there within a minute. If you asked for one a short time ago, that link still works and no other is sent." };
}

export async function resetPassword(value: unknown, source: string | null = null): Promise<{ user: PilotUser }> {
  const input = actionPassword(value);
  await reserveAttempt("confirm", "", source);
  if (!(await findAccount("passwordResetTokenHash", sha256(input.token)))) throw new PilotError(400, "The reset link is invalid or expired.");
  const passwordHash = await hashPassword(input.password);
  return getPilotStore().mutate(state => {
    const user = state.users.find(item => item.passwordResetTokenHash === sha256(input.token) && !!item.passwordResetExpiresAt && Date.parse(item.passwordResetExpiresAt) > Date.now());
    if (!user) throw new PilotError(400, "The reset link is invalid or expired.");
    user.passwordHash = passwordHash;
    delete user.passwordResetTokenHash;
    delete user.passwordResetExpiresAt;
    // The link was sent to this address, so it also confirms it: also for somebody whose address was first used by a stranger.
    user.emailVerifiedAt ??= new Date().toISOString();
    delete user.emailVerificationTokenHash;
    delete user.emailVerificationExpiresAt;
    delete user.emailVerificationSentAt;
    state.sessions = state.sessions.filter(session => session.userId !== user.id);
    const publicAccount = publicUser(user);
    const revokedAt = new Date().toISOString();
    for (const credential of state.marketplaceCredentials) {
      if (credential.userId === user.id && !credential.revokedAt) {
        credential.revokedAt = revokedAt;
        audit(state, publicAccount, "", "auth.api-token-revoked", `Marketplace credential ${credential.id} revoked by account recovery.`);
      }
    }
    audit(state, publicAccount, "", "auth.password-reset", "Password reset and all sessions invalidated.");
    return { user: publicAccount };
  });
}

export function sessionCookie(request: Request, token?: string): string {
  const secure = new URL(request.url).protocol === "https:" || (process.env.NODE_ENV === "production" && process.env.VECTOR_E2E_MODE !== "true");
  return `${SESSION_COOKIE}=${token ?? ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? SESSION_SECONDS : 0}${secure ? "; Secure" : ""}`;
}
