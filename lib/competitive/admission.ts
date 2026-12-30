import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";
import type { PoolClient } from "pg";
import { PilotError, unavailable } from "../platform/errors.ts";
import { known } from "../platform/report.ts";
import { poolFor, postgresSelected } from "../platform/database.ts";
import { lookupToken, principalId, type Lookup } from "./identity.ts";
import { observationTicket } from "./observation.ts";

export type RateClass = "discovery" | "read" | "write";
export const DEFAULT_RATE_LIMITS: Readonly<Record<RateClass, number>> = { discovery: 60, read: 600, write: 120 };

/** A pre-transaction view of the caller: who they are, their budget, and the chain-observation ticket that orders later RPC reads. */
export interface Admission {
  token: string | undefined;
  /** The caller's token resolved against an unlocked snapshot; locking transactions resolve it again. */
  lookup: Lookup;
  principal: string | null;
  /** Highest chain observation id committed before any RPC read of this request started. */
  ticket: string;
  /** Monotonic process time after the ticket was read. Shared RPC work started before this instant is not reused. */
  notBefore: number;
}

const scope = new AsyncLocalStorage<Admission>();

export function rateLimits(): Record<RateClass, number> {
  const configured = process.env.VECTOR_COMPETITIVE_RATE_LIMITS;
  if (!configured) return { ...DEFAULT_RATE_LIMITS };
  let parsed: unknown;
  try { parsed = JSON.parse(configured); } catch { throw new PilotError(503, "VECTOR_COMPETITIVE_RATE_LIMITS must be a JSON object."); }
  const limits = { ...DEFAULT_RATE_LIMITS };
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new PilotError(503, "VECTOR_COMPETITIVE_RATE_LIMITS must be a JSON object.");
  for (const [key, value] of Object.entries(parsed)) {
    if (!(key in limits) || !Number.isInteger(value) || (value as number) < 1 || (value as number) > 100_000) {
      throw new PilotError(503, "Each competitive rate limit must be an integer from 1 to 100000 per minute.");
    }
    limits[key as RateClass] = value as number;
  }
  return limits;
}

export function database() {
  if (!postgresSelected() || !process.env.DATABASE_URL) {
    throw new PilotError(503, "Competitive drafts require PostgreSQL with current migrations.");
  }
  return poolFor(process.env.DATABASE_URL);
}

async function consume(client: PoolClient, principal: string, rate: RateClass, limit: number) {
  const { rows: [row] } = await client.query<{ hits: number; retry: number }>(`INSERT INTO vector_competitive_rate_limits AS r
      (principal, class, window_start, hits) VALUES ($1, $2, date_trunc('minute', clock_timestamp()), 1)
    ON CONFLICT (principal, class, window_start) DO UPDATE SET hits = r.hits + 1
    RETURNING hits, greatest(1, ceil(extract(epoch FROM r.window_start + interval '1 minute' - clock_timestamp())))::int AS retry`,
  [principal, rate]);
  // Expired windows carry no meaning. The first hit of each new window removes them.
  if (row.hits === 1) await client.query("DELETE FROM vector_competitive_rate_limits WHERE window_start < date_trunc('minute', clock_timestamp()) - interval '5 minutes'");
  return row.hits > limit ? row.retry : 0;
}

/** Remembers that a key was used, at most twice a minute. Its owner sees that. */
const noteUse = (client: PoolClient, credential: string) => client.query(`INSERT INTO vector_credential_use (credential_id, last_used_at) SELECT $1, clock_timestamp()
  WHERE NOT EXISTS (SELECT FROM vector_credential_use WHERE credential_id = $1 AND last_used_at > clock_timestamp() - interval '30 seconds')
  ON CONFLICT (credential_id) DO UPDATE SET last_used_at = EXCLUDED.last_used_at`, [credential]);

/**
 * Reads the account state without locking it, charges the caller's per-minute budget and takes a chain-observation ticket.
 * The budget is committed even when the request is then refused, so repeated refusals cannot be used to probe without cost.
 */
export async function admit(token: string | undefined, rate?: RateClass): Promise<Admission> {
  const pool = database();
  const limits = rate ? rateLimits() : null;
  let client: PoolClient | undefined;
  let retry = 0;
  let admission: Admission;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const lookup = await lookupToken(client, token);
    const principal = principalId(lookup);
    if (lookup.credential) await noteUse(client, lookup.credential);
    if (principal && rate && limits) retry = await consume(client, principal, rate, limits[rate]);
    const ticket = await observationTicket(client);
    await client.query("COMMIT");
    admission = { token, lookup, principal, ticket, notBefore: performance.now() };
  } catch (error) {
    await client?.query("ROLLBACK").catch(() => undefined);
    throw known(error, "admission", unavailable());
  } finally {
    client?.release();
  }
  if (retry) throw new PilotError(429, `Too many requests from this account. Try again in ${retry} seconds.`, undefined, retry);
  return admission;
}

/** Charges one after the other, until one is used up. Returns the seconds to wait, or 0. */
async function charge(...budgets: [principal: string, limit: number][]): Promise<number> {
  let client: PoolClient | undefined;
  try {
    client = await database().connect();
    for (const [principal, limit] of budgets) {
      const retry = await consume(client, principal, "discovery", limit);
      if (retry) return retry;
    }
    return 0;
  } catch (error) {
    throw known(error, "admission", unavailable());
  } finally { client?.release(); }
}

/** The account routes load every account, so they have a budget of their own, and somebody without an account does not get that far. */
export async function admitToAccounts(token: string | undefined) {
  const { lookup, principal } = await admit(token);
  if (!principal) throw new PilotError(401, lookup.external ? "The marketplace credential is invalid, expired or revoked." : "Sign in to continue.");
  const retry = await charge([`accounts:${principal}`, rateLimits().discovery]);
  if (retry) throw new PilotError(429, `Too many requests from this account. Try again in ${retry} seconds.`, undefined, retry);
}

/** All visitors together may use this many times one address's budget. */
const VISITOR_SHARE = 20;

/**
 * Charges somebody without an account. Each address has its own budget when a trusted proxy names it, and all visitors share
 * a larger one. The address is charged first, so an address that is refused does not use up what the others share.
 */
export async function admitVisitor(source: string | null) {
  const { discovery } = rateLimits();
  const retry = await charge(...(source ? [[`visitor:${source}`, discovery] as [string, number]] : []), ["visitor:all", discovery * VISITOR_SHARE]);
  if (retry) throw new PilotError(429, `Too many requests without an account. Try again in ${retry} seconds, or sign in.`, undefined, retry);
}

export function withAdmission<T>(admission: Admission, operation: () => Promise<T>) {
  return scope.run(admission, operation);
}

const used = new WeakSet<Admission>();

/**
 * The router's admission for this request, or a fresh unmetered one for direct callers such as tests.
 * Each chain-bound operation needs its own ticket, so a second operation in the same request takes a new one.
 */
export async function chainAdmission(token: string | undefined): Promise<Admission> {
  const existing = scope.getStore();
  if (!existing || existing.token !== token) return admit(token);
  if (!used.has(existing)) {
    used.add(existing);
    return existing;
  }
  const client = await database().connect().catch((error: unknown) => { throw known(error, "admission", unavailable()); });
  try {
    await client.query("BEGIN");
    const ticket = await observationTicket(client);
    await client.query("COMMIT");
    return { ...existing, ticket, notBefore: performance.now() };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw known(error, "admission", unavailable());
  } finally { client.release(); }
}
