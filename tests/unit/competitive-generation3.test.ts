/**
 * Policy set @3 on escrow generation 3 against real PostgreSQL: the objective lane (either reviewer authorizes a
 * mechanically frozen resolution), the judgment lane (exactly one reviewer at a time, including the recovery turns),
 * the unresolved-verification refund, lane binding at funding, and the terminal deadline. The chain is replaced only at
 * the RPC boundary (tests/support/stub-chain.ts); signatures are made by viem local accounts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { decodeFunctionData, parseAbi, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { chainTimes } from "../../lib/competitive/funding";
import { DAY, stageBoundaries } from "../../lib/competitive/lifecycle";
import { correctVerification, finalizeResolution, nominateWinner, reviewView } from "../../lib/competitive/review";
import { fallbackPlan, settlementPlan, settlementStatus } from "../../lib/competitive/settlement";
import { listTasks } from "../../lib/competitive/service";
import { reviewerAppointments } from "../../lib/competitive/appointments";
import { participationHistory } from "../../lib/competitive/marketplace";
import { runCompetitiveJob } from "../../lib/competitive/jobs";
import { evaluatePure } from "../../lib/verification/engine";
import { poolFor } from "../../lib/platform/database";
import { appoint, disposableSchema, person, seedPeople, seedSubmission, seedTask, testDatabaseUrl, type SeedOptions } from "../support/pg-fixture";
import { mirrorEscrow, StubChain, stubContract, stubProfileV3 } from "../support/stub-chain";

const deliverables = [{ name: "answer.json", format: "json" }];
const criteria = [{ id: "shape", method: "artifact-format@1", deliverable: "answer.json" }];
const engine = { pure: async (input: Parameters<typeof evaluatePure>[0]) => evaluatePure(input), sandbox: async () => ({ kind: "infrastructure" as const, code: "sandbox-unavailable", message: "none" }), profile: () => null };
const attempt = <T>(run: () => Promise<T>) => Promise.resolve().then(run);
const HOUR = BigInt(3600);
const reason = "The committed criteria determine this outcome.";

describe.skipIf(!testDatabaseUrl)("policy set @3 on escrow generation 3", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const keys = { sponsor: privateKeyToAccount(generatePrivateKey()), primary: privateKeyToAccount(generatePrivateKey()), backup: privateKeyToAccount(generatePrivateKey()) };
  const sponsor = person("g3-sponsor");
  const primary = person("g3-primary", true);
  const backup = person("g3-backup", true);
  const [early, late] = [person("g3-early-entrant"), person("g3-late-entrant")];

  async function competition(options: Partial<SeedOptions> = {}, lane?: number) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: stubProfileV3, deliverables, criteria,
      wallets: { sponsor: keys.sponsor.address, primary: keys.primary.address, backup: keys.backup.address }, ...options });
    await appoint(pool, task.id, primary.id);
    await appoint(pool, task.id, backup.id);
    const objective = (options.selection?.method ?? "first-valid") !== "sponsor-choice";
    const escrow = await mirrorEscrow(chain, pool, task, 1, lane ?? (objective ? 1 : 2));
    const schedule = stageBoundaries({ ...task.draft, recoveryHours: 72 });
    return { ...task, ...chainTimes(task.draft), schedule, escrow: escrow.escrow };
  }
  async function enter(taskId: string, who: typeof early, content = "[1]") {
    const submission = await seedSubmission(pool, taskId, who.id, [{ name: "answer.json", format: "json", content }]);
    while (await runCompetitiveJob(database, { workerId: "generation-3-test", engine })) { /* drain */ }
    return submission;
  }
  const plan = (taskId: string, token: string, value: unknown = {}) => attempt(() => settlementPlan(taskId, token, value));

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "gen3"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    await seedPeople([sponsor, primary, backup, early, late]);
    for (const [who, account] of [[primary, keys.primary], [backup, keys.backup]] as const) {
      await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2)", [who.id, account.address.toLowerCase()]);
    }
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(() => { chain.reset(); chain.useGeneration3(); });

  it("objective lane: the active reviewer freezes a reviewer-free resolution that either reviewer may authorize until the terminal deadline", async () => {
    const task = await competition();
    const submission = await enter(task.id, early);
    chain.at(task.challengeEnd + BigInt(10));
    const view = await reviewView(task.id, backup.session, true);
    expect(view).toMatchObject({ lane: "objective", stage: "primary", activeReviewer: false, actions: { finalize: false, correct: false, rule: false } });
    // Freezing ends the correction stage, so the backup cannot freeze while the primary holds authority.
    await expect(attempt(() => finalizeResolution(task.id, backup.session, {}))).rejects.toMatchObject({ status: 403 });
    await expect(attempt(() => finalizeResolution(task.id, primary.session, { selection: submission.id }))).rejects.toMatchObject({ status: 409 });
    // No reason is needed and none enters the document.
    const { resolution, resolutionHash } = await finalizeResolution(task.id, primary.session, {});
    expect(resolution).toMatchObject({ version: 2, lane: "objective", selectionPolicy: "outcome-impact@1", decision: "pay", winner: submission.id,
      recipient: submission.payoutAddress, artifactHash: submission.bundleHash });
    expect(resolution).not.toHaveProperty("reviewerId");
    expect(resolution).not.toHaveProperty("reason");
    await expect(attempt(() => finalizeResolution(task.id, primary.session, {}))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already frozen/) });
    expect(await reviewView(task.id, backup.session, true)).toMatchObject({ actions: { finalize: false, sign: true } });

    // Both reviewers get the same typed data (domain version 3), valid until the terminal deadline.
    const byPrimary = await plan(task.id, primary.session);
    const byBackup = await plan(task.id, backup.session);
    expect(byPrimary).toMatchObject({ from: keys.primary.address.toLowerCase(), resolutionHash, expiresAt: Number(task.schedule.terminalEnd) });
    expect(byBackup).toMatchObject({ from: keys.backup.address.toLowerCase(), resolutionHash, expiresAt: Number(task.schedule.terminalEnd) });
    expect(byBackup.typedData!.domain).toMatchObject({ name: "Vector Competition", version: "3", verifyingContract: stubContract });
    expect(byBackup.typedData!.message).toEqual(byPrimary.typedData!.message);
    for (const who of [sponsor, early]) await expect(plan(task.id, who.session)).rejects.toMatchObject({ status: 403 });

    // The backup signs in the recovery period; the authorization is executable by anyone until the terminal deadline.
    chain.at(task.schedule.backupEnd + HOUR);
    const signed = await plan(task.id, backup.session, { signature: await keys.backup.signTypedData(byBackup.typedData!) });
    expect(signed).toMatchObject({ authorized: true, transaction: { to: stubContract } });
    expect((await settlementStatus(task.id, early.credential, false)).authorization).toMatchObject({ stage: "backup", signer: keys.backup.address.toLowerCase() });
    // chain.at sets the confirmed block's time; the head, which deadlines use, is one second later.
    chain.at(task.schedule.terminalEnd - BigInt(2));
    expect((await settlementStatus(task.id, sponsor.session, true)).authorization).not.toBeNull();
    chain.at(task.schedule.terminalEnd - BigInt(1));
    expect((await settlementStatus(task.id, sponsor.session, true))).toMatchObject({ authorization: null, lane: "objective", policy: "reviewer-authorization-lanes@1" });
    await expect(plan(task.id, backup.session)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/signing window ended/) });
    chain.at(task.schedule.terminalEnd);
    await expect(plan(task.id, backup.session)).rejects.toMatchObject({ status: 403 });
  });

  it("judgment lane: exactly one reviewer holds authority, and a signature is live again in its signer's recovery turn", async () => {
    const task = await competition({ selection: { method: "sponsor-choice", rules: "The clearest answer wins." } });
    const submission = await enter(task.id, early);
    chain.at(task.submissionEnd + BigInt(10));
    await nominateWinner(task.id, sponsor.session, { submissionId: submission.id, reason: "The clearest and most complete answer." });
    chain.at(task.challengeEnd + BigInt(10));
    expect(await reviewView(task.id, backup.session, true)).toMatchObject({ lane: "judgment", actions: { finalize: false, sign: false } });
    await expect(attempt(() => finalizeResolution(task.id, backup.session, { reason }))).rejects.toMatchObject({ status: 403 });
    expect((await settlementStatus(task.id, sponsor.session, true)).progress).toMatchObject({ state: "undecided", text: expect.stringContaining("a reviewer makes it final") });
    const { resolution, resolutionHash } = await finalizeResolution(task.id, primary.session, { reason });
    expect(resolution).toMatchObject({ version: 1, reviewerId: primary.id, decision: "pay", winner: submission.id });
    await expect(plan(task.id, backup.session)).rejects.toMatchObject({ status: 403 });

    // The primary signs in the last second of its first turn (head one second after the confirmed block): it expires with the turn.
    chain.at(task.schedule.primaryEnd - BigInt(2));
    const unsigned = await plan(task.id, primary.session);
    expect(unsigned).toMatchObject({ expiresAt: Number(task.schedule.primaryEnd), resolutionHash });
    await plan(task.id, primary.session, { signature: await keys.primary.signTypedData(unsigned.typedData!) });
    chain.at(task.schedule.primaryEnd - BigInt(1));
    expect((await settlementStatus(task.id, sponsor.session, true)).authorization).toBeNull();
    chain.at(task.schedule.primaryEnd);
    await expect(plan(task.id, primary.session)).rejects.toMatchObject({ status: 403 });
    expect((await plan(task.id, backup.session)).expiresAt).toBe(Number(task.schedule.backupEnd));

    // Recovery: the primary's turn first (its earlier signature is executable again), then the backup's.
    chain.at(task.schedule.backupEnd);
    const recovery = await reviewView(task.id, primary.session, true);
    expect(recovery).toMatchObject({ stage: "recovery-primary", recovery: true, activeReviewer: true, actions: { sign: true } });
    expect((await settlementStatus(task.id, sponsor.session, true)).authorization).toMatchObject({ stage: "primary" });
    expect((await plan(task.id, primary.session)).expiresAt).toBe(Number(task.schedule.recoveryPrimaryEnd));
    await expect(plan(task.id, backup.session)).rejects.toMatchObject({ status: 403 });
    chain.at(task.schedule.recoveryPrimaryEnd - BigInt(1));
    expect((await settlementStatus(task.id, sponsor.session, true)).authorization).toBeNull();
    chain.at(task.schedule.recoveryPrimaryEnd);
    expect((await plan(task.id, backup.session)).expiresAt).toBe(Number(task.schedule.terminalEnd));
    await expect(plan(task.id, primary.session)).rejects.toMatchObject({ status: 403 });
  });

  it("waits for a sponsor nominee whose verification is pending instead of letting a reviewer select another entry", async () => {
    const task = await competition({ selection: { method: "sponsor-choice", rules: "The clearest answer wins." } });
    const nominee = await enter(task.id, early);
    const other = await enter(task.id, late);
    chain.at(task.submissionEnd + BigInt(10));
    await nominateWinner(task.id, sponsor.session, { submissionId: nominee.id, reason: "The clearest and most complete answer." });
    chain.at(task.challengeEnd + BigInt(10));
    // The nominee's evidence is invalidated for re-execution and the job has not run yet: its eligibility is pending.
    await correctVerification(task.id, primary.session, { submissionId: nominee.id, disposition: "re-execute", basis: "infrastructure-defect", reason: "The sandbox host failed during this evaluation." });
    await expect(attempt(() => finalizeResolution(task.id, primary.session, { reason, selection: other.id }))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/cannot be overridden/) });
    await expect(attempt(() => finalizeResolution(task.id, primary.session, { reason }))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/still unresolved/) });
    while (await runCompetitiveJob(database, { workerId: "generation-3-test", engine })) { /* drain */ }
    const { resolution } = await finalizeResolution(task.id, primary.session, { reason });
    expect(resolution).toMatchObject({ decision: "pay", winner: nominee.id });
  });

  it("supersedes an unrecoverable sponsor nominee: an eligible entry is selected, and only without one is the sponsor refunded", async () => {
    for (const withOther of [true, false]) {
      const task = await competition({ selection: { method: "sponsor-choice", rules: "The clearest answer wins." } });
      const nominee = await enter(task.id, early);
      const other = withOther ? await enter(task.id, late) : null;
      chain.at(task.submissionEnd + BigInt(10));
      await nominateWinner(task.id, sponsor.session, { submissionId: nominee.id, reason: "The clearest and most complete answer." });
      chain.at(task.challengeEnd + BigInt(10));
      await correctVerification(task.id, primary.session, { submissionId: nominee.id, disposition: "unrecoverable", basis: "environment-defect", reason: "The evaluator image was corrupted for this run." });
      if (other) {
        await expect(attempt(() => finalizeResolution(task.id, primary.session, { reason }))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Select an eligible submission/) });
        const { resolution } = await finalizeResolution(task.id, primary.session, { reason, selection: other.id });
        expect(resolution).toMatchObject({ decision: "pay", winner: other.id });
      } else {
        const { resolution } = await finalizeResolution(task.id, primary.session, { reason });
        expect(resolution).toMatchObject({ decision: "unresolved-refund", blocking: [nominee.id] });
      }
    }
  });

  it("shows reviewers and participants the recovery period, not a timeout refund, until the terminal deadline", async () => {
    const task = await competition();
    await enter(task.id, early);
    const observe = (at: bigint) => pool.query(`INSERT INTO vector_competitive_chain_clock (chain_id, head_number, head_timestamp, observed_at) VALUES ($1, 1, $2, clock_timestamp())
      ON CONFLICT (chain_id) DO UPDATE SET head_timestamp = EXCLUDED.head_timestamp, observed_at = EXCLUDED.observed_at`, [stubProfileV3.chainId, at.toString()]);
    const phases = async () => [
      (await reviewerAppointments(primary.session)).appointments.find(item => item.id === task.id)!.lifecycle.phase,
      (await participationHistory(early.session)).reservations.find(item => item.taskId === task.id)!.lifecycle.phase,
    ];
    chain.at(task.schedule.backupEnd + BigInt(10));
    await observe(task.schedule.backupEnd + BigInt(10));
    expect(await phases()).toEqual(["recovery-review", "recovery-review"]);
    // The review page keeps the provisional outcome during recovery.
    expect((await reviewView(task.id, primary.session, true)).provisional).not.toBeNull();
    await observe(task.schedule.terminalEnd + BigInt(10));
    expect(await phases()).toEqual(["resolution-overdue", "resolution-overdue"]);
  });

  it("refunds the sponsor as unresolved verification only when every entry that could change the outcome is unrecoverable", async () => {
    const task = await competition();
    const first = await enter(task.id, early);
    const second = await enter(task.id, late);
    chain.at(task.challengeEnd + BigInt(10));
    // The earlier entry's evidence is declared unrecoverable: under first-valid it could still be the winner.
    await correctVerification(task.id, primary.session, { submissionId: first.id, disposition: "unrecoverable", basis: "environment-defect", reason: "The evaluator image was corrupted for this run." });
    const view = await reviewView(task.id, primary.session, true);
    expect(view.current).toMatchObject({ status: "pending" });
    expect(view.actions.finalize).toBe(true);
    // In the backup stage the backup holds authority and freezes; the document is the same shape as the primary's.
    chain.at(task.schedule.primaryEnd + BigInt(10));
    await expect(attempt(() => finalizeResolution(task.id, primary.session, {}))).rejects.toMatchObject({ status: 403 });
    const { resolution } = await finalizeResolution(task.id, backup.session, {});
    expect(resolution).not.toHaveProperty("reviewerId");
    expect(resolution).toMatchObject({ decision: "unresolved-refund", status: "unresolved", blocking: [first.id], winner: null, recipient: keys.sponsor.address.toLowerCase(), artifactHash: null });
    expect(resolution.candidates.find(item => item.id === second.id)).toMatchObject({ eligibility: "eligible" });
    const unsigned = await plan(task.id, primary.session);
    expect(unsigned.typedData!.message).toMatchObject({ outcome: 3, recipient: keys.sponsor.address.toLowerCase() });
    expect(unsigned.typedData!.message.artifactHash).toBe(`0x${"0".repeat(64)}`);
  });

  it("keeps a later unrecoverable entry from blocking an earlier eligible winner", async () => {
    const task = await competition();
    const first = await enter(task.id, early);
    const second = await enter(task.id, late);
    chain.at(task.challengeEnd + BigInt(10));
    await correctVerification(task.id, primary.session, { submissionId: second.id, disposition: "unrecoverable", basis: "infrastructure-defect", reason: "The sandbox host failed during this evaluation." });
    const { resolution } = await finalizeResolution(task.id, primary.session, {});
    expect(resolution).toMatchObject({ decision: "pay", winner: first.id });
  });

  it("does not recognize an escrow funded with a different lane than the agreement committed", async () => {
    const task = await competition({}, 2);
    await enter(task.id, early);
    chain.at(task.challengeEnd + BigInt(10));
    await expect(attempt(() => finalizeResolution(task.id, primary.session, {}))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/confirmed funded escrow/) });
    expect((await settlementStatus(task.id, sponsor.session, true)).status).toBe("awaiting-confirmation");
  });

  it("opens the authorization-timeout refund exactly at the terminal deadline and shows the recovery period in lists", async () => {
    const task = await competition();
    chain.at(task.schedule.terminalEnd - BigInt(2));
    await expect(attempt(() => fallbackPlan(task.id, sponsor.session, true))).rejects.toMatchObject({ status: 409, code: "fallback-not-available",
      message: expect.stringContaining("recovery period ends") });
    chain.at(task.schedule.terminalEnd - BigInt(1));
    const refund = await fallbackPlan(task.id, sponsor.session, true);
    expect(refund).toMatchObject({ policy: "sponsor-refund-after-authorization-timeout@1", availableAt: new Date(Number(task.schedule.terminalEnd) * 1000).toISOString() });
    expect(decodeFunctionData({ abi: parseAbi(["function refundAfterAuthorizationTimeout(bytes32 id)"]), data: refund.transaction.data as Hex }).args).toEqual([task.escrow]);
    expect(task.schedule.terminalEnd - task.challengeEnd).toBe(DAY * BigInt(5));
    // Lists project the committed schedule, including the recovery stages.
    const listed = (await listTasks(sponsor.session)).tasks.find(item => item.id === task.id)!;
    expect(listed.lifecycle.schedule.map(item => item.stage)).toEqual(["submission", "sponsor-review", "challenge", "primary", "backup", "recovery-primary", "recovery-backup"]);
  });
});
