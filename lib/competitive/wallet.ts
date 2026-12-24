/**
 * The wallet of an account. It receives rewards, funds the tasks that the account sponsors, and signs as a reviewer. To link one, it
 * has to sign.
 *
 * Replacing it affects only what the account agrees to afterwards. Every agreement keeps the addresses it was funded and entered with.
 * If the old wallet signs too, the change is immediate. If not, because it is lost, the change needs the account's password and takes
 * effect after 48 hours. An email announces it in both cases. Until then the owner can cancel it, and a password reset cancels it too
 * (migration 027). While it waits, the account makes no new agreements, because they would still use the old wallet.
 */
import { randomUUID } from "node:crypto";
import { verifyMessage, type Address, type Hex } from "viem";
import type { Pool, PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { confirmPassword, queueEmail } from "../pilot-server/auth.ts";
import { walletNetwork } from "./network.ts";
import { transaction } from "./service.ts";

type Queryable = Pool | PoolClient;
const CHANGE_WAIT_HOURS = 48;

export function walletAddress(value: unknown): Address {
  if (typeof value !== "string" || !/^0x[0-9a-f]{40}$/i.test(value) || /^0x0{40}$/i.test(value)) {
    throw new PilotError(400, "Provide a valid EVM wallet address.");
  }
  return value.toLowerCase() as Address;
}

function walletSignature(value: unknown): Hex {
  if (typeof value !== "string" || !/^0x[0-9a-f]{130}$/i.test(value)) throw new PilotError(400, "Provide a wallet signature.");
  return value as Hex;
}

const signed = (address: Address, message: string, signature: Hex) => verifyMessage({ address, message, signature }).catch(() => false);

/** The wallet that a new agreement uses. Null if none is linked, and while a change waits. */
export async function linkedWallet(client: Queryable, userId: string): Promise<Address | null> {
  const { rows: [{ address }] } = await client.query<{ address: Address | null }>("SELECT vector_usable_wallet($1) AS address", [userId]);
  return address;
}

/** When the change that this account waits for takes effect. Null if it does not wait for one. */
async function changeWaits(client: Queryable, userId: string): Promise<Date | null> {
  const { rows: [change] } = await client.query<{ until: Date }>(`SELECT effective_at AS until FROM vector_wallet_changes
    WHERE user_id = $1 AND cancelled_at IS NULL AND effective_at > clock_timestamp()`, [userId]);
  return change?.until ?? null;
}

const readable = (at: Date) => `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** Why an account has no wallet for a new agreement. `who` names it, if the person who reads this is somebody else. */
export async function noWallet(client: Queryable, userId: string, who = "Your wallet is being replaced") {
  const until = await changeWaits(client, userId);
  if (!until) return new PilotError(409, "Link a wallet to your account first. That needs a browser session.", undefined, undefined, "wallet-required");
  return new PilotError(409, `${who}. New agreements would still use the old one, so they have to wait until ${readable(until)}.`,
    undefined, Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)), "wallet-changing");
}

export async function requireWallet(client: Queryable, userId: string, who?: string): Promise<Address> {
  const address = await linkedWallet(client, userId);
  if (!address) throw await noWallet(client, userId, who);
  return address;
}

/** The chain that this deployment uses. A broken setting is reported elsewhere (config.ts), so here it only means that nothing is known. */
function network() {
  try { return walletNetwork(); } catch { return null; }
}

/** What the account's wallets are, and how many running agreements still use each of them. */
export function walletStatus(token: string) {
  return transaction(token, async (client, actor) => {
    const { rows: [first] } = await client.query<{ address: Address }>("SELECT address FROM vector_competitive_wallets WHERE user_id = $1", [actor.id]);
    const { rows: changes } = await client.query<{ address: Address; replaces: Address; requestedAt: Date; effectiveAt: Date; waits: boolean }>(`SELECT address, replaces,
        requested_at AS "requestedAt", effective_at AS "effectiveAt", effective_at > clock_timestamp() AS waits
      FROM vector_wallet_changes WHERE user_id = $1 AND cancelled_at IS NULL ORDER BY id`, [actor.id]);
    const { rows: used } = await client.query<{ address: Address; agreements: number }>(`WITH mine AS (
        SELECT f.task_id, f.sponsor AS address FROM vector_competitive_funding f JOIN vector_competitive_tasks t ON t.id = f.task_id WHERE t.owner_id = $1
        UNION SELECT f.task_id, CASE WHEN t.draft->>'primaryReviewerId' = $1 THEN f.primary_wallet ELSE f.backup_wallet END
          FROM vector_competitive_appointments a JOIN vector_competitive_tasks t ON t.id = a.task_id JOIN vector_competitive_funding f ON f.task_id = t.id WHERE a.user_id = $1
        UNION SELECT task_id, payout_address FROM vector_competitive_reservations
          WHERE operator_id = $1 AND (state = 'consumed' OR (state = 'active' AND expires_at > clock_timestamp())))
      SELECT address, count(*)::int AS agreements FROM mine
      WHERE (SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = mine.task_id ORDER BY o.id DESC LIMIT 1) = 1 GROUP BY address`, [actor.id]);
    const agreements = (address: Address) => used.find(item => item.address === address)?.agreements ?? 0;
    const done = changes.filter(change => !change.waits);
    const waiting = changes.find(change => change.waits);
    const address = done.at(-1)?.address ?? first?.address ?? null;
    const former = new Map(done.map(change => [change.replaces, change.effectiveAt]));
    if (address) former.delete(address);
    return {
      address, agreements: address ? agreements(address) : 0, network: network(),
      /** A new wallet that does not count yet. */
      change: waiting ? { address: waiting.address, requestedAt: waiting.requestedAt.toISOString(), effectiveAt: waiting.effectiveAt.toISOString() } : null,
      /** Wallets that were replaced. Agreements made with them still pay them and need their signature. */
      former: [...former].map(([old, until]) => ({ address: old, until: until.toISOString(), agreements: agreements(old) })),
    };
  });
}

/** The text to sign, in order to link this wallet, or to put it in the place of the one in use. */
export function walletChallenge(token: string, address: Address, origin: string) {
  return transaction(token, async (client, actor) => {
    if (await changeWaits(client, actor.id)) throw new PilotError(409, "A wallet change is already waiting. Cancel it to choose another wallet.", undefined, undefined, "wallet-changing");
    const replaces = await linkedWallet(client, actor.id);
    if (replaces === address) throw new PilotError(409, "This wallet is already linked to your account.");
    // Two wallets may have to sign for a replacement, which takes longer.
    const expires = new Date(Date.now() + (replaces ? 900_000 : 300_000));
    const purpose = replaces
      ? `${origin} asks to replace the wallet of a Vector account.\nThis signature moves no funds.\n\nAccount: ${actor.id}\nWallet now: ${replaces}\nNew wallet: ${address}`
      : `${origin} requests verification of your Vector competitive wallet.\nThis signature only proves wallet ownership.\n\nAccount: ${actor.id}\nWallet: ${address}`;
    const message = `${purpose}\nNonce: ${randomUUID()}\nExpires: ${expires.toISOString()}`;
    await client.query(`INSERT INTO vector_competitive_wallet_challenges (user_id, address, message, expires_at, replaces) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (user_id) DO UPDATE SET address = $2, message = $3, expires_at = $4, replaces = $5`, [actor.id, address, message, expires, replaces]);
    return { message, expiresAt: expires.toISOString(), /** The wallet it would replace. Null for the first one. */ replaces };
  });
}

async function takeChallenge(client: PoolClient, userId: string, replacing: boolean) {
  const { rows: [challenge] } = await client.query<{ address: Address; message: string; replaces: Address | null }>(`SELECT address, message, replaces
    FROM vector_competitive_wallet_challenges WHERE user_id = $1 AND expires_at > clock_timestamp() AND (replaces IS NOT NULL) = $2 FOR UPDATE`, [userId, replacing]);
  if (!challenge) throw new PilotError(409, "Request a fresh wallet challenge.");
  return challenge;
}

/** An address stays with the account that proved it first, even after a replacement. */
async function requireUnclaimed(client: PoolClient, address: Address, userId: string) {
  const { rowCount } = await client.query("SELECT FROM vector_wallet_addresses WHERE address = $1 AND user_id <> $2", [address, userId]);
  if (rowCount) throw new PilotError(409, "This wallet belongs to another account.");
}

const finish = (client: PoolClient, userId: string) => client.query("DELETE FROM vector_competitive_wallet_challenges WHERE user_id = $1", [userId]);

/** Links the first wallet of an account. */
export function linkWallet(token: string, value: unknown) {
  const signature = walletSignature(value);
  return transaction(token, async (client, actor) => {
    const { address, message } = await takeChallenge(client, actor.id, false);
    if (!(await signed(address, message, signature))) throw new PilotError(403, "The signature does not match the challenged wallet.");
    await requireUnclaimed(client, address, actor.id);
    const result = await client.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING", [actor.id, address]);
    if (!result.rowCount) throw new PilotError(409, "Your account has a wallet already.");
    await finish(client, actor.id);
    return { address };
  });
}

/**
 * Replaces the wallet in use. The new wallet signs the challenge. So does the old one, in `currentSignature`, or the account's password
 * takes its place and the change waits.
 */
export async function replaceWallet(token: string, value: { signature?: unknown; currentSignature?: unknown; password?: unknown }, source: string | null) {
  const signature = walletSignature(value.signature);
  const currentSignature = value.currentSignature === undefined ? null : walletSignature(value.currentSignature);
  if (!currentSignature) await confirmPassword(token, value.password, source);
  return transaction(token, async (client, actor) => {
    const { address, message, replaces } = await takeChallenge(client, actor.id, true);
    if (!(await signed(address, message, signature))) throw new PilotError(403, "The new wallet did not sign this request.");
    if (currentSignature && !(await signed(replaces!, message, currentSignature))) throw new PilotError(403, "The wallet in use did not sign this request.");
    await requireUnclaimed(client, address, actor.id);
    // Every change sends an email.
    const { rowCount: recent } = await client.query("SELECT FROM vector_wallet_changes WHERE user_id = $1 AND requested_at > clock_timestamp() - interval '1 minute'", [actor.id]);
    if (recent) throw new PilotError(429, "You asked for a change a moment ago. Try again in a minute.", undefined, 60);
    const { rows: [change] } = await client.query<{ effectiveAt: Date }>(`INSERT INTO vector_wallet_changes (user_id, address, replaces, confirmed, requested_at, effective_at)
      SELECT $1, $2, $3, $4, now_at, now_at + make_interval(hours => $5) FROM (SELECT clock_timestamp() AS now_at) instant RETURNING effective_at AS "effectiveAt"`,
    [actor.id, address, replaces, Boolean(currentSignature), currentSignature ? 0 : CHANGE_WAIT_HOURS]);
    await finish(client, actor.id);
    await queueEmail(client, "wallet-change", actor.email, { address, replaces: replaces!, url: `${process.env.VECTOR_APP_ORIGIN || "http://localhost:3000"}/workspace?view=profile`,
      ...(currentSignature ? {} : { from: readable(change.effectiveAt) }) });
    return { address, effectiveAt: change.effectiveAt.toISOString(), /** Whether it still waits, so that the old wallet stays in use. */ waits: !currentSignature };
  });
}

export function cancelWalletChange(token: string) {
  return transaction(token, async (client, actor) => {
    const { rowCount } = await client.query("UPDATE vector_wallet_changes SET cancelled_at = clock_timestamp() WHERE user_id = $1 AND cancelled_at IS NULL AND effective_at > clock_timestamp()", [actor.id]);
    if (!rowCount) throw new PilotError(409, "No wallet change is waiting.");
    return { cancelled: true };
  });
}
