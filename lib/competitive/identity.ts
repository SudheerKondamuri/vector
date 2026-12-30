/**
 * Competitive authentication against the relational identity tables (migration 011). Each request reads only the
 * caller's session or credential and the reviewer directory, instead of parsing the whole legacy pilot state.
 * Inside a locking transaction the rows read are share-locked, so a concurrent logout, credential revocation or
 * grant revocation waits for the operation to commit (and the operation never acts on a revoked authority).
 *
 * The error semantics match the pilot's `requireUser` / `requireMarketplace` exactly.
 */
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { EXTERNAL_CREDENTIAL, MARKETPLACE_SCOPES, type MarketplaceScope } from "../marketplace-access.ts";

const SESSION_TOKEN = /^[a-zA-Z0-9_-]{43}$/;
type Queryable = Pool | PoolClient;

export interface Actor { id: string; name: string; email: string; createdAt: string; emailVerified: boolean; isAdmin?: true; /** The name of the credential in use, for an agent. */ agent?: string }
interface Principal { user: Actor; scopes: MarketplaceScope[] | null }
/** The outcome of resolving a token: which kind it was and the principal, if it is currently valid. */
export interface Lookup { external: boolean; principal: Principal | null; /** The valid credential that was used. */ credential?: string }
/** Active reviewer-grant holders (verified, non-administrator accounts), by account id. */
export type Directory = ReadonlyMap<string, string>;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

function actor(row: { id: string; name: string; email: string; created_at: Date; verified: boolean; role: string }): Actor {
  return { id: row.id, name: row.name, email: row.email, createdAt: row.created_at.toISOString(), emailVerified: row.verified, ...(row.role === "admin" ? { isAdmin: true as const } : {}) };
}

export async function lookupToken(db: Queryable, token: string | undefined, lock = false): Promise<Lookup> {
  const share = lock ? " FOR SHARE" : "";
  if (token && EXTERNAL_CREDENTIAL.test(token)) {
    const { rows: [row] } = await db.query(`SELECT a.id, a.name, a.email, a.created_at, a.role, a.email_verified_at IS NOT NULL AS verified, c.scopes, c.name AS agent, c.id AS credential
      FROM vector_marketplace_credentials c JOIN vector_accounts a ON a.id = c.user_id
      WHERE c.token_hash = $1 AND c.revoked_at IS NULL AND c.expires_at > clock_timestamp()${share}`, [hash(token)]);
    return { external: true, credential: row?.credential as string | undefined, principal: row ? { user: { ...actor(row), agent: row.agent as string }, scopes: (row.scopes as string[]).filter((scope): scope is MarketplaceScope => (MARKETPLACE_SCOPES as readonly string[]).includes(scope)) } : null };
  }
  if (!token || !SESSION_TOKEN.test(token)) return { external: false, principal: null };
  const { rows: [row] } = await db.query(`SELECT a.id, a.name, a.email, a.created_at, a.role, a.email_verified_at IS NOT NULL AS verified
    FROM vector_account_sessions s JOIN vector_accounts a ON a.id = s.user_id
    WHERE s.token_hash = $1 AND s.expires_at > clock_timestamp()${share}`, [hash(token)]);
  return { external: false, principal: row ? { user: actor(row), scopes: null } : null };
}

/** The account a valid session or unrevoked credential belongs to, for request budgets. Verification and scopes are checked later. */
export function principalId(lookup: Lookup) {
  return lookup.principal?.user.id ?? null;
}

/** Applies the authentication rules to a resolved token. Throws the same errors as the pilot's access checks. */
export function authorize(lookup: Lookup, scope?: MarketplaceScope): Actor {
  if (lookup.external) {
    // A credential is accepted only where an operation names a marketplace scope; elsewhere it is not a session.
    if (!scope) throw new PilotError(401, "Sign in to continue.");
    if (!lookup.principal) throw new PilotError(401, "The marketplace credential is invalid, expired or revoked.");
    if (!lookup.principal.user.emailVerified) throw new PilotError(403, "Verify your email before using marketplace credentials.");
    if (!lookup.principal.scopes!.includes(scope)) throw new PilotError(403, "This credential lacks the required marketplace permission.");
    return lookup.principal.user;
  }
  if (!lookup.principal) throw new PilotError(401, "Sign in to continue.");
  const user = lookup.principal.user;
  if (process.env.NODE_ENV === "production" && !user.emailVerified) throw new PilotError(403, "Verify your email before using the marketplace.");
  if (!user.emailVerified) throw new PilotError(403, "Verify your email to manage competitive tasks.");
  return user;
}

const REVIEWERS = "FROM vector_reviewer_grants g JOIN vector_accounts a ON a.id = g.user_id WHERE g.revoked_at IS NULL AND a.email_verified_at IS NOT NULL AND a.role <> 'admin'";
/** The same question for one account. */
export async function mayReview(db: Queryable, userId: string): Promise<boolean> {
  return Boolean((await db.query(`SELECT ${REVIEWERS} AND a.id = $1`, [userId])).rowCount);
}

export async function reviewerDirectory(db: Queryable, lock = false): Promise<Directory> {
  const { rows } = await db.query<{ id: string; name: string }>(`SELECT a.id, a.name ${REVIEWERS} ORDER BY a.created_at, a.id${lock ? " FOR SHARE OF g, a" : ""}`);
  return new Map(rows.map(row => [row.id, row.name]));
}

export function hasReviewerGrant(directory: Directory, userId: string) {
  return directory.has(userId);
}
