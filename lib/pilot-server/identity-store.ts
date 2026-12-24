/**
 * Relational identity storage (migration 011). The pilot store still presents one validated state object to the
 * legacy domain code, but accounts, sessions, credentials and reviewer grants live in their own constrained tables.
 * Reads assemble them; writes apply only the rows that changed, inside the store's serializable transaction.
 */
import type { Pool, PoolClient } from "pg";
import type { MarketplaceScope } from "../marketplace-access.ts";
import type { MarketplaceCredential, OutboxMessage, PilotState, ReviewerGrant, StoredApiToken, StoredSession, StoredUser } from "./store.ts";

export const IDENTITY_KEYS = ["users", "sessions", "apiTokens", "marketplaceCredentials", "reviewerGrants"] as const;
export type Identity = Pick<PilotState, typeof IDENTITY_KEYS[number]>;
type Queryable = Pool | PoolClient;

const iso = (value: Date | null) => value ? value.toISOString() : undefined;
/** Optional JSON fields are absent rather than null, so validation and key checks behave exactly as before. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null)) as T;
}

const ACCOUNT = `id, name, email, created_at, password_hash, role, email_verified_at, email_verification_token_hash, email_verification_expires_at,
  email_verification_sent_at, password_reset_token_hash, password_reset_expires_at`;
const storedUser = (row: any) => compact<StoredUser>({ id: row.id, name: row.name, email: row.email, createdAt: iso(row.created_at)!, passwordHash: row.password_hash,
  role: row.role, emailVerifiedAt: iso(row.email_verified_at), emailVerificationTokenHash: row.email_verification_token_hash ?? undefined,
  emailVerificationExpiresAt: iso(row.email_verification_expires_at), emailVerificationSentAt: iso(row.email_verification_sent_at),
  passwordResetTokenHash: row.password_reset_token_hash ?? undefined, passwordResetExpiresAt: iso(row.password_reset_expires_at) });

const LOOKUPS = { email: "email", emailVerificationTokenHash: "email_verification_token_hash", passwordResetTokenHash: "password_reset_token_hash" } as const;
export type AccountKey = keyof typeof LOOKUPS;

export async function accountBy(db: Queryable, key: AccountKey, value: string): Promise<StoredUser | undefined> {
  const { rows: [row] } = await db.query(`SELECT ${ACCOUNT} FROM vector_accounts WHERE ${LOOKUPS[key]} = $1`, [value]);
  return row && storedUser(row);
}

export async function insertEmail(client: PoolClient, message: OutboxMessage): Promise<void> {
  await client.query("INSERT INTO vector_outbox (id, type, recipient, payload, created_at) VALUES ($1, $2, $3, $4, $5)", [message.id, message.type, message.to, message.payload.encrypted, message.createdAt]);
}

export async function insertAccountEvent(db: Queryable, event: { accountId: string; type: string; message: string; at: string }): Promise<void> {
  await db.query("INSERT INTO vector_audit_events (actor_id, resource_type, resource_id, event_type, message, created_at) VALUES ($1, 'account', $1, $2, $3, $4)", [event.accountId, event.type, event.message, event.at]);
}

/** New emails and account events go to their own tables. Nothing reads them back from the state. */
export async function moveRecords(client: PoolClient, state: PilotState): Promise<void> {
  for (const message of state.outbox) await insertEmail(client, message);
  for (const { accountId, ...event } of state.events) if (accountId) await insertAccountEvent(client, { ...event, accountId });
  state.outbox = [];
  state.events = state.events.filter(event => !event.accountId);
}

export async function loadIdentity(db: Queryable): Promise<Identity> {
  // One after the other: `db` can be a single connection, which answers one question at a time.
  const users = await db.query(`SELECT ${ACCOUNT} FROM vector_accounts ORDER BY created_at, id`);
  const sessions = await db.query("SELECT token_hash, user_id, created_at, expires_at FROM vector_account_sessions ORDER BY created_at, token_hash");
  const apiTokens = await db.query("SELECT id, user_id, name, token_hash, prefix, created_at, last_used_at, revoked_at FROM vector_api_tokens ORDER BY created_at, id");
  const credentials = await db.query("SELECT id, user_id, name, token_hash, prefix, scopes, created_at, expires_at, revoked_at FROM vector_marketplace_credentials ORDER BY created_at, id");
  const grants = await db.query("SELECT user_id, granted_by, granted_at, revoked_by, revoked_at FROM vector_reviewer_grants ORDER BY id");
  return {
    users: users.rows.map(storedUser),
    sessions: sessions.rows.map(row => ({ tokenHash: row.token_hash, userId: row.user_id, createdAt: iso(row.created_at)!, expiresAt: iso(row.expires_at)! })),
    apiTokens: apiTokens.rows.map(row => compact<StoredApiToken>({ id: row.id, userId: row.user_id, name: row.name, tokenHash: row.token_hash, prefix: row.prefix,
      createdAt: iso(row.created_at)!, lastUsedAt: iso(row.last_used_at), revokedAt: iso(row.revoked_at) })),
    marketplaceCredentials: credentials.rows.map(row => compact<MarketplaceCredential>({ id: row.id, userId: row.user_id, name: row.name, tokenHash: row.token_hash,
      prefix: row.prefix, scopes: row.scopes as MarketplaceScope[], createdAt: iso(row.created_at)!, expiresAt: iso(row.expires_at)!, revokedAt: iso(row.revoked_at) })),
    reviewerGrants: grants.rows.map(row => compact<ReviewerGrant>({ userId: row.user_id, grantedBy: row.granted_by, grantedAt: iso(row.granted_at)!,
      revokedBy: row.revoked_by ?? undefined, revokedAt: iso(row.revoked_at) })),
  };
}

/** Removes identity collections from a payload before it is written to the legacy JSON row. */
export function withoutIdentity(state: PilotState): Omit<PilotState, typeof IDENTITY_KEYS[number]> {
  const copy: Record<string, unknown> = { ...state };
  for (const key of IDENTITY_KEYS) delete copy[key];
  return copy as Omit<PilotState, typeof IDENTITY_KEYS[number]>;
}

/** Canonical form for change detection: timestamps compared as instants, so ISO spellings do not cause rewrites. */
function canonical(value: object) {
  return JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => [key, typeof item === "string" && /^\d{4}-\d\d-\d\dT/.test(item) && Number.isFinite(Date.parse(item)) ? Date.parse(item) : item]));
}

function changes<T extends object>(before: T[], after: T[], key: (item: T) => string) {
  const previous = new Map(before.map(item => [key(item), canonical(item)]));
  const current = new Set(after.map(key));
  return {
    upsert: after.filter(item => previous.get(key(item)) !== canonical(item)),
    removed: [...previous.keys()].filter(item => !current.has(item)),
  };
}

export async function syncIdentity(client: PoolClient, before: Identity, after: PilotState): Promise<void> {
  const users = changes(before.users, after.users, item => item.id);
  for (const user of users.upsert) await client.query(`INSERT INTO vector_accounts (id, name, email, created_at, password_hash, role, email_verified_at,
      email_verification_token_hash, email_verification_expires_at, email_verification_sent_at, password_reset_token_hash, password_reset_expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, email=EXCLUDED.email, password_hash=EXCLUDED.password_hash, role=EXCLUDED.role,
      email_verified_at=EXCLUDED.email_verified_at, email_verification_token_hash=EXCLUDED.email_verification_token_hash,
      email_verification_expires_at=EXCLUDED.email_verification_expires_at, email_verification_sent_at=EXCLUDED.email_verification_sent_at,
      password_reset_token_hash=EXCLUDED.password_reset_token_hash, password_reset_expires_at=EXCLUDED.password_reset_expires_at`,
  [user.id, user.name, user.email, user.createdAt, user.passwordHash, user.role ?? "member", user.emailVerifiedAt ?? null, user.emailVerificationTokenHash ?? null,
    user.emailVerificationExpiresAt ?? null, user.emailVerificationSentAt ?? null, user.passwordResetTokenHash ?? null, user.passwordResetExpiresAt ?? null]);

  const sessions = changes<StoredSession>(before.sessions, after.sessions, item => item.tokenHash);
  if (sessions.removed.length) await client.query("DELETE FROM vector_account_sessions WHERE token_hash = ANY($1::text[])", [sessions.removed]);
  for (const session of sessions.upsert) await client.query(`INSERT INTO vector_account_sessions (token_hash, user_id, created_at, expires_at) VALUES ($1,$2,$3,$4)
    ON CONFLICT (token_hash) DO UPDATE SET user_id=EXCLUDED.user_id, created_at=EXCLUDED.created_at, expires_at=EXCLUDED.expires_at`,
  [session.tokenHash, session.userId, session.createdAt, session.expiresAt]);

  const tokens = changes<StoredApiToken>(before.apiTokens, after.apiTokens, item => item.id);
  if (tokens.removed.length) await client.query("DELETE FROM vector_api_tokens WHERE id = ANY($1::text[])", [tokens.removed]);
  for (const token of tokens.upsert) await client.query(`INSERT INTO vector_api_tokens (id, user_id, name, token_hash, prefix, created_at, last_used_at, revoked_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, last_used_at=EXCLUDED.last_used_at, revoked_at=EXCLUDED.revoked_at`,
  [token.id, token.userId, token.name, token.tokenHash, token.prefix, token.createdAt, token.lastUsedAt ?? null, token.revokedAt ?? null]);

  const credentials = changes<MarketplaceCredential>(before.marketplaceCredentials, after.marketplaceCredentials, item => item.id);
  if (credentials.removed.length) await client.query("DELETE FROM vector_marketplace_credentials WHERE id = ANY($1::text[])", [credentials.removed]);
  for (const credential of credentials.upsert) await client.query(`INSERT INTO vector_marketplace_credentials (id, user_id, name, token_hash, prefix, scopes, created_at, expires_at, revoked_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, revoked_at=EXCLUDED.revoked_at`,
  [credential.id, credential.userId, credential.name, credential.tokenHash, credential.prefix, credential.scopes, credential.createdAt, credential.expiresAt, credential.revokedAt ?? null]);

  // Grants have no natural key. They are append-only with in-place revocation, so rewrite the (small) list only when it changed.
  if (JSON.stringify(before.reviewerGrants.map(canonical)) !== JSON.stringify(after.reviewerGrants.map(canonical))) {
    await client.query("DELETE FROM vector_reviewer_grants");
    for (const grant of after.reviewerGrants) await client.query(`INSERT INTO vector_reviewer_grants (user_id, granted_by, granted_at, revoked_by, revoked_at) VALUES ($1,$2,$3,$4,$5)`,
      [grant.userId, grant.grantedBy, grant.grantedAt, grant.revokedBy ?? null, grant.revokedAt ?? null]);
  }
  if (users.removed.length) await client.query("DELETE FROM vector_accounts WHERE id = ANY($1::text[])", [users.removed]);
}
