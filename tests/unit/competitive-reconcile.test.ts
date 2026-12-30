/**
 * Bounded chain reconciliation (migration 012) and read-only views. The loopback JSON-RPC stub (tests/support/stub-chain.ts)
 * answers the observer's calls and eth_getLogs, recording every requested block range.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import type { Hex } from "viem";
import { chainTimes, testPolicy } from "../../lib/competitive/funding";
import { poolFor } from "../../lib/platform/database";
import { disposableSchema, person, seedPeople, seedTask, testDatabaseUrl } from "../support/pg-fixture";
import { StubChain, stubContract, stubContractCurrent, stubToken, type StubEscrow } from "../support/stub-chain";

const profile = { ...testPolicy, contractAddress: stubContract, tokenAddress: stubToken };
type Escrow = StubEscrow;

describe.skipIf(!testDatabaseUrl)("bounded chain reconciliation and read-only views", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const sponsor = person("reconcile-sponsor");
  const outsider = person("reconcile-outsider");

  async function fundedTask() {
    const task = await seedTask(pool, { owner: sponsor.id, profile, deliverables: [{ name: "a.json", format: "json" }],
      criteria: [{ id: "shape", method: "artifact-format@1", deliverable: "a.json" }] });
    const { rows: [row] } = await pool.query(`SELECT f.sponsor, f.primary_wallet, f.backup_wallet, f.escrow_key, m.digest FROM vector_competitive_funding f
      JOIN vector_competitive_manifests m USING (task_id) WHERE f.task_id = $1`, [task.id]);
    const { submissionEnd, challengeEnd } = chainTimes(task.draft);
    const record: Escrow = { sponsor: row.sponsor, manifest: `0x${row.digest}`, reward: BigInt(task.draft.rewardAtomic), primary: row.primary_wallet,
      backup: row.backup_wallet, submissionEnd, challengeEnd, status: 1 };
    chain.escrows.set(row.escrow_key, record);
    return { id: task.id, escrow: row.escrow_key as Hex, record };
  }
  const count = async (table: string, taskId: string) => (await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE task_id = $1`, [taskId])).rows[0].n;

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "reconcile"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    await seedPeople([sponsor, outsider]);
  });
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); await poolFor(database).end(); });
  beforeEach(() => { chain.reset(); vi.stubEnv("VECTOR_COMPETITIVE_SCAN_RANGE", "10"); });

  it("never writes during reads, even when the chain has moved on", async () => {
    const { settlementStatus } = await import("../../lib/competitive/settlement");
    const { reviewView } = await import("../../lib/competitive/review");
    const task = await fundedTask();
    chain.funded(task.escrow, task.record, BigInt(5));
    task.record.status = 4;
    chain.settled(task.escrow, 4, BigInt(50));
    const before = { observations: await count("vector_competitive_chain_observations", task.id), receipts: await count("vector_competitive_settlement_receipts", task.id) };
    expect((await settlementStatus(task.id, sponsor.session, true)).status).toBe("awaiting-reconciliation");
    expect((await reviewView(task.id, sponsor.session, true)).chainStatus).toBe(4);
    expect(await count("vector_competitive_chain_observations", task.id)).toBe(before.observations);
    expect(await count("vector_competitive_settlement_receipts", task.id)).toBe(before.receipts);
    expect(await count("vector_competitive_chain_cursors", task.id)).toBe(0);
    expect(chain.ranges).toEqual([]);
  });

  it("scans from the persisted cursor in bounded ranges, records receipts and transitions, then stops", async () => {
    const { reconcileChain } = await import("../../lib/competitive/reconcile");
    const { settlementStatus } = await import("../../lib/competitive/settlement");
    const task = await fundedTask();
    chain.funded(task.escrow, task.record, BigInt(5));
    let [result] = await reconcileChain(database, { taskIds: [task.id] });
    // 8 chunks of 10 blocks per pass: blocks 0-79, never more than 10 blocks per request.
    expect(result).toMatchObject({ scannedThrough: "79", receipts: 1, complete: false, error: null });
    expect(chain.ranges.every(([from, to]) => to - from + BigInt(1) <= BigInt(10))).toBe(true);
    expect(chain.ranges[0][0]).toBe(BigInt(0));
    chain.ranges = [];
    task.record.status = 4;
    chain.settled(task.escrow, 4, BigInt(95));
    [result] = await reconcileChain(database, { taskIds: [task.id] });
    expect(result).toMatchObject({ scannedThrough: "99", receipts: 1, complete: true });
    expect(chain.ranges[0][0]).toBe(BigInt(80));
    const { rows } = await pool.query("SELECT status FROM vector_competitive_chain_observations WHERE task_id = $1 ORDER BY id", [task.id]);
    expect(rows.map(row => row.status)).toEqual([1, 4]);
    expect(await settlementStatus(task.id, sponsor.session, true)).toMatchObject({ status: "timeout-refunded", reconciliation: { scannedThrough: "99", complete: true } });
    // A complete cursor is no longer scanned by background passes.
    chain.ranges = [];
    expect((await reconcileChain(database)).some(item => item.taskId === task.id)).toBe(false);
    expect(chain.ranges.filter(([from]) => from >= BigInt(100))).toEqual([]);
  });

  it("records the deployment chain head and projects list lifecycles from it instead of the server clock", async () => {
    const { reconcileChain } = await import("../../lib/competitive/reconcile");
    const { listTasks } = await import("../../lib/competitive/service");
    const { profileSetting } = await import("../../lib/competitive/funding");
    const task = await fundedTask();
    const phase = async () => (await listTasks(sponsor.session)).tasks.find(item => item.id === task.id)!.lifecycle;
    // Without a recorded head the list falls back to the server clock, before the far-future deadline: open.
    await pool.query("DELETE FROM vector_competitive_chain_clock");
    expect(await phase()).toMatchObject({ clock: "server", phase: "open" });
    // The chain is past the challenge window: lists follow the recorded head once the reconciler has seen it.
    // The deployment's current profile is generation 4 at a new address on the same chain; the task keeps its committed
    // generation 2 profile and contract.
    vi.stubEnv("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", profileSetting({ ...profile, version: 4 }, stubContractCurrent, stubToken));
    chain.at(task.record.challengeEnd + BigInt(60));
    await reconcileChain(database, { taskIds: [task.id] });
    const { rows: [clock] } = await pool.query("SELECT chain_id, head_timestamp::text FROM vector_competitive_chain_clock");
    expect(clock).toEqual({ chain_id: 31337, head_timestamp: (task.record.challengeEnd + BigInt(61)).toString() });
    expect(await phase()).toMatchObject({ clock: "observed-chain", phase: "primary-review" });
    // A record older than 10 minutes is not used.
    await pool.query("UPDATE vector_competitive_chain_clock SET observed_at = clock_timestamp() - interval '11 minutes'");
    expect(await phase()).toMatchObject({ clock: "server", phase: "open" });
    // An unavailable chain records nothing new.
    chain.failing = true;
    await reconcileChain(database, { taskIds: [task.id] });
    expect((await pool.query("SELECT count(*)::int AS n FROM vector_competitive_chain_clock WHERE observed_at > clock_timestamp() - interval '1 minute'")).rows[0].n).toBe(0);
    vi.stubEnv("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", "");
  });

  it("refuses to advance past a reorganization below its cursor", async () => {
    const { reconcileChain } = await import("../../lib/competitive/reconcile");
    const task = await fundedTask();
    await reconcileChain(database, { taskIds: [task.id] });
    const { rows: [before] } = await pool.query("SELECT next_block::text, anchor_hash FROM vector_competitive_chain_cursors WHERE task_id = $1", [task.id]);
    chain.branch = 1;
    const [result] = await reconcileChain(database, { taskIds: [task.id] });
    expect(result.error).toBe("reorg-detected");
    const { rows: [after] } = await pool.query("SELECT next_block::text, anchor_hash, last_error FROM vector_competitive_chain_cursors WHERE task_id = $1", [task.id]);
    expect(after).toMatchObject({ next_block: before.next_block, anchor_hash: before.anchor_hash, last_error: "reorg-detected" });
  });

  it("says that the node is behind when the last block it read is gone, and records what is true now", async () => {
    const { reconcileChain } = await import("../../lib/competitive/reconcile");
    const { reconcileSettlement } = await import("../../lib/competitive/settlement");
    const task = await fundedTask();
    vi.stubEnv("VECTOR_COMPETITIVE_SCAN_RANGE", "2000");
    expect((await reconcileChain(database, { taskIds: [task.id] }))[0]).toMatchObject({ scannedThrough: "99", error: null });
    const cursor = async () => (await pool.query("SELECT next_block::text, anchor_hash, last_error FROM vector_competitive_chain_cursors WHERE task_id = $1", [task.id])).rows[0];
    const before = await cursor();
    // The chain is shorter than what was read, and the deposit is not in it: a reorganization, or a node that has not caught up.
    chain.head = BigInt(98);
    chain.escrows.delete(task.escrow);
    expect((await reconcileChain(database, { taskIds: [task.id] }))[0].error).toBe("chain-behind");
    expect(await cursor()).toEqual({ ...before, last_error: "chain-behind" });
    const { rows } = await pool.query("SELECT status FROM vector_competitive_chain_observations WHERE task_id = $1 ORDER BY id", [task.id]);
    expect(rows.map(row => row.status)).toEqual([1, 0]);
    await expect(reconcileSettlement(task.id, sponsor.session, true)).rejects.toMatchObject({ status: 503, code: "chain-behind", retryAfter: 5 });
    // Once the node has caught up on the same chain, reading goes on and the error is gone.
    chain.head = BigInt(110);
    chain.escrows.set(task.escrow, task.record);
    expect((await reconcileChain(database, { taskIds: [task.id] }))[0]).toMatchObject({ scannedThrough: "109", error: null });
    expect((await cursor()).last_error).toBeNull();
  });

  it("reaches funded tasks past many without a deposit, and stops asking once a deposit is impossible", async () => {
    const { reconcileChain } = await import("../../lib/competitive/reconcile");
    await pool.query("INSERT INTO vector_competitive_chain_cursors (task_id, next_block, complete) SELECT task_id, 0, true FROM vector_competitive_funding ON CONFLICT (task_id) DO UPDATE SET complete = true");
    const empty = [];
    for (let index = 0; index < 4; index++) empty.push(await fundedTask());
    for (const task of empty) { task.record.status = 0; chain.escrows.delete(task.escrow); }
    expect((await reconcileChain(database, { limit: 4 })).map(item => item.complete)).toEqual([false, false, false, false]);
    const funded = await fundedTask();
    chain.funded(funded.escrow, funded.record, BigInt(5));
    // Of the four without a deposit only two have a place in this pass, and the funded one does not wait for them.
    const pass = (await reconcileChain(database, { limit: 4 })).map(item => item.taskId);
    expect(pass).toHaveLength(3);
    expect(pass).toContain(funded.id);
    // The next pass takes the other two.
    const next = (await reconcileChain(database, { limit: 4 })).map(item => item.taskId);
    expect(new Set([...pass, ...next])).toEqual(new Set([funded, ...empty].map(task => task.id)));
    // The contract takes no deposit after the time to submit, so there is nothing left to wait for. The funded one goes on.
    chain.at(funded.record.submissionEnd);
    expect((await reconcileChain(database, { limit: 10 })).filter(item => item.complete).map(item => item.taskId).sort()).toEqual(empty.map(task => task.id).sort());
    expect((await reconcileChain(database, { limit: 10 })).map(item => item.taskId)).toEqual([funded.id]);
  });

  it("lets only parties to the task trigger reconciliation", async () => {
    const { reconcileSettlement } = await import("../../lib/competitive/settlement");
    const task = await fundedTask();
    await expect(reconcileSettlement(task.id, outsider.session, true)).rejects.toMatchObject({ status: 404 });
    expect(await count("vector_competitive_chain_cursors", task.id)).toBe(0);
    await expect(reconcileSettlement(task.id, sponsor.session, true)).resolves.toMatchObject({ status: "confirmed" });
    expect(await count("vector_competitive_chain_cursors", task.id)).toBe(1);
  });

  it("starts a new intent's cursor a bounded look-back before the planning head", async () => {
    const { cursorStart } = await import("../../lib/competitive/reconcile");
    vi.stubEnv("VECTOR_COMPETITIVE_SCAN_LOOKBACK", "1000");
    expect(cursorStart(BigInt(5000))).toBe(BigInt(4000));
    expect(cursorStart(BigInt(10))).toBe(BigInt(0));
    vi.stubEnv("VECTOR_COMPETITIVE_SCAN_RANGE", "0");
    expect(() => cursorStart(BigInt(1))).toThrow(/SCAN_RANGE/);
  });
});
