/**
 * Settlement signing, status and reconciliation against real PostgreSQL transactions, review code and reconciler, with
 * the chain replaced only at the RPC boundary (tests/support/stub-chain.ts) and signatures made by viem local accounts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { decodeFunctionData, parseAbi, parseSignature, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { chainTimes, competitionAbi } from "../../lib/competitive/funding";
import { DAY } from "../../lib/competitive/lifecycle";
import { participationHistory } from "../../lib/competitive/marketplace";
import { finalizeResolution } from "../../lib/competitive/review";
import { fallbackPlan, reconcileSettlement, settlementPlan, settlementStatus } from "../../lib/competitive/settlement";
import { runCompetitiveJob } from "../../lib/competitive/jobs";
import { ledger, ledgerQuery } from "../../lib/competitive/ledger";
import { evaluatePure } from "../../lib/verification/engine";
import { poolFor } from "../../lib/platform/database";
import { appoint, disposableSchema, person, seedPeople, seedSubmission, seedTask, testDatabaseUrl } from "../support/pg-fixture";
import { mirrorEscrow, registeredRuntime, StubChain, stubContract, stubProfile, stubToken } from "../support/stub-chain";
import { LEGACY_SETTLEMENT_PROFILES } from "../../lib/competitive/policies";

const deliverables = [{ name: "answer.json", format: "json" }];
const criteria = [{ id: "shape", method: "artifact-format@1", deliverable: "answer.json" }];
const engine = { pure: async (input: Parameters<typeof evaluatePure>[0]) => evaluatePure(input), sandbox: async () => ({ kind: "infrastructure" as const, code: "sandbox-unavailable", message: "none" }), profile: () => null };
const attempt = <T>(run: () => Promise<T>) => Promise.resolve().then(run);
const zero = `0x${"0".repeat(64)}` as Hex;
const reason = "The committed criteria determine this outcome.";

describe.skipIf(!testDatabaseUrl)("competitive settlement on PostgreSQL", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const keys = { sponsor: privateKeyToAccount(generatePrivateKey()), primary: privateKeyToAccount(generatePrivateKey()), backup: privateKeyToAccount(generatePrivateKey()) };
  const sponsor = person("st-sponsor");
  const primary = person("st-primary", true);
  const backup = person("st-backup", true);
  const entrant = person("st-entrant");
  const outsider = person("st-outsider");
  const reader = person("st-reader");

  /** A funded task whose escrow wallets are the viem accounts, with both reviewers appointed and the escrow confirmed. */
  async function competition(onChain = true) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: stubProfile, deliverables, criteria,
      wallets: { sponsor: keys.sponsor.address, primary: keys.primary.address, backup: keys.backup.address } });
    await appoint(pool, task.id, primary.id);
    await appoint(pool, task.id, backup.id);
    const escrow = onChain ? await mirrorEscrow(chain, pool, task) : null;
    return { ...task, ...chainTimes(task.draft), escrow: escrow?.escrow ?? null, record: escrow?.record ?? null };
  }
  async function enter(taskId: string) {
    const submission = await seedSubmission(pool, taskId, entrant.id, [{ name: "answer.json", format: "json", content: "[1]" }]);
    while (await runCompetitiveJob(database, { workerId: "settlement-test", engine })) { /* drain */ }
    return submission;
  }
  async function resolve(task: { id: string; challengeEnd: bigint }) {
    chain.at(task.challengeEnd + BigInt(10));
    return finalizeResolution(task.id, primary.session, { reason });
  }

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "settle"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    await seedPeople([sponsor, primary, backup, entrant, outsider]);
    await seedPeople([reader], ["tasks:read"]);
    for (const [who, account] of [[primary, keys.primary], [backup, keys.backup]] as const) {
      await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2)", [who.id, account.address.toLowerCase()]);
    }
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(() => chain.reset());

  it("prepares the typed resolution only for the active reviewer and turns a valid signature into the settle transaction", async () => {
    const task = await competition();
    const submission = await enter(task.id);
    const plan = (token: string, value: unknown = {}) => attempt(() => settlementPlan(task.id, token, value));

    // Submission stage: nobody may sign. Primary window: only the primary reviewer, and only after a final resolution.
    await expect(plan(primary.session)).rejects.toMatchObject({ status: 403 });
    chain.at(task.challengeEnd + BigInt(10));
    for (const who of [backup, sponsor, entrant, outsider]) await expect(plan(who.session)).rejects.toMatchObject({ status: 403 });
    await expect(plan(primary.session)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/final resolution/) });
    await expect(plan(primary.credential)).rejects.toMatchObject({ status: 401 });
    await expect(plan(primary.session, { signature: "0x", extra: true })).rejects.toMatchObject({ status: 400 });

    const { resolution, resolutionHash } = await finalizeResolution(task.id, primary.session, { reason });
    expect(resolution).toMatchObject({ decision: "pay", winner: submission.id, recipient: submission.payoutAddress, artifactHash: submission.bundleHash });

    const unsigned = await plan(primary.session);
    const primaryWallet = keys.primary.address.toLowerCase();
    expect(unsigned).toMatchObject({ from: primaryWallet, expiresAt: Number(task.challengeEnd + DAY), resolutionHash });
    expect(unsigned.typedData).toMatchObject({ primaryType: "Resolution", domain: { name: "Vector Competition", version: "1", chainId: 31337, verifyingContract: stubContract },
      message: { escrowId: task.escrow, resolutionHash: `0x${resolutionHash}`, artifactHash: `0x${submission.bundleHash}`, recipient: submission.payoutAddress, outcome: 1 } });
    expect(unsigned).not.toHaveProperty("transaction");

    const typedData = unsigned.typedData!;
    await expect(plan(primary.session, { signature: await keys.backup.signTypedData(typedData) })).rejects.toMatchObject({ status: 403 });
    await expect(plan(primary.session, { signature: await keys.primary.signTypedData({ ...typedData, message: { ...typedData.message, outcome: 2 } }) }))
      .rejects.toMatchObject({ status: 403 });
    await expect(plan(primary.session, { signature: "0x1234" })).rejects.toMatchObject({ status: 403 });
    await expect(plan(primary.session, { signature: 7 })).rejects.toMatchObject({ status: 403 });
    await expect(plan(primary.session, { signature: `0x${"00".repeat(65)}` })).rejects.toMatchObject({ status: 403 });
    const signature = await keys.primary.signTypedData(typedData);
    const signed = await plan(primary.session, { signature });
    expect(signed).toMatchObject({ from: primaryWallet, resolutionHash, transaction: { to: stubContract } });
    const call = decodeFunctionData({ abi: competitionAbi, data: signed.transaction!.data });
    expect(call.functionName).toBe("settle");
    const [decision, v, r, s] = call.args as unknown as [Record<string, unknown>, number, Hex, Hex];
    const parts = parseSignature(signature);
    expect([v, r, s]).toEqual([parts.yParity === 1 ? 28 : 27, parts.r, parts.s]);
    expect({ ...decision, recipient: String(decision.recipient).toLowerCase() }).toEqual(typedData.message);

    // The signing window is judged on the chain head: one second before the primary window ends at the head, it is over.
    chain.at(task.challengeEnd + DAY - BigInt(1));
    await expect(plan(primary.session)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/signing window ended/) });
    // Then the backup reviewer, and only the backup, may sign for one more day.
    chain.at(task.challengeEnd + DAY);
    await expect(plan(primary.session)).rejects.toMatchObject({ status: 403 });
    const fallback = await plan(backup.session);
    expect(fallback).toMatchObject({ from: keys.backup.address.toLowerCase(), expiresAt: Number(task.challengeEnd + DAY * BigInt(2)) });
    expect((await plan(backup.session, { signature: await keys.backup.signTypedData(fallback.typedData!) })).transaction!.to).toBe(stubContract);
    await expect(plan(backup.session, { signature })).rejects.toMatchObject({ status: 403 });
  });

  it("separates authorization from execution: a recorded reviewer signature is executable by any party until its stage ends (U-2)", async () => {
    const task = await competition();
    const submission = await enter(task.id);
    await resolve(task);
    const unsigned = await settlementPlan(task.id, primary.session, {});
    expect((await settlementStatus(task.id, entrant.session, true)).authorization).toBeNull();
    const signed = await settlementPlan(task.id, primary.session, { signature: await keys.primary.signTypedData(unsigned.typedData!) });
    expect(signed).toMatchObject({ authorized: true, transaction: { to: stubContract } });
    // Every party sees the same executable transaction; the signature itself is not listed in the history.
    for (const [token, human] of [[entrant.credential, false], [sponsor.session, true], [backup.session, true]] as const) {
      const status = await settlementStatus(task.id, token, human);
      expect(status).toMatchObject({ policy: "reviewer-signature@1", authorization: { stage: "primary", reviewerId: primary.id, signer: keys.primary.address.toLowerCase(),
        validUntil: new Date(Number(task.challengeEnd + DAY) * 1000).toISOString(), transaction: signed.transaction } });
      expect(JSON.stringify(status.authorizations)).not.toContain("signature");
    }
    // Signing again in the same stage is idempotent: one authorization per stage.
    await settlementPlan(task.id, primary.session, { signature: await keys.primary.signTypedData(unsigned.typedData!) });
    expect((await pool.query("SELECT FROM vector_competitive_settlement_authorizations WHERE task_id = $1", [task.id])).rowCount).toBe(1);
    expect((await pool.query("SELECT FROM vector_competitive_notifications WHERE task_id = $1 AND kind = 'settlement-authorized' AND recipient_id = $2", [task.id, entrant.id])).rowCount).toBeGreaterThan(0);
    await expect(pool.query("DELETE FROM vector_competitive_settlement_authorizations WHERE task_id = $1", [task.id])).rejects.toThrow();
    // When the primary stage ends at the chain head the authorization is history only: the contract would refuse it.
    chain.at(task.challengeEnd + DAY - BigInt(1));
    const expired = await settlementStatus(task.id, entrant.credential, false);
    expect(expired.authorization).toBeNull();
    expect(expired.authorizations).toEqual([expect.objectContaining({ stage: "primary", reviewerId: primary.id })]);
    expect(submission.payoutAddress).toBeTruthy();
  });

  it("offers the reviewer-timeout refund to any party exactly when the backup window ends, and never twice (U-1)", async () => {
    const task = await competition();
    await enter(task.id);
    await resolve(task);
    const opens = task.challengeEnd + DAY * BigInt(2);
    const fallback = (token: string, human: boolean) => attempt(() => fallbackPlan(task.id, token, human));
    for (const [token, human] of [[outsider.session, true], [outsider.credential, false], [sponsor.credential, false]] as const) {
      await expect(fallback(token, human)).rejects.toMatchObject({ status: 404 });
    }
    await expect(fallback(reader.credential, false)).rejects.toMatchObject({ status: 403 });
    // One second before the boundary at the chain head the backup reviewer still has authority, so the refund is refused.
    chain.at(opens - BigInt(2));
    await expect(fallback(entrant.credential, false)).rejects.toMatchObject({ status: 409, code: "fallback-not-available", message: expect.stringContaining(new Date(Number(opens) * 1000).toISOString()) });
    expect((await settlementStatus(task.id, sponsor.session, true)).fallback).toEqual({ policy: "sponsor-refund-after-reviewer-timeout@1", availableAt: new Date(Number(opens) * 1000).toISOString(), available: false });
    chain.at(opens - BigInt(1));
    for (const [token, human] of [[entrant.credential, false], [sponsor.session, true], [primary.session, true]] as const) {
      const plan = await fallback(token, human);
      expect(plan).toMatchObject({ policy: "sponsor-refund-after-reviewer-timeout@1", recipient: keys.sponsor.address.toLowerCase(), transaction: { to: stubContract } });
      const call = decodeFunctionData({ abi: competitionAbi, data: plan.transaction.data });
      expect([call.functionName, call.args]).toEqual(["refundAfterReviewerTimeout", [task.escrow]]);
    }
    const open = await settlementStatus(task.id, entrant.credential, false);
    expect(open).toMatchObject({ authorization: null, fallback: { available: true, transaction: { to: stubContract } } });
    // Once the refund is on chain it is terminal: no second refund, and status reports it after reconciliation.
    task.record!.status = 4;
    chain.settled(task.escrow!, 4, BigInt(80), { recipient: keys.sponsor.address });
    await expect(fallback(entrant.credential, false)).rejects.toMatchObject({ status: 409, code: "already-settled" });
    expect(await reconcileSettlement(task.id, entrant.credential, false)).toMatchObject({ status: "timeout-refunded", fallback: { available: false } });
    await expect(settlementPlan(task.id, backup.session, {})).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/confirmed funded/) });
  });

  it("keeps an agreement committed under escrow generation 1 settleable, with its own 30-day recovery and labels", async () => {
    const { label: _label, confirmations: _confirmations, ...rules } = LEGACY_SETTLEMENT_PROFILES.find(item => item.version === 1)!;
    const legacy = { ...rules, contractAddress: stubContract, tokenAddress: stubToken };
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: legacy, deliverables, criteria,
      wallets: { sponsor: keys.sponsor.address, primary: keys.primary.address, backup: keys.backup.address } });
    await appoint(pool, task.id, primary.id);
    await appoint(pool, task.id, backup.id);
    const { escrow, record } = await mirrorEscrow(chain, pool, task);
    const { challengeEnd } = chainTimes(task.draft);
    chain.code = registeredRuntime(stubToken, 1);
    await enter(task.id);
    await resolve({ id: task.id, challengeEnd });
    // The reviewer-signature path is the same in both generations.
    const plan = await settlementPlan(task.id, primary.session, {});
    expect(plan.from.toLowerCase()).toBe(keys.primary.address.toLowerCase());
    // Generation 1 has no reviewer-timeout refund: its recovery opens 30 days after the backup window, via recoverUnresolved.
    const opens = challengeEnd + DAY * BigInt(32);
    chain.at(challengeEnd + DAY * BigInt(3));
    await expect(attempt(() => fallbackPlan(task.id, entrant.credential, false))).rejects.toMatchObject({ status: 409, code: "fallback-not-available",
      message: expect.stringContaining("escrow generation 1") });
    expect((await settlementStatus(task.id, sponsor.session, true)).fallback).toEqual({ policy: "legacy-unresolved-recovery@1",
      availableAt: new Date(Number(opens) * 1000).toISOString(), available: false });
    chain.at(opens - BigInt(1));
    const recovery = await attempt(() => fallbackPlan(task.id, entrant.credential, false));
    const call = decodeFunctionData({ abi: parseAbi(["function recoverUnresolved(bytes32 id)"]), data: recovery.transaction.data as Hex });
    expect([recovery.policy, call.functionName, call.args]).toEqual(["legacy-unresolved-recovery@1", "recoverUnresolved", [escrow]]);
    record.status = 4;
    chain.settled(escrow, 4, BigInt(80), { recipient: keys.sponsor.address });
    const settled = await reconcileSettlement(task.id, entrant.credential, false);
    // The stub records no Funded log for a mirrored escrow, so the terminal receipt is the only event.
    expect(settled.events.map(item => item.event)).toEqual(["unresolved"]);
    expect(settled.fallback.policy).toBe("legacy-unresolved-recovery@1");
  });

  it("labels the generation-2 status-4 receipt as the reviewer-timeout refund in the event history", async () => {
    const task = await competition();
    await enter(task.id);
    await resolve(task);
    chain.at(task.challengeEnd + DAY * BigInt(2));
    task.record!.status = 4;
    chain.settled(task.escrow!, 4, BigInt(80), { recipient: keys.sponsor.address });
    const view = await reconcileSettlement(task.id, entrant.credential, false);
    expect(view.status).toBe("timeout-refunded");
    expect(view.events.map(item => item.event)).toEqual(["timeout-refunded"]);
    expect(view.history.map(item => item.event)).toEqual(["timeout-refunded"]);
  });

  it("refuses the refund when the escrow is not confirmed as funded", async () => {
    const pending = await competition(false);
    await expect(attempt(() => fallbackPlan(pending.id, sponsor.session, true))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/no confirmed funded escrow/) });
  });

  it("reports settlement only to parties and moves from confirmed to paid once the matching receipt is reconciled", async () => {
    const task = await competition();
    const submission = await enter(task.id);
    expect(await settlementStatus(task.id, entrant.credential, false)).toMatchObject({ status: "confirmed", events: [], history: [], resolutionHash: null, confirmations: 2, reconciliation: null });
    for (const [token, human] of [[sponsor.session, true], [primary.session, true], [backup.session, true], [entrant.session, true]] as const) {
      expect((await settlementStatus(task.id, token, human)).status).toBe("confirmed");
    }
    for (const [token, human] of [[sponsor.credential, false], [outsider.session, true], [outsider.credential, false]] as const) {
      await expect(settlementStatus(task.id, token, human)).rejects.toMatchObject({ status: 404 });
    }
    await expect(settlementStatus(task.id, reader.credential, false)).rejects.toMatchObject({ status: 403 });
    await expect(settlementStatus(randomUUID(), sponsor.session, true)).rejects.toMatchObject({ status: 404 });
    await expect(reconcileSettlement(task.id, outsider.session, true)).rejects.toMatchObject({ status: 404 });
    await expect(reconcileSettlement(task.id, sponsor.credential, false)).rejects.toMatchObject({ status: 404 });
    expect((await pool.query("SELECT FROM vector_competitive_chain_cursors WHERE task_id = $1", [task.id])).rowCount).toBe(0);

    const { resolutionHash } = await resolve(task);
    chain.funded(task.escrow!, task.record!, BigInt(5));
    task.record!.status = 2;
    chain.settled(task.escrow!, 2, BigInt(50), { recipient: submission.payoutAddress as Hex, resolutionHash: `0x${resolutionHash}`, artifactHash: `0x${submission.bundleHash}` });
    expect(await settlementStatus(task.id, entrant.credential, false)).toMatchObject({ status: "awaiting-reconciliation", resolutionHash, events: [] });

    const paid = await reconcileSettlement(task.id, entrant.credential, false);
    expect(paid).toMatchObject({ status: "paid", resolutionHash, reconciliation: { scannedThrough: "99", complete: true, lastError: null } });
    expect(paid.events.map(item => [item.event, item.blockNumber])).toEqual([["funded", "5"], ["paid", "50"]]);
    expect(paid.events[1]).toMatchObject({ content: { recipient: submission.payoutAddress, resolutionHash, artifactHash: submission.bundleHash }, blockHash: chain.hash(BigInt(50)) });
    expect(await settlementStatus(task.id, sponsor.session, true)).toMatchObject({ status: "paid" });
    const history = await participationHistory(entrant.session);
    expect(history.reservations.find(item => item.taskId === task.id)).toMatchObject({ submissionId: submission.id, outcome: "won", lifecycle: { phase: "paid" } });
  });

  it("lists the recorded transactions of an agreement to its people, once each, and to nobody else", async () => {
    const task = await competition();
    const submission = await enter(task.id);
    const all = { limit: 100, offset: 0 }, of = async (token: string, human: boolean) => (await ledger(token, human, all)).transactions.filter(item => item.taskId === task.id);
    // What the chain holds is no entry before the reconciler has recorded it, and reading the list records nothing.
    const { resolutionHash } = await resolve(task);
    chain.funded(task.escrow!, task.record!, BigInt(5));
    task.record!.status = 2;
    chain.settled(task.escrow!, 2, BigInt(50), { recipient: submission.payoutAddress as Hex, resolutionHash: `0x${resolutionHash}`, artifactHash: `0x${submission.bundleHash}` });
    expect(await of(sponsor.session, true)).toEqual([]);
    await reconcileSettlement(task.id, sponsor.session, true);

    for (const [token, human, role] of [[sponsor.session, true, "sponsor"], [primary.session, true, "reviewer"], [backup.session, true, "reviewer"], [entrant.session, true, "participant"], [entrant.credential, false, "participant"]] as const) {
      const entries = await of(token, human);
      expect(entries.map(item => [item.event, item.blockNumber, item.role]).sort()).toEqual([["funded", "5", role], ["paid", "50", role]]);
      expect(entries[0]).toMatchObject({ title: task.draft.title, chainId: 31337, reward: { atomic: "1000000" }, transactionHash: expect.stringMatching(/^0x[0-9a-f]{64}$/), manifestHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    }
    // An agent credential acts for a participant only, so it does not show what its account gave as a sponsor or reviews.
    for (const [token, human] of [[sponsor.credential, false], [primary.credential, false], [outsider.session, true], [outsider.credential, false]] as const) expect(await of(token, human)).toEqual([]);
    await expect(ledger(reader.credential, false, all)).rejects.toMatchObject({ status: 403 });
    await expect(ledger("", true, all)).rejects.toMatchObject({ status: 401 });

    // After a reorganisation the same transaction is recorded again in its new block. It counts once, where it was seen last.
    await pool.query(`INSERT INTO vector_competitive_settlement_receipts (task_id, tx_hash, block_hash, block_number, event_index, event, content)
      SELECT task_id, tx_hash, '0x' || repeat('d', 64), 51, event_index, event, content FROM vector_competitive_settlement_receipts WHERE task_id = $1 AND event = 'paid'`, [task.id]);
    expect((await of(sponsor.session, true)).map(item => [item.event, item.blockNumber]).sort()).toEqual([["funded", "5"], ["paid", "51"]]);

    // A reviewer whose permission was taken away does not see it any more.
    await pool.query("UPDATE vector_reviewer_grants SET revoked_at = now(), revoked_by = granted_by WHERE user_id = $1", [backup.id]);
    try { expect(await of(backup.session, true)).toEqual([]); } finally { await pool.query("UPDATE vector_reviewer_grants SET revoked_at = NULL, revoked_by = NULL WHERE user_id = $1", [backup.id]); }
  });

  it("pages through the recorded transactions, the newest first", async () => {
    const whole = (await ledger(sponsor.session, true, { limit: 100, offset: 0 })).transactions, read: typeof whole = [];
    expect(whole.length).toBeGreaterThan(1);
    for (let cursor: string | null = "o0"; cursor;) {
      const page: Awaited<ReturnType<typeof ledger>> = await ledger(sponsor.session, true, ledgerQuery(new URLSearchParams({ limit: "1", cursor })));
      read.push(...page.transactions as typeof whole);
      cursor = page.nextCursor;
    }
    expect(read).toEqual(whole);
    expect(whole.map(item => item.recordedAt.getTime())).toEqual(whole.map(item => item.recordedAt.getTime()).sort((a, b) => b - a));
    expect(ledgerQuery(new URLSearchParams())).toEqual({ limit: 50, offset: 0 });
    for (const wrong of ["limit=0", "limit=101", "limit=x", "cursor=5", "cursor=o-1", "taskId=1"]) expect(() => ledgerQuery(new URLSearchParams(wrong))).toThrow(expect.objectContaining({ status: 400 }));
  });

  it("recognizes a refund that matches the frozen no-eligible resolution", async () => {
    const task = await competition();
    const { resolution, resolutionHash } = await resolve(task);
    expect(resolution).toMatchObject({ decision: "refund", winner: null, recipient: keys.sponsor.address.toLowerCase(), artifactHash: null });
    task.record!.status = 3;
    chain.settled(task.escrow!, 3, BigInt(60), { recipient: keys.sponsor.address, resolutionHash: `0x${resolutionHash}`, artifactHash: zero });
    expect(await reconcileSettlement(task.id, sponsor.session, true)).toMatchObject({ status: "refunded", events: [{ event: "refunded" }] });
    expect(await settlementStatus(task.id, primary.session, true)).toMatchObject({ status: "refunded" });
  });

  it("flags a terminal record that contradicts the frozen resolution or the escrow status", async () => {
    const forged = await competition();
    await resolve(forged);
    forged.record!.status = 3;
    chain.settled(forged.escrow!, 3, BigInt(70), { recipient: keys.sponsor.address, resolutionHash: `0x${"ab".repeat(32)}`, artifactHash: zero });
    expect((await reconcileSettlement(forged.id, sponsor.session, true)).status).toBe("unrecognized-chain-record");

    const contradictory = await competition();
    const { resolutionHash } = await resolve(contradictory);
    contradictory.record!.status = 3;
    chain.settled(contradictory.escrow!, 2, BigInt(70), { recipient: keys.sponsor.address, resolutionHash: `0x${resolutionHash}`, artifactHash: zero });
    expect((await reconcileSettlement(contradictory.id, sponsor.session, true)).status).toBe("unrecognized-chain-record");

    // A terminal escrow with no resolution at all is never presented as a recognized payout.
    const unresolved = await competition();
    unresolved.record!.status = 2;
    chain.settled(unresolved.escrow!, 2, BigInt(70));
    expect((await reconcileSettlement(unresolved.id, sponsor.session, true)).status).toBe("unrecognized-chain-record");
  });

  it("reports an unconfirmed escrow, refuses tasks without an intent, and maps reorganizations and outages to 503", async () => {
    const pending = await competition(false);
    expect(await settlementStatus(pending.id, sponsor.session, true)).toMatchObject({ status: "awaiting-confirmation" });

    const unfunded = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: stubProfile, deliverables, criteria, unfunded: true });
    await expect(reconcileSettlement(unfunded.id, sponsor.session, true)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/no funding intent/) });

    const task = await competition();
    expect(await reconcileSettlement(task.id, sponsor.session, true)).toMatchObject({ status: "confirmed", reconciliation: { scannedThrough: "99", complete: false } });
    chain.failing = true;
    const outage = await reconcileSettlement(task.id, sponsor.session, true).catch(error => error);
    expect(outage).toMatchObject({ status: 503, retryAfter: 5 });
    await expect(settlementStatus(task.id, sponsor.session, true)).rejects.toMatchObject({ status: 503 });
    chain.failing = false;
    chain.branch = 1;
    const reorg = await reconcileSettlement(task.id, sponsor.session, true).catch(error => error);
    expect(reorg).toMatchObject({ status: 503, message: expect.stringMatching(/reorganized below this task's reconciliation cursor/) });
    expect(reorg.retryAfter).toBeUndefined();
    expect((await pool.query("SELECT last_error FROM vector_competitive_chain_cursors WHERE task_id = $1", [task.id])).rows).toEqual([{ last_error: "reorg-detected" }]);
  });
});
