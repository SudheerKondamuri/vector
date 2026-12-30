/**
 * Accounts, for what every page load needs and for what somebody without an account can ask for again and again. With PostgreSQL these
 * read and write only their own rows. The store's `read` and `mutate` handle all accounts at once, which takes a third to half a
 * second when there are 10,000. They remain for the rest of the account page, behind a small budget per account (`admitToAccounts`).
 */
import type { Pool } from "pg";
import type { PilotUser } from "../pilot-types.ts";
import { lookupToken, mayReview, type Lookup } from "../competitive/identity.ts";
import { poolFor, postgresSelected } from "../platform/database.ts";
import { signUpTerms } from "../platform/request.ts";
import { accountBy, insertAccountEvent, type AccountKey } from "./identity-store.ts";
import { audit, getPilotStore, sha256, type OutboxMessage, type PilotState, type StoredSession, type StoredUser } from "./store.ts";
import { unavailable } from "./errors.ts";
import type { MarketplaceScope } from "../marketplace-access.ts";
import { known } from "../platform/report.ts";

export type Bucket = readonly [label: string, limit: number, windowMs: number];

const MAX_SESSIONS = 8;
const database = () => postgresSelected() && process.env.DATABASE_URL ? poolFor(process.env.DATABASE_URL) : null;
const answered = <T>(run: Promise<T>) => run.catch((error: unknown) => { throw known(error, "accounts", unavailable()); });

/** The session's account. Null where the whole state has to be read for it, which is only the case for the JSON test storage. */
export function sessionLookup(token: string | undefined): Promise<Lookup> | null {
  const pool = database();
  return pool && answered(lookupToken(pool, token));
}

export async function findAccount(key: AccountKey, value: string): Promise<StoredUser | undefined> {
  const pool = database();
  return pool ? answered(accountBy(pool, key, value)) : (await getPilotStore().read()).users.find(user => user[key] === value);
}

/** Whether this address has an invitation that can still be used. */
export async function isInvited(email: string, tokenHash: string): Promise<boolean> {
  const pool = database();
  if (!pool) return (await getPilotStore().read()).invitations.some(item => item.email === email && item.tokenHash === tokenHash && !item.usedAt && Date.parse(item.expiresAt) > Date.now());
  const { rowCount } = await answered(pool.query(`SELECT FROM vector_pilot_state CROSS JOIN LATERAL jsonb_array_elements(payload->'invitations') AS e(i)
    WHERE i->>'email' = $1 AND i->>'tokenHash' = $2 AND NOT i ? 'usedAt' AND (i->>'expiresAt')::timestamptz > clock_timestamp()`, [email, tokenHash]));
  return Boolean(rowCount);
}

/** Whether an administrator gave this account the right to review. Null where the whole state has to be read for it. */
export function reviewerLookup(userId: string): Promise<boolean> | null {
  const pool = database();
  return pool && answered(mayReview(pool, userId));
}

/** The keys that an account made for its agents, and when each was used last. Null where the whole state has to be read for it. */
export async function credentialsOf(userId: string) {
  const pool = database();
  if (!pool) return null;
  const { rows } = await answered(pool.query<{ id: string; name: string; prefix: string; scopes: MarketplaceScope[]; created_at: Date; expires_at: Date; revoked_at: Date | null; last_used_at: Date | null }>(`SELECT c.id, c.name, c.prefix, c.scopes, c.created_at, c.expires_at, c.revoked_at, u.last_used_at
    FROM vector_marketplace_credentials c LEFT JOIN vector_credential_use u ON u.credential_id = c.id WHERE c.user_id = $1 ORDER BY c.created_at, c.id`, [userId]));
  return rows.map(row => ({ id: row.id, name: row.name, prefix: row.prefix, scopes: row.scopes, createdAt: row.created_at.toISOString(), expiresAt: row.expires_at.toISOString(), revokedAt: row.revoked_at?.toISOString(), lastUsedAt: row.last_used_at?.toISOString() ?? null }));
}

/** Counts an attempt in every bucket, or in none if one of them is full. Returns how many seconds to wait, or 0. */
export async function countAttempt(buckets: readonly Bucket[]): Promise<number> {
  const seconds = (until: number) => Math.max(1, Math.ceil((until - Date.now()) / 1000));
  const pool = database();
  if (pool) return answered(countRows(pool, buckets).then(until => until ? seconds(until.getTime()) : 0));
  return getPilotStore().mutate(state => {
    const now = Date.now();
    state.attempts = state.attempts.filter(attempt => Date.parse(attempt.resetAt) > now);
    const counters = buckets.map(([label, limit, windowMs]) => ({ key: sha256(label), limit, windowMs, found: state.attempts.find(attempt => attempt.key === sha256(label)) }));
    const full = counters.find(({ found, limit }) => found && found.count >= limit);
    if (full) return seconds(Date.parse(full.found!.resetAt));
    for (const { key, windowMs, found } of counters) {
      if (found) found.count++;
      else state.attempts.push({ key, count: 1, resetAt: new Date(now + windowMs).toISOString() });
    }
    return 0;
  });
}

async function countRows(pool: Pool, buckets: readonly Bucket[]): Promise<Date | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // One order for everybody, so that no two attempts wait for each other.
    const { rows } = await client.query<{ key: string; count: number; reset_at: Date }>(`INSERT INTO vector_auth_attempts AS a (key, count, reset_at)
      SELECT key, 1, clock_timestamp() + make_interval(secs => ms / 1000.0) FROM unnest($1::text[], $2::int[]) AS b(key, ms) ORDER BY key
      ON CONFLICT (key) DO UPDATE SET count = CASE WHEN a.reset_at > clock_timestamp() THEN a.count + 1 ELSE 1 END,
        reset_at = CASE WHEN a.reset_at > clock_timestamp() THEN a.reset_at ELSE EXCLUDED.reset_at END
      RETURNING key, count, reset_at`, [buckets.map(([label]) => sha256(label)), buckets.map(([, , ms]) => ms)]);
    const full = buckets.map(([label, limit]) => rows.find(row => row.key === sha256(label) && row.count > limit)).find(Boolean);
    await client.query(full ? "ROLLBACK" : "COMMIT");
    return full?.reset_at ?? null;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function returnAttempt(labels: readonly string[]): Promise<void> {
  const keys = labels.map(sha256);
  const pool = database();
  if (pool) await answered(pool.query("UPDATE vector_auth_attempts SET count = count - 1 WHERE count > 0 AND key IN (SELECT key FROM vector_auth_attempts WHERE key = ANY($1) ORDER BY key FOR UPDATE)", [keys]));
  else await getPilotStore().mutate(state => { for (const attempt of state.attempts) if (keys.includes(attempt.key) && attempt.count > 0) attempt.count--; });
}

/** Adds a session, and ends the oldest ones of the account beyond eight. */
export function addSession(state: PilotState, session: StoredSession): void {
  const valid = state.sessions.filter(item => Date.parse(item.expiresAt) > Date.now());
  const ended = valid.filter(item => item.userId === session.userId).slice(0, 1 - MAX_SESSIONS);
  state.sessions = [...valid.filter(item => !ended.includes(item)), session];
}

const SIGNED_IN = "Signed in with a new private session.";

/**
 * Signs in, if the password that was checked is still the account's, and keeps `hash` for it from now on. Not while a wallet change
 * waits: to the database a new hash is a new password, which stops that change (migration 027).
 */
export async function startSession(account: StoredUser, user: PilotUser, session: StoredSession, hash: string): Promise<boolean> {
  const pool = database();
  if (!pool) return getPilotStore().mutate(state => {
    const stored = state.users.find(item => item.id === account.id && item.passwordHash === account.passwordHash);
    if (!stored) return false;
    stored.passwordHash = hash;
    addSession(state, session);
    audit(state, user, "", "auth.login", SIGNED_IN);
    return true;
  });
  // The row is written even if the hash stays the same. A password reset that runs at the same moment writes the same row, so it has to
  // start over, and then it also ends this session.
  const { rowCount } = await answered(pool.query(`WITH account AS (UPDATE vector_accounts SET password_hash = CASE WHEN EXISTS (SELECT FROM vector_wallet_changes
          WHERE user_id = $1 AND cancelled_at IS NULL AND effective_at > clock_timestamp()) THEN password_hash ELSE $8 END
        WHERE id = $1 AND password_hash = $2 RETURNING id),
      ended AS (DELETE FROM vector_account_sessions WHERE user_id = (SELECT id FROM account) AND token_hash NOT IN (SELECT token_hash FROM vector_account_sessions
        WHERE user_id = $1 AND expires_at > clock_timestamp() ORDER BY created_at DESC, token_hash LIMIT $6)),
      event AS (INSERT INTO vector_audit_events (actor_id, resource_type, resource_id, event_type, message) SELECT id, 'account', id, 'auth.login', $7 FROM account)
    INSERT INTO vector_account_sessions (token_hash, user_id, created_at, expires_at) SELECT $3, id, $4, $5 FROM account`,
  [account.id, account.passwordHash, session.tokenHash, session.createdAt, session.expiresAt, MAX_SESSIONS - 1, SIGNED_IN, hash]));
  return Boolean(rowCount);
}

/** Records something about an account that changes nothing else. */
export async function recordAccountEvent(user: PilotUser, type: string, message: string): Promise<void> {
  const pool = database();
  if (pool) await answered(insertAccountEvent(pool, { accountId: user.id, type, message, at: new Date().toISOString() }));
  else await getPilotStore().mutate(state => audit(state, user, "", type, message));
}

/** How long the link in a recovery email works. */
export const RECOVERY_SECONDS = 60 * 60;
/** How long after a recovery email no other is sent: five minutes, and after five emails in a day for as long as its link works. */
const PAUSE = { emails: 5, seconds: 5 * 60, longer: RECOVERY_SECONDS };

/**
 * Sets the account's recovery token and queues the email with it. Without such an account it does nothing, and takes as long.
 *
 * Anybody can ask for any address. So there is no limit that a stranger could use up, which would keep the owner out. Instead a link
 * that was sent a short time ago stays the one that works, and nothing is sent. The owner always has a link that works, and at most
 * about thirty emails a day.
 */
export async function startRecovery(message: OutboxMessage, tokenHash: string): Promise<void> {
  const pool = database();
  const expiresAt = new Date(Date.now() + RECOVERY_SECONDS * 1000).toISOString();
  if (pool) {
    // Two requests at once: the second waits for the row, then sees the link of the first.
    await answered(pool.query(`WITH account AS (UPDATE vector_accounts SET password_reset_token_hash = $3, password_reset_expires_at = $4
        WHERE email = $2 AND (password_reset_expires_at IS NULL OR password_reset_expires_at <= $4::timestamptz - make_interval(secs => CASE
          WHEN (SELECT count(*) FROM vector_outbox WHERE recipient = $2 AND type = 'password-reset' AND created_at > clock_timestamp() - interval '1 day') < $7 THEN $8::int ELSE $9::int END)) RETURNING email)
      INSERT INTO vector_outbox (id, type, recipient, payload, created_at) SELECT $1, 'password-reset', email, $5, $6 FROM account`,
    [message.id, message.to, tokenHash, expiresAt, message.payload.encrypted, message.createdAt, PAUSE.emails, PAUSE.seconds, PAUSE.longer]));
    return;
  }
  await getPilotStore().mutate(state => {
    const user = state.users.find(item => item.email === message.to);
    if (!user) return;
    const recent = state.outbox.filter(item => item.to === message.to && item.type === "password-reset" && Date.parse(item.createdAt) > Date.now() - 86_400_000).length;
    const pause = recent < PAUSE.emails ? PAUSE.seconds : PAUSE.longer;
    if (user.passwordResetExpiresAt && Date.parse(user.passwordResetExpiresAt) > Date.parse(expiresAt) - pause * 1000) return;
    user.passwordResetTokenHash = tokenHash;
    user.passwordResetExpiresAt = expiresAt;
    state.outbox.push(message);
  });
}

/** The emails to an address that were not sent yet, oldest first. */
export async function waitingEmails(to: string): Promise<Pick<OutboxMessage, "type" | "payload">[]> {
  const pool = database();
  if (!pool) return (await getPilotStore().read()).outbox.filter(message => message.to === to && !message.sentAt);
  const { rows } = await answered(pool.query<{ type: OutboxMessage["type"]; encrypted: string }>("SELECT type, payload AS encrypted FROM vector_outbox WHERE recipient = $1 AND sent_at IS NULL ORDER BY created_at, id", [to]));
  return rows.map(({ type, encrypted }) => ({ type, payload: { encrypted } }));
}

/**
 * Removes what nobody needs any more: ended counters and sessions, emails after 30 days (they hold sealed links), and, where anybody
 * can sign up, accounts whose address was not confirmed within two days. Such an account can do nothing, so nothing should refer to
 * it. If something does, it stays.
 */
export async function sweepAccounts(pool: Pool): Promise<void> {
  await pool.query("DELETE FROM vector_auth_attempts WHERE reset_at <= clock_timestamp()");
  await pool.query("DELETE FROM vector_account_sessions WHERE expires_at <= clock_timestamp()");
  await pool.query("DELETE FROM vector_outbox WHERE created_at < clock_timestamp() - interval '30 days'");
  await pool.query("DELETE FROM vector_worker_heartbeats WHERE last_seen_at < clock_timestamp() - interval '30 days'");
  if (signUpTerms() === "open") await pool.query(`DELETE FROM vector_accounts a WHERE email_verified_at IS NULL AND role = 'member' AND created_at < clock_timestamp() - interval '2 days'
    AND NOT EXISTS (SELECT FROM vector_competitive_wallets WHERE user_id = a.id) AND NOT EXISTS (SELECT FROM vector_reviewer_grants WHERE user_id = a.id)
    AND strpos((SELECT payload::text FROM vector_pilot_state WHERE id = 1), a.id) = 0`);
}
