/**
 * Bounded chain reconciliation. A reconciler (the worker, or an explicit POST by a party to the task) advances each
 * funded task's cursor through its escrow's events in fixed-size block ranges, records the Funded/Settled receipts it
 * finds and stores escrow status transitions. Ordinary reads never write: they combine these records with a live,
 * validated observation.
 *
 * - All RPC reads happen before the short write transaction (see "Chain I/O and concurrency").
 * - A cursor stores the hash of the last scanned block. If that block is no longer canonical, the cursor does not
 *   advance and records `reorg-detected`; nothing is rescanned or deleted automatically.
 * - If the chain ends below that block, nobody can say yet whether it was replaced or the node has not caught up. The
 *   cursor waits with `chain-behind` until the block can be read again.
 * - Each pass scans at most `chunks × range` blocks per task and at most `limit` tasks.
 */
import { performance } from "node:perf_hooks";
import type { Address, Hex } from "viem";
import type { Pool, PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { poolFor } from "../platform/database.ts";
import { chainTimes, competitionAbi, competitionAbiV4, fundingRecord, marketColumns, marketTables, type MarketTask } from "./funding.ts";
import { chainView, inspectTasks, observationTicket, settleObservations, type Observation } from "./observation.ts";
import { contractGeneration } from "./contracts.ts";
import { notify } from "./notifications.ts";
import { report } from "../platform/report.ts";
import { resumeRecords } from "./restores.ts";
import { settlementProfile } from "./validation.ts";

export type Receipt = { txHash: Hex; blockHash: Hex; blockNumber: string; logIndex: number; event: "funded" | typeof TERMINAL_EVENTS[number] | "proposed" | "attestor-retired"; content: object };
type Cursor = { next_block: string; anchor_hash: string | null; complete: boolean };

export function scanSettings(env: Record<string, string | undefined> = process.env) {
  const range = Number(env.VECTOR_COMPETITIVE_SCAN_RANGE ?? 2000);
  const lookback = Number(env.VECTOR_COMPETITIVE_SCAN_LOOKBACK ?? 50_000);
  if (!Number.isInteger(range) || range < 1 || range > 100_000) throw new PilotError(503, "VECTOR_COMPETITIVE_SCAN_RANGE must be an integer from 1 to 100000 blocks.");
  if (!Number.isInteger(lookback) || lookback < 0 || lookback > 10_000_000) throw new PilotError(503, "VECTOR_COMPETITIVE_SCAN_LOOKBACK must be an integer from 0 to 10000000 blocks.");
  return { range: BigInt(range), lookback: BigInt(lookback), chunks: 8 };
}

/** The first block to scan for an intent planned while the chain head was `head`. */
export function cursorStart(head: bigint) {
  const { lookback } = scanSettings();
  return head > lookback ? head - lookback : BigInt(0);
}

/** The receipts that end an escrow. */
export const TERMINAL_EVENTS = ["paid", "refunded", "unresolved", "unresolved-refunded"] as const;
/** Escrow status codes as receipt events. Status 4 is stored as "unresolved" (its generation 1 meaning) and shown by generation. */
const ESCROW_EVENTS = ["funded", null, "paid", "refunded", "unresolved", "unresolved-refunded"] as const;

/** Reads one task's events in [from, to] in bounded chunks, then confirms `to` is still canonical. */
async function scan(task: MarketTask, view: Awaited<ReturnType<typeof chainView>>, from: bigint, to: bigint, range: bigint) {
  const receipts: Receipt[] = [];
  const address = task.profile.contractAddress as Address;
  const args = { escrowId: task.escrowKey! };
  for (let start = from; start <= to; start += range) {
    const end = start + range - BigInt(1) < to ? start + range - BigInt(1) : to;
    const query = { address, abi: competitionAbi, args, fromBlock: start, toBlock: end, strict: true } as const;
    const [funded, settled] = await Promise.all([
      view.rpc.getContractEvents({ ...query, eventName: "Funded" }), view.rpc.getContractEvents({ ...query, eventName: "Settled" }),
    ]);
    for (const log of funded) {
      if (log.args.sponsor.toLowerCase() === task.sponsor && log.args.manifest === `0x${task.digest}` && log.args.reward === BigInt(task.draft.rewardAtomic!)) {
        receipts.push({ txHash: log.transactionHash, blockHash: log.blockHash, logIndex: log.logIndex, blockNumber: log.blockNumber.toString(), event: "funded",
          content: { manifestHash: task.digest, sponsor: task.sponsor, rewardAtomic: task.draft.rewardAtomic, asset: task.profile.tokenAddress } });
      }
    }
    for (const log of settled) {
      const event = ESCROW_EVENTS[log.args.status];
      if (event && event !== "funded") receipts.push({ txHash: log.transactionHash, blockHash: log.blockHash, logIndex: log.logIndex, blockNumber: log.blockNumber.toString(), event,
        content: { recipient: log.args.recipient.toLowerCase(), resolutionHash: log.args.resolutionHash.slice(2), artifactHash: log.args.artifactHash.slice(2) } });
    }
    if (contractGeneration(task.profile).generation < 4) continue;
    const later = { ...query, abi: competitionAbiV4 } as const;
    const [proposed, retired] = await Promise.all([view.rpc.getContractEvents({ ...later, eventName: "Proposed" }), view.rpc.getContractEvents({ ...later, eventName: "AttestorRetired" })]);
    for (const log of [...proposed, ...retired]) {
      const base = { txHash: log.transactionHash, blockHash: log.blockHash, logIndex: log.logIndex, blockNumber: log.blockNumber.toString() };
      if (log.eventName === "AttestorRetired") receipts.push({ ...base, event: "attestor-retired", content: { attestor: log.args.attestor.toLowerCase(),
        at: Number((await view.rpc.getBlock({ blockNumber: log.blockNumber })).timestamp) } });
      else receipts.push({ ...base, event: "proposed", content: { proposer: log.args.proposer.toLowerCase(), outcome: log.args.outcome, recipient: log.args.recipient.toLowerCase(),
        resolutionHash: log.args.resolutionHash.slice(2), artifactHash: log.args.artifactHash.slice(2), readyAt: Number(log.args.readyAt) } });
    }
  }
  const anchor = (await view.rpc.getBlock({ blockNumber: to })).hash;
  return { receipts, anchor };
}

/**
 * What one pass looks at, longest unseen first. Tasks without a deposit have a smaller share of their own, so that many abandoned
 * ones cannot hold up those whose reward is in escrow.
 */
async function pending(pool: Pool, limit: number) {
  const { rows } = await pool.query<{ id: string }>(`WITH pending AS (
      SELECT f.task_id AS id, c.updated_at AS seen, coalesce((SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = f.task_id ORDER BY o.id DESC LIMIT 1), 1) = 0 AS empty
      FROM vector_competitive_funding f LEFT JOIN vector_competitive_chain_cursors c ON c.task_id = f.task_id WHERE c.task_id IS NULL OR NOT c.complete)
    (SELECT id FROM pending WHERE NOT empty ORDER BY seen NULLS FIRST, id LIMIT $1) UNION ALL (SELECT id FROM pending WHERE empty ORDER BY seen NULLS FIRST, id LIMIT $2)`,
  [limit, Math.ceil(limit * 0.4)]);
  return rows.map(row => row.id);
}

type Planned = { task: MarketTask; cursor: Cursor; to: bigint | null; receipts: Receipt[]; anchor: Hex | null; error: string | null; observation: Observation | null };

/**
 * Advances the cursors of the given tasks (or of up to `limit` pending tasks) and records what it found.
 * Returns per-task results; failures are recorded on the cursor and never thrown for an individual task.
 */
export async function reconcileChain(database: string | Pool, options: { taskIds?: string[]; limit?: number } = {}) {
  const pool = typeof database === "string" ? poolFor(database) : database;
  const { range, chunks } = scanSettings();
  const { rows } = await pool.query<MarketTask & { cursor: Cursor | null }>(`SELECT ${marketColumns},
      CASE WHEN c.task_id IS NULL THEN NULL ELSE json_build_object('next_block', c.next_block::text, 'anchor_hash', c.anchor_hash, 'complete', c.complete) END AS cursor
    FROM ${marketTables} LEFT JOIN vector_competitive_chain_cursors c ON c.task_id = t.id
    WHERE f.task_id IS NOT NULL AND t.id = ANY($1::uuid[]) ORDER BY c.updated_at NULLS FIRST, t.id`, [options.taskIds ?? await pending(pool, options.limit ?? 25)]);
  await recordChainClock(pool);
  const tasks = rows.filter(task => fundingRecord(task));
  if (!tasks.length) return [];

  // The ticket orders this pass against concurrently recorded observations, exactly as request admission does.
  const ticketClient = await pool.connect();
  let ticket: string;
  try {
    await ticketClient.query("BEGIN");
    ticket = await observationTicket(ticketClient);
    await ticketClient.query("COMMIT");
  } catch (error) { await ticketClient.query("ROLLBACK").catch(() => undefined); throw error; } finally { ticketClient.release(); }
  const notBefore = performance.now();
  const observed = await inspectTasks(tasks, notBefore);

  const planned: Planned[] = await Promise.all(tasks.map(async task => {
    const cursor = task.cursor ?? { next_block: "0", anchor_hash: null, complete: false };
    const result = observed.get(task.id);
    const observation = result && !(result instanceof PilotError) ? result : null;
    const base = { task, cursor, to: null, receipts: [], anchor: null, observation };
    if (!observation) return { ...base, error: "chain-unavailable" };
    try {
      const view = await chainView(task.profile, notBefore);
      const next = BigInt(cursor.next_block);
      if (cursor.anchor_hash && view.latest.number < next - BigInt(1)) return { ...base, error: "chain-behind" };
      if (cursor.anchor_hash && (await view.rpc.getBlock({ blockNumber: next - BigInt(1) })).hash !== cursor.anchor_hash) return { ...base, error: "reorg-detected" };
      const limit = next + range * BigInt(chunks) - BigInt(1);
      const to = observation.block < limit ? observation.block : limit;
      if (to < next) return { ...base, error: null };
      return { ...base, to, ...(await scan(task, view, next, to, range)), error: null };
    } catch (error) { report("chain scan", error); return { ...base, error: "scan-failed" }; }
  }));

  const results: { taskId: string; scannedThrough: string | null; receipts: number; complete: boolean; error: string | null }[] = [];
  for (const item of planned) {
    let client: PoolClient | undefined;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      await client.query("INSERT INTO vector_competitive_chain_cursors (task_id, next_block) VALUES ($1, 0) ON CONFLICT DO NOTHING", [item.task.id]);
      const { rows: [current] } = await client.query<Cursor>("SELECT next_block::text, anchor_hash, complete FROM vector_competitive_chain_cursors WHERE task_id = $1 FOR UPDATE", [item.task.id]);
      // Another reconciler advanced this cursor since it was read: its result stands and this one is discarded.
      const raced = current.next_block !== item.cursor.next_block || current.anchor_hash !== item.cursor.anchor_hash;
      if (!raced) {
        const recorded: Receipt[] = [];
        for (const entry of item.receipts) if ((await client.query(`INSERT INTO vector_competitive_settlement_receipts (task_id,tx_hash,block_hash,block_number,event_index,event,content)
          VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [item.task.id, entry.txHash, entry.blockHash, entry.blockNumber, entry.logIndex, entry.event, JSON.stringify(entry.content)])).rowCount) recorded.push(entry);
        await announce(client, item.task, recorded);
        const { rows: [{ terminal }] } = await client.query<{ terminal: boolean }>(`SELECT EXISTS (SELECT FROM vector_competitive_settlement_receipts
          WHERE task_id = $1 AND event = ANY($2)) AS terminal`, [item.task.id, TERMINAL_EVENTS]);
        // Over, or never begun: the contract takes no deposit any more once the time to submit has ended.
        const complete = (terminal && (item.observation?.status ?? 0) >= 2)
          || (item.observation?.status === 0 && item.observation.timestamp >= chainTimes(item.task.draft).submissionEnd);
        if (item.to !== null) {
          await client.query(`UPDATE vector_competitive_chain_cursors SET next_block = $2, anchor_hash = $3, complete = $4, last_error = NULL, updated_at = clock_timestamp()
            WHERE task_id = $1`, [item.task.id, (item.to + BigInt(1)).toString(), item.anchor, complete]);
        } else {
          await client.query("UPDATE vector_competitive_chain_cursors SET last_error = $2, complete = complete OR $3, updated_at = clock_timestamp() WHERE task_id = $1",
            [item.task.id, item.error, complete]);
        }
        if (item.observation) await settleObservations(client, ticket, [{ taskId: item.task.id, observation: item.observation }]);
        results.push({ taskId: item.task.id, scannedThrough: item.to?.toString() ?? null, receipts: item.receipts.length, complete, error: item.error });
      } else results.push({ taskId: item.task.id, scannedThrough: null, receipts: 0, complete: current.complete, error: "concurrent-reconciliation" });
      await client.query("COMMIT");
    } catch (error) {
      report("chain record", error);
      await client?.query("ROLLBACK").catch(() => undefined);
      results.push({ taskId: item.task.id, scannedThrough: null, receipts: 0, complete: false, error: "storage-failed" });
    } finally { client?.release(); }
  }
  return results;
}

/** Tells everybody involved that an outcome was announced, or that the reward moved. */
async function announce(client: PoolClient, task: MarketTask, receipts: Receipt[]) {
  const moves = receipts.filter(item => item.event !== "funded");
  if (!moves.length) return;
  const { rows } = await client.query<{ operator_id: string }>("SELECT DISTINCT operator_id FROM vector_competitive_submissions WHERE task_id = $1", [task.id]);
  const recipients = [task.ownerId, task.draft.primaryReviewerId, task.draft.backupReviewerId, ...rows.map(row => row.operator_id)];
  for (const { event, txHash, content } of moves) {
    const { readyAt } = content as { readyAt?: number };
    await notify(client, { taskId: task.id, kind: event === "proposed" ? "outcome-announced" : event === "attestor-retired" ? "attestor-withdrawn" : "settlement-recorded",
      subject: txHash, recipients, detail: { event, txHash, ...(readyAt ? { readyAt: new Date(readyAt * 1000).toISOString() } : {}) } });
  }
}

/**
 * Records the deployment chain's head (number and timestamp) for list views (migration 015). It goes through the same
 * validated view as every chain read, so nothing is recorded for a wrong network or an unrecognised escrow. Failures
 * leave the previous record, which lists stop using after 10 minutes.
 */
export async function recordChainClock(pool: Pool) {
  let profile: ReturnType<typeof settlementProfile>;
  try { profile = settlementProfile(); } catch { return; }
  if (!profile || !process.env.VECTOR_COMPETITIVE_RPC_URL) return;
  try {
    const view = await chainView(profile, performance.now());
    await pool.query(`INSERT INTO vector_competitive_chain_clock (chain_id, head_number, head_timestamp, observed_at) VALUES ($1, $2, $3, clock_timestamp())
      ON CONFLICT (chain_id) DO UPDATE SET head_number = EXCLUDED.head_number, head_timestamp = EXCLUDED.head_timestamp, observed_at = EXCLUDED.observed_at`,
    [profile.chainId, view.latest.number.toString(), view.latest.timestamp.toString()]);
    await resumeRecords(pool, profile.chainId, view.latest.timestamp);
  } catch (error) { report("chain clock", error); /* Lists fall back to the server clock once the record is stale. */ }
}
