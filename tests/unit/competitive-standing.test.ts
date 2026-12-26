/**
 * Policy set @4 on escrow generation 4 against real PostgreSQL: an outcome that the committed rules establish stands when nobody
 * responds. Covers automatic freezing, silence, lapsed challenges, agreements without reviewers, the attestor's checks and its
 * withdrawal, the sponsor's announcement and immediate payment, and when the refund opens. The chain is replaced only at the RPC
 * boundary (tests/support/stub-chain.ts); signatures are made by viem local accounts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { decodeFunctionData, hashTypedData, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { attest, withdraw } from "../../lib/competitive/attestation";
import { sweepDeadlines } from "../../lib/competitive/deadlines";
import { chainTimes, competitionAbiV4, profileSetting } from "../../lib/competitive/funding";
import { runCompetitiveJob } from "../../lib/competitive/jobs";
import { DAY } from "../../lib/competitive/lifecycle";
import { inbox } from "../../lib/competitive/inbox";
import { marketTask, reserveSlot } from "../../lib/competitive/marketplace";
import { reconcileChain } from "../../lib/competitive/reconcile";
import { correctVerification, establishedOutcome, finalizeResolution, freezeEstablished, independentAssessment, nominateWinner, openDispute, recoverOutcomes, reviewClock, reviewView, ruleOnDispute, type ResolutionDocument } from "../../lib/competitive/review";
import { listTasks, processTransaction } from "../../lib/competitive/service";
import { announcementPlan, fallbackPlan, outcomeTypedData, releasePlan, settlementPlan, settlementStatus } from "../../lib/competitive/settlement";
import { requestChanges, sponsorAssessment } from "../../lib/competitive/submissions";
import type { AgreementDraft } from "../../lib/competitive/types";
import { canonicalJson, sha256 } from "../../lib/platform/canonical";
import { poolFor } from "../../lib/platform/database";
import { evaluatePure } from "../../lib/verification/engine";
import { appoint, disposableSchema, person, seedPeople, seedSubmission, seedTask, testDatabaseUrl, type SeedOptions } from "../support/pg-fixture";
import { announceOutcome, mirrorEscrow, retireAttestor, StubChain, stubContract, stubProfileV4, stubToken } from "../support/stub-chain";

const deliverables = [{ name: "answer.json", format: "json" }];
const automatic = { id: "shape", method: "json-schema@1", deliverable: "answer.json", config: { schema: { type: "object", required: ["total"], properties: { total: { const: 42 } } } } };
const human = { id: "quality", method: "sponsor-review@1", deliverable: "answer.json" };
const engine = { pure: async (input: Parameters<typeof evaluatePure>[0]) => evaluatePure(input), sandbox: async () => ({ kind: "infrastructure" as const, code: "sandbox-unavailable", message: "none" }), profile: () => null };
const attempt = <T>(run: () => Promise<T>) => Promise.resolve().then(run);
const HOUR = BigInt(3600), SECOND = BigInt(1);
const reason = "The committed criteria determine this.";
const good = { total: 42 }, bad = { total: 1 };

describe.skipIf(!testDatabaseUrl)("standing outcomes on escrow generation 4", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const key = () => privateKeyToAccount(generatePrivateKey());
  const keys = { sponsor: key(), primary: key(), backup: key(), attestor: key(), stranger: key() };
  const sponsor = person("so-sponsor");
  const primary = person("so-primary", true);
  const backup = person("so-backup", true);
  const [early, late] = [person("so-early-entrant"), person("so-late-entrant")];

  type Options = Partial<SeedOptions> & { attested?: boolean; reviewed?: boolean };
  async function listed({ attested = true, reviewed = true, ...options }: Options = {}) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: reviewed ? primary.id : null, backup: reviewed ? backup.id : null, deliverables, criteria: [automatic],
      profile: { ...stubProfileV4, attestor: attested ? keys.attestor.address.toLowerCase() : null },
      wallets: { sponsor: keys.sponsor.address, primary: keys.primary.address, backup: keys.backup.address },
      ...(options.participation?.mode && options.participation.mode !== "open" ? { capacity: 1 } : {}), ...options });
    if (reviewed) for (const who of [primary, backup]) await appoint(pool, task.id, who.id);
    const judgment = options.selection?.method === "sponsor-choice" || options.criteria?.some(item => item.method === "sponsor-review@1");
    const { escrow, record } = await mirrorEscrow(chain, pool, task as Parameters<typeof mirrorEscrow>[2], 1, judgment ? 2 : 1, attested ? keys.attestor.address : undefined);
    const times = chainTimes(task.draft as unknown as AgreementDraft);
    return { ...task, ...times, reviewEnd: times.submissionEnd + times.reviewSeconds, escrow, record };
  }
  type Listed = Awaited<ReturnType<typeof listed>>;
  const drain = async () => { while (await runCompetitiveJob(database, { workerId: "standing-test", engine })) { /* every queued job */ } };
  async function enter(task: Listed, who: typeof early, answer: object = good) {
    const submission = await seedSubmission(pool, task.id, who.id, [{ name: "answer.json", format: "json", content: JSON.stringify(answer) }]);
    await drain();
    return submission;
  }
  const settled = (task: Listed) => settlementStatus(task.id, sponsor.session, true);
  const standing = async (task: Listed) => (await settled(task)).standing!;
  const freeze = async (task: Listed) => (await freezeEstablished(pool)).includes(task.id);
  const review = (task: Listed, who = sponsor) => reviewView(task.id, who.session, true);
  const frozen = async (task: Listed) => (await review(task)).resolution!;
  const events = async (task: Listed) => (await attest(pool, keys.attestor)).filter(item => item.taskId === task.id);
  const calls = (data: Hex) => decodeFunctionData({ abi: competitionAbiV4, data });
  /** The escrow calls that the attestor sends for `task` in one pass. */
  const sends = async (task: Listed) => {
    const names: string[] = [];
    const done = await attest(pool, keys.attestor, { send: async (profile, transaction) => {
      expect(transaction.to).toBe(profile.contractAddress);
      const { functionName, args } = calls(transaction.data);
      const about = args[0] as { escrowId: string } | string;
      if ((typeof about === "string" ? about : about.escrowId) === task.escrow) names.push(functionName);
      return `0x${"0f".repeat(32)}`;
    } });
    expect(done.filter(item => item.taskId === task.id && item.action === "sent")).toHaveLength(names.length);
    return names;
  };
  const notified = async (task: Listed, kind: string) => (await pool.query("SELECT recipient_id FROM vector_competitive_notifications WHERE task_id = $1 AND kind = $2", [task.id, kind])).rows.map(row => row.recipient_id).sort();

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "standing"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    vi.stubEnv("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", profileSetting(stubProfileV4, stubContract, stubToken, keys.attestor.address));
    await seedPeople([sponsor, primary, backup, early, late], ["tasks:read", "reservations:write", "submissions:read", "submissions:write"]);
    for (const [who, account] of [[primary, keys.primary], [backup, keys.backup]] as const) {
      await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2)", [who.id, account.address.toLowerCase()]);
    }
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(async () => { chain.reset(); chain.useGeneration4(); await pool.query("DELETE FROM vector_competitive_chain_clock"); await pool.query("DELETE FROM vector_restores"); });
  /** The next block, which the reconciliation has not read yet. */
  const block = () => { chain.head += BigInt(10); return chain.head - BigInt(5); };
  /** Moves the chain to `at` and lets Vector see it, as the worker's reconciliation pass does. */
  async function reach(task: Listed, at: bigint) { chain.at(at); await reconcileChain(pool, { taskIds: [task.id] }); }

  it("ranks a measured competition for the sponsor at once, and for the others without names when it is over", async () => {
    const total = { id: "total", method: "numeric-metric@1", deliverable: "answer.json", config: { aggregate: "value", pointer: "/total", maximum: 10 } };
    const task = await listed({ criteria: [total], selection: { method: "best-measured", metric: "total", direction: "min" } });
    const [second, first] = [await enter(task, early, { total: 9 }), await enter(task, late, { total: 3 })];
    expect((await review(task)).standings).toEqual([{ id: first.id, result: 3, own: false }, { id: second.id, result: 9, own: false }]);
    const theirs = async () => (await review(task, early)).standings;
    expect(await theirs()).toBeNull();
    await reach(task, task.reviewEnd + SECOND);
    expect(await theirs()).toEqual([{ result: 3, own: false }, { result: 9, own: true }]);
    await reach(task, task.challengeEnd + SECOND);
    expect(await freeze(task)).toBe(true);
    expect(await theirs()).toEqual([{ result: 3, own: false }, { result: 9, own: true }]);
    expect((await review(await listed())).standings).toBeNull();
  });

  it("tells those who may contest it why another submission is ahead, and shows its files to nobody", async () => {
    const task = await listed({ criteria: [automatic, human], selection: { method: "sponsor-choice", rules: "The clearest answer." } });
    const [chosen, other] = [await enter(task, early), await enter(task, late)];
    const why = { chosen: "The shortest of the two, and complete.", good: "Every figure has its source.", also: "Correct, and rather long.", late: "The first one leaves out the second year." };
    for (const [{ id }, text] of [[chosen, why.good], [other, why.also]] as const) await sponsorAssessment(task.id, sponsor.session, { submissionId: id, criterion: "quality", outcome: "passed", reason: text });
    await reach(task, task.submissionEnd + SECOND);
    await nominateWinner(task.id, sponsor.session, { submissionId: chosen.id, reason: why.chosen });
    const leading = async (who: typeof early) => (await review(task, who)).leading;
    expect(await leading(late)).toBeNull();
    await reach(task, task.reviewEnd + SECOND);
    expect(await leading(late)).toEqual({ submissionId: chosen.id, chosen: { by: "sponsor", reason: why.chosen }, decisions: [{ criterion: "quality", by: "sponsor", reason: why.good }] });
    expect([await leading(early), await leading(sponsor)]).toEqual([null, null]);
    const seen = await review(task, late);
    expect([seen.candidates.map(item => item.id), Object.keys(seen.deliveries)]).toEqual([[other.id], [other.id]]);

    // The choice falls, and a reviewer decides for the other one.
    const { id: disputeId } = await openDispute(task.id, late.credential, { submissionId: other.id, reason: why.late });
    await reach(task, task.challengeEnd + SECOND);
    await ruleOnDispute(task.id, primary.session, { disputeId, outcome: "upheld", reason });
    expect(await leading(late)).toBeNull();
    await finalizeResolution(task.id, primary.session, { selection: other.id, reason: why.late });
    expect(await leading(early)).toEqual({ submissionId: other.id, chosen: { by: "reviewer", reason: why.late }, decisions: [{ criterion: "quality", by: "sponsor", reason: why.also }] });
    expect(await leading(late)).toBeNull();
    const { audit } = await reviewView(task.id, late.credential, false, true);
    expect(audit!.decisions.at(-1)).toMatchObject({ kind: "resolution", actorId: primary.id, outcome: "pay", reason: why.late });
  });

  describe("without anybody acting", () => {
    it("pays the winner of automatic checks: frozen after the challenge window, signed, announced, and executable by anyone after 48 hours", async () => {
      const task = await listed();
      const submission = await enter(task, early);
      await enter(task, late);
      await reach(task, task.challengeEnd - BigInt(5));
      expect(await freeze(task)).toBe(false);
      await reach(task, task.challengeEnd + SECOND);
      expect(await freeze(task)).toBe(true);
      expect(await freeze(task)).toBe(false);
      const document = await frozen(task) as ResolutionDocument;
      expect(document).toMatchObject({ version: 2, lane: "objective", decision: "pay", winner: submission.id, recipient: submission.payoutAddress, artifactHash: submission.bundleHash });
      expect(document).not.toHaveProperty("reviewerId");
      expect(await notified(task, "resolution-finalized")).toEqual([backup.id, early.id, late.id, primary.id, sponsor.id].sort());

      expect(await standing(task)).toMatchObject({ proposer: { role: "attestor" }, signed: false, announced: null, transactions: {} });
      expect(await events(task)).toEqual([{ taskId: task.id, action: "signed" }]);
      expect(await events(task)).toEqual([]);
      const waiting = await standing(task);
      expect((await settled(task)).next).toEqual({ action: "announce", transaction: waiting.transactions.announce });
      expect(await sends(task)).toEqual(["propose"]);
      const { functionName, args } = calls(waiting.transactions.announce!.data);
      expect(functionName).toBe("propose");
      expect(args![0]).toMatchObject({ escrowId: task.escrow, recipient: expect.stringMatching(new RegExp(submission.payoutAddress, "i")), outcome: 1 });

      // Announced as signed: it can be executed by anyone, but only when the 48 hours are over.
      const proposal = hashTypedData(outcomeTypedData(stubProfileV4 as never, document, (await settled(task)).resolutionHash!, "Proposal"));
      const readyAt = task.challengeEnd + BigInt(2) * DAY;
      announceOutcome(chain, task.escrow, keys.attestor.address, proposal, readyAt, block());
      await reach(task, task.challengeEnd + BigInt(60));
      expect(await standing(task)).toMatchObject({ announced: { matches: true, executable: false } });
      expect((await standing(task)).transactions).toEqual({});
      expect(await sends(task)).toEqual([]);
      expect(await settled(task)).toMatchObject({ next: null, progress: { state: "announced", until: new Date(Number(readyAt) * 1000).toISOString() } });
      expect((await listTasks(sponsor.session)).tasks.find(item => item.id === task.id)!.lifecycle).toMatchObject({ phase: "announced", nextDeadline: new Date(Number(readyAt) * 1000).toISOString() });
      expect(await notified(task, "outcome-announced")).toContain(early.id);
      await reach(task, readyAt);
      expect(calls((await standing(task)).transactions.execute!.data).functionName).toBe("execute");
      expect((await settled(task)).next).toMatchObject({ action: "execute" });
      // Anybody can send it. The attestor does, so the winner needs no ether.
      expect(await sends(task)).toEqual(["execute"]);
      await sweepDeadlines(database, Number(readyAt));
      expect(await notified(task, "outcome-executable")).toContain(early.id);
      expect(await events(task)).toEqual([]);
    });

    it("refunds the sponsor when nothing was submitted, also by announcement", async () => {
      const task = await listed();
      await reach(task, task.challengeEnd + SECOND);
      expect(await freeze(task)).toBe(true);
      expect(await frozen(task)).toMatchObject({ decision: "refund", winner: null, recipient: keys.sponsor.address.toLowerCase() });
      expect(await events(task)).toEqual([{ taskId: task.id, action: "signed" }]);
    });

    it("leaves tasks to people where the rules do not decide, and tasks of earlier agreements alone", async () => {
      const open = await listed({ criteria: [automatic, human] });
      await enter(open, early);
      const choice = await listed({ selection: { method: "sponsor-choice", rules: "The clearest answer." } });
      await enter(choice, early);
      await reach(open, open.challengeEnd + SECOND);
      await reach(choice, choice.challengeEnd + SECOND);
      const done = await freezeEstablished(pool);
      expect(done).not.toContain(open.id);
      expect(done).not.toContain(choice.id);
      // A reviewer chooses. That document names the reviewer and the reason, and the attestor checks the choice.
      const { resolution } = await finalizeResolution(choice.id, primary.session, { reason, selection: (await reviewView(choice.id, primary.session, true)).candidates[0].id });
      expect(resolution).toMatchObject({ version: 1, reviewerId: primary.id, reason });
      expect(await events(choice)).toEqual([{ taskId: choice.id, action: "signed" }]);
    });
  });

  describe("silence of the sponsor", () => {
    const claim = { mode: "claim" as const, reservationMinutes: 60, maxReservationsPerAccount: 2, cooldownMinutes: 5 };
    it("accepts work of a single participant that passed every automatic check", async () => {
      const task = await listed({ criteria: [automatic, human], participation: claim });
      const submission = await enter(task, early);
      await reach(task, task.submissionEnd + BigInt(10));
      expect((await reviewView(task.id, sponsor.session, true)).candidates[0].outcomes[1]).toMatchObject({ status: "pending-human-review" });
      await reach(task, task.reviewEnd + BigInt(10));
      expect((await reviewView(task.id, early.session, true)).candidates[0].outcomes[1]).toMatchObject({ status: "passed", source: "silence" });
      await reach(task, task.challengeEnd + SECOND);
      expect(await freeze(task)).toBe(true);
      expect(await frozen(task)).toMatchObject({ version: 2, lane: "judgment", decision: "pay", winner: submission.id });
    });

    it("does not accept failed work, work with a request for changes, or an entry in a competition", async () => {
      const failed = await listed({ criteria: [automatic, human], participation: claim });
      await enter(failed, early, bad);
      const asked = await listed({ criteria: [automatic, human], participation: { ...claim, maxRevisions: 2 } });
      const { id } = await enter(asked, early);
      await requestChanges(asked.id, sponsor.session, { submissionId: id, message: "Please explain how you computed the total." });
      const competition = await listed({ criteria: [automatic, human] });
      await enter(competition, early);
      for (const task of [failed, asked, competition]) await reach(task, task.challengeEnd + SECOND);
      const done = await freezeEstablished(pool);
      expect(done).toContain(failed.id);
      expect(await frozen(failed)).toMatchObject({ decision: "refund" });
      expect(done).not.toContain(asked.id);
      expect(done).not.toContain(competition.id);
    });

    it("can still be corrected by the primary reviewer during the challenge window, and not after freezing", async () => {
      const task = await listed({ criteria: [automatic, human], participation: claim });
      const submission = await enter(task, early);
      await reach(task, task.reviewEnd + BigInt(10));
      expect((await reviewView(task.id, primary.session, true)).actions).toMatchObject({ assessIndependently: true, correct: true, rule: false, finalize: false });
      expect((await reviewView(task.id, backup.session, true)).actions).toMatchObject({ assessIndependently: false, correct: false });
      const judge = (token: string) => attempt(() => independentAssessment(task.id, token, { submissionId: submission.id, criterion: "quality", outcome: "failed", reason }));
      await expect(judge(backup.session)).rejects.toMatchObject({ status: 403 });
      await judge(primary.session);
      await reach(task, task.challengeEnd + SECOND);
      expect(await freeze(task)).toBe(true);
      expect(await frozen(task)).toMatchObject({ decision: "refund" });
      await expect(judge(primary.session)).rejects.toMatchObject({ status: 409 });
      await expect(attempt(() => correctVerification(task.id, primary.session, { submissionId: submission.id, disposition: "re-execute", basis: "replay-mismatch", reason }))).rejects.toMatchObject({ status: 409 });
    });
  });

  describe("challenges", () => {
    const contest = (task: Listed, who: typeof early, submissionId: string) => attempt(() => openDispute(task.id, who.session, { submissionId, criterion: "shape", reason: "My total is right, the check misread it." }));
    it("lapse 48 hours after the window without a ruling, and the contested result stands", async () => {
      const task = await listed();
      const winner = await enter(task, early);
      const rejected = await enter(task, late, bad);
      await reach(task, task.reviewEnd + BigInt(10));
      const dispute = await contest(task, late, rejected.id);
      await reach(task, task.challengeEnd + BigInt(2) * DAY - BigInt(10));
      expect(await freeze(task)).toBe(false);
      expect((await reviewView(task.id, late.session, true)).disputes[0]).toMatchObject({ lapsed: false });
      await reach(task, task.challengeEnd + BigInt(2) * DAY + BigInt(10));
      expect((await reviewView(task.id, late.session, true)).disputes[0]).toMatchObject({ outcome: null, lapsed: true });
      // The primary reviewer holds authority again at this time, but a lapsed challenge is over.
      await expect(attempt(() => ruleOnDispute(task.id, primary.session, { disputeId: dispute.id, outcome: "upheld", basis: "replay-mismatch", reason }))).rejects.toMatchObject({ code: "challenge-lapsed" });
      await expect(attempt(() => ruleOnDispute(task.id, backup.session, { disputeId: dispute.id, outcome: "dismissed", reason }))).rejects.toMatchObject({ status: 403 });
      expect(await freeze(task)).toBe(true);
      expect(await frozen(task)).toMatchObject({ winner: winner.id });
    });

    it("repeat the check exactly once in an agreement without reviewers", async () => {
      const task = await listed({ reviewed: false });
      const rejected = await enter(task, early, bad);
      await reach(task, task.reviewEnd + BigInt(10));
      const view = await reviewView(task.id, early.session, true);
      expect(view).toMatchObject({ reviewed: false, actions: { challenge: true } });
      await expect(attempt(() => openDispute(task.id, early.session, { submissionId: rejected.id, reason: "I object to the whole selection." }))).rejects.toMatchObject({ code: "no-reviewers" });
      expect(await contest(task, early, rejected.id)).toMatchObject({ kind: "rejection", effect: "re-execution-queued" });
      // Nothing is final while the check runs again.
      await reach(task, task.challengeEnd + SECOND);
      expect(await freeze(task)).toBe(false);
      await drain();
      expect((await pool.query("SELECT count(*)::int AS n FROM vector_competitive_evidence WHERE submission_id = $1", [rejected.id])).rows[0].n).toBe(2);
      expect((await pool.query("SELECT actor_id, basis FROM vector_competitive_corrections WHERE submission_id = $1", [rejected.id])).rows).toEqual([{ actor_id: "vector:rules", basis: "contested-result" }]);
      chain.at(task.reviewEnd + BigInt(20));
      await expect(contest(task, early, rejected.id)).rejects.toMatchObject({ status: 409 });
      await reach(task, task.challengeEnd + SECOND);
      expect(await freeze(task)).toBe(true);
      expect(await frozen(task)).toMatchObject({ decision: "refund" });
      expect(await events(task)).toEqual([{ taskId: task.id, action: "signed" }]);
    });
  });

  describe("the attestor", () => {
    async function decided(options: Options = {}) {
      const task = await listed(options);
      const submission = await enter(task, early);
      await reach(task, task.challengeEnd + SECOND);
      return { task, submission };
    }
    it("signs only what the recorded evidence leads to", async () => {
      const { task, submission } = await decided();
      // Somebody with write access to the database replaced the outcome before it was frozen.
      const document = { version: 2, lane: "objective", selectionPolicy: "outcome-impact@1", manifestHash: task.manifestHash, status: "winner", winner: submission.id, submissions: [],
        escrowKey: task.escrow, decision: "pay", recipient: keys.stranger.address.toLowerCase(), artifactHash: submission.bundleHash };
      await pool.query("INSERT INTO vector_competitive_resolutions (task_id, content) VALUES ($1, $2)", [task.id, Buffer.from(canonicalJson(document))]);
      expect(await events(task)).toEqual([{ taskId: task.id, action: "refused", detail: expect.stringMatching(/different outcome/) }]);
      expect(await standing(task)).toMatchObject({ signed: false, transactions: {} });
    });

    it("does nothing for agreements that name another attestor, or none", async () => {
      const { task } = await decided();
      const { task: unattested } = await decided({ attested: false });
      expect(await freeze(task)).toBe(true);
      expect((await attest(pool, keys.stranger))).toEqual([]);
      expect(await events(unattested)).toEqual([]);
    });

    it("watches every agreement, whatever the worker recorded and however many wait before it", async () => {
      // By the server clock these ended an hour ago. Nobody entered, so the rules decide a refund.
      const deadline = new Date(Date.now() - 3 * 3600_000).toISOString();
      const waiting = [await listed({ deadline }), await listed({ deadline }), await listed({ deadline })];
      const task = await listed({ deadline });
      await reach(task, task.challengeEnd + SECOND);
      announceOutcome(chain, task.escrow, keys.attestor.address, `0x${"66".repeat(32)}`, task.challengeEnd + BigInt(2) * DAY, block(), { recipient: keys.stranger.address });
      // The worker stopped long ago: its chain time is old, and the last status it recorded is not a confirmed deposit.
      await pool.query("UPDATE vector_competitive_chain_clock SET head_timestamp = 1 WHERE chain_id = 31337");
      await pool.query("INSERT INTO vector_competitive_chain_observations (task_id, status, block_number, block_hash) VALUES ($1, 0, 11, $2)", [task.id, `0x${"ab".repeat(32)}`]);
      const done = await attest(pool, keys.attestor, { limit: 1 });
      expect(done.filter(item => item.taskId === task.id)).toEqual([{ taskId: task.id, action: "withdrew", detail: expect.stringMatching(/did not sign/) }]);
      // One call per task is enough to reach each of them, although some can never be recorded by the rules alone.
      const { rows: [{ open }] } = await pool.query("SELECT count(*)::int AS open FROM vector_competitive_tasks");
      const reached = new Set<string>();
      for (let call = 0; call < open; call++) for (const id of await freezeEstablished(pool, 1)) reached.add(id);
      for (const item of waiting) expect(reached).toContain(item.id);
    });

    it("withdraws when an outcome was announced that it did not sign, and reviewers get 48 hours more", async () => {
      const { task } = await decided();
      await freeze(task);
      const terminal = task.challengeEnd + BigInt(5) * DAY;
      announceOutcome(chain, task.escrow, keys.attestor.address, `0x${"66".repeat(32)}`, terminal + DAY, block(), { recipient: keys.stranger.address });
      await reach(task, terminal - HOUR);
      expect(await standing(task)).toMatchObject({ announced: { matches: false } });
      expect((await standing(task)).transactions).toEqual({});
      expect(await sends(task)).toEqual(["retireAttestor"]);
      expect((await pool.query("SELECT kind FROM vector_competitive_outcome_signatures WHERE task_id = $1 AND kind = 'retirement'", [task.id])).rowCount).toBe(1);
      expect(await events(task)).toEqual([]);
      expect(await notified(task, "announcement-disputed")).toEqual([backup.id, early.id, primary.id, sponsor.id].sort());
      const { functionName, args } = calls((await standing(task)).transactions.withdrawAttestor!.data);
      expect([functionName, args![0]]).toEqual(["retireAttestor", task.escrow]);
      expect((await settled(task)).next).toMatchObject({ action: "withdraw-attestor" });

      const extendedTo = terminal + BigInt(47) * HOUR;
      retireAttestor(chain, task.escrow, block(), extendedTo);
      await reach(task, terminal + HOUR);
      expect((await listTasks(sponsor.session)).tasks.find(item => item.id === task.id)!.lifecycle).not.toMatchObject({ phase: "announced" });
      expect(await notified(task, "attestor-withdrawn")).toContain(primary.id);
      expect(await standing(task)).toMatchObject({ attestorWithdrawn: true, proposer: null, announced: null, transactions: {} });
      // Past the ordinary end, a reviewer can still settle, and nobody can take the refund.
      const plan = await settlementPlan(task.id, backup.session, {});
      expect(plan).toMatchObject({ expiresAt: Number(extendedTo) });
      expect(await settlementPlan(task.id, backup.session, { signature: await keys.backup.signTypedData(plan.typedData!) })).toMatchObject({ authorized: true });
      await expect(attempt(() => fallbackPlan(task.id, sponsor.session, true))).rejects.toMatchObject({ status: 409 });
      await reach(task, extendedTo);
      await expect(attempt(() => settlementPlan(task.id, backup.session, {}))).rejects.toMatchObject({ status: 403 });
      expect(await fallbackPlan(task.id, sponsor.session, true)).toMatchObject({ transaction: { to: stubContract } });
      expect(await events(task)).toEqual([]);
    });
  });

  describe("after a restore from a backup that is older than the chain", () => {
    const WAIT = BigInt(2) * DAY;
    /** Notes a restore: what happened from chain time `from` on is not in the records. */
    const restored = (from: bigint) => pool.query("INSERT INTO vector_restores (records_until, chain_id, chain_known_until) VALUES (clock_timestamp() - interval '1 hour', 31337, $1)", [from.toString()]);
    /** Work that was checked before the backup. The challenge window has ended, and nothing about the outcome is recorded. */
    async function decided(options: Options = {}) {
      const task = await listed(options);
      const submission = await enter(task, early);
      await reach(task, task.challengeEnd + SECOND);
      return { task, submission };
    }
    /** What the lost records said: the outcome that the rules lead to, without recording it. */
    const lost = (task: Listed) => processTransaction(task.id, async (client, view) => {
      const record = await marketTask(client, task.id);
      const { stage, now } = await reviewClock(client, record, view);
      const document = await establishedOutcome(client, record, { stage, now });
      const hash = sha256(canonicalJson(document));
      const typed = outcomeTypedData(record.profile, document, hash, "Proposal");
      return { typed, detail: { ...typed.message }, proposal: hashTypedData(typed) };
    });
    /** An announcement that no record leads to. Normally it pays somebody whose submission is not in the records any more. */
    const unknown = (task: Listed, recipient = keys.stranger.address.toLowerCase()) => {
      const typed = outcomeTypedData(stubProfileV4 as never, { escrowKey: task.escrow, decision: "pay", recipient, artifactHash: "88".repeat(32) } as ResolutionDocument, "77".repeat(32), "Proposal");
      return { typed, detail: { ...typed.message }, proposal: hashTypedData(typed) };
    };
    const announce = (task: Listed, { proposal, detail }: ReturnType<typeof unknown>, at = task.challengeEnd + BigInt(60)) =>
      announceOutcome(chain, task.escrow, keys.attestor.address, proposal, at + WAIT, block(), detail);
    const asked = async (task: Listed, who = primary) => (await inbox(who.session, true)).items.filter(item => item.taskId === task.id);

    it("the attestor takes its own announcement up again as soon as the outcome is recorded again", async () => {
      const { task, submission } = await decided();
      await restored(task.challengeEnd);
      announce(task, await lost(task));
      chain.at(task.challengeEnd + BigInt(90));
      // Before the worker has recorded the outcome again, and even before it has read the announcement.
      expect(await events(task)).toEqual([{ taskId: task.id, action: "kept", detail: expect.stringMatching(/records were lost\. If it is wrong/) }]);
      await reach(task, task.challengeEnd + BigInt(120));
      expect(await sends(task)).toEqual([]);
      expect(await standing(task)).toMatchObject({ announced: { matches: false, recordsLost: { decision: "pay", recipient: submission.payoutAddress } }, transactions: {} });
      expect((await settled(task)).progress).toMatchObject({ state: "announced", text: expect.stringMatching(/A payment to 0x.*lost its records of that time.*the attestor sends it, unless a reviewer settles it first/) });

      expect(await freeze(task)).toBe(true);
      expect(await events(task)).toEqual([]);
      expect(await standing(task)).toMatchObject({ announced: { matches: true, recordsLost: null } });
      await reach(task, task.challengeEnd + BigInt(60) + WAIT);
      expect(await sends(task)).toEqual(["execute"]);
      expect(await notified(task, "announcement-disputed")).toEqual([]);
    });

    it("an announcement stands that the remaining records do not lead to, and no other outcome is recorded over it", async () => {
      const { task } = await decided();
      await restored(task.challengeEnd);
      const payment = unknown(task);
      announce(task, payment);
      await reach(task, task.challengeEnd + BigInt(120));
      expect(await freeze(task)).toBe(false);
      expect(await events(task)).toEqual([{ taskId: task.id, action: "kept", detail: expect.stringContaining(`(pay, to ${keys.stranger.address.toLowerCase()})`) }]);
      expect(await asked(task)).toEqual([]);
      const readyAt = task.challengeEnd + BigInt(60) + WAIT;
      await reach(task, readyAt);
      const status = await settled(task);
      expect(status.progress).toMatchObject({ state: "ready", text: expect.stringContaining("cannot check this") });
      expect(calls(status.next!.transaction.data)).toMatchObject({ functionName: "execute", args: [{ ...payment.typed.message, recipient: keys.stranger.address }] });
      expect(await sends(task)).toEqual(["execute"]);

      Object.assign(chain.escrows.get(task.escrow)!, { status: 2 });
      chain.settled(task.escrow, 2, block(), payment.detail);
      await reach(task, readyAt + HOUR);
      expect(await recoverOutcomes(pool)).toEqual([]);
      expect(await settled(task)).toMatchObject({ status: "unrecognized-chain-record", progress: { state: "unread", text: expect.stringMatching(/the reward went to 0x.*no record of how this was decided: it was restored from a backup on \d{4}-\d\d-\d\d/) } });
    });

    it("says who sends an announcement that cannot be checked, and what it does as far as that is known", async () => {
      const judged = { attested: false, selection: { method: "sponsor-choice", rules: "The clearest answer." } } as const;
      const refund = (task: Listed) => {
        const typed = outcomeTypedData(stubProfileV4 as never, { escrowKey: task.escrow, decision: "refund", recipient: keys.sponsor.address.toLowerCase() } as ResolutionDocument, "77".repeat(32), "Proposal");
        return { typed, detail: { ...typed.message }, proposal: hashTypedData(typed) };
      };
      // The last one is an event that does not belong to the announcement the contract holds.
      const unread = (task: Listed) => ({ ...unknown(task), proposal: `0x${"66".repeat(32)}` as Hex });
      for (const [options, made, move, waiting, waited] of [
        [judged, unknown, "A payment to 0x", "anyone can send it, unless a reviewer settles it first.", "Anyone can send it now."],
        [{ reviewed: false }, refund, "A refund to the sponsor", "the attestor sends it. If it is wrong", "The attestor sends it next"],
        [{}, unread, "An outcome", "the attestor sends it, unless a reviewer settles it first.", "The attestor sends it next"],
      ] as const) {
        const { task } = await decided(options as Options);
        await pool.query("DELETE FROM vector_restores");
        await restored(task.challengeEnd);
        announce(task, made(task));
        await reach(task, task.challengeEnd + BigInt(120));
        const { progress } = await settled(task);
        expect(progress.state).toBe("announced");
        expect(progress.text.startsWith(`${move}`)).toBe(true);
        expect(progress.text).toContain(waiting);
        await reach(task, task.challengeEnd + BigInt(60) + WAIT);
        const later = await settled(task);
        expect(later.progress).toMatchObject({ state: "ready", text: expect.stringContaining(waited) });
        expect(Boolean(later.standing!.transactions.execute)).toBe(made !== unread);
      }
    });

    it("a payment made in that time is recorded again, because the records lead to exactly what the contract paid", async () => {
      const { task, submission } = await decided();
      const paid = await lost(task);
      await restored(task.challengeEnd);
      announce(task, paid);
      Object.assign(chain.escrows.get(task.escrow)!, { status: 2 });
      chain.settled(task.escrow, 2, block(), paid.detail);
      await reach(task, task.challengeEnd + BigInt(3) * DAY);
      expect((await settled(task)).status).toBe("unrecognized-chain-record");
      expect(await recoverOutcomes(pool)).toEqual([task.id]);
      expect(await settled(task)).toMatchObject({ status: "paid", progress: { state: "settled" } });
      expect(await frozen(task)).toMatchObject({ decision: "pay", winner: submission.id });
      expect(await recoverOutcomes(pool)).toEqual([]);
    });

    it("everything that is known to be wrong is still cancelled", async () => {
      // The outcome was final before the backup, so nothing about it can be missing.
      const { task: final } = await decided();
      expect(await freeze(final)).toBe(true);
      await restored(final.challengeEnd);
      announce(final, unknown(final));
      expect(await events(final)).toContainEqual({ taskId: final.id, action: "withdrew", detail: expect.stringMatching(/did not sign/) });

      // Since the restore a reviewer decided, and not for the one who is announced.
      const { task: again } = await decided({ selection: { method: "sponsor-choice", rules: "The clearest answer." } });
      await reach(again, again.challengeEnd + SECOND);
      await pool.query("DELETE FROM vector_restores");
      await restored(again.challengeEnd);
      announce(again, unknown(again));
      await reach(again, again.challengeEnd + BigInt(120));
      expect(await events(again)).toMatchObject([{ action: "kept" }]);
      const [{ id }] = (await review(again)).candidates;
      await finalizeResolution(again.id, primary.session, { reason, selection: id });
      expect(await events(again)).toMatchObject([{ action: "withdrew" }]);

      // Announced after the first look at the chain that followed the restore: from there on the records are complete.
      const { task: later } = await decided();
      await pool.query("DELETE FROM vector_restores");
      await restored(later.challengeEnd);
      await reach(later, later.challengeEnd + HOUR);
      announce(later, unknown(later), later.challengeEnd + BigInt(2) * HOUR);
      await reach(later, later.challengeEnd + BigInt(2) * HOUR + SECOND);
      expect(await events(later)).toMatchObject([{ action: "withdrew" }]);
    });

    it("the operator can cancel an announcement by hand, and only while it waits", async () => {
      const { task } = await decided();
      await restored(task.challengeEnd);
      announce(task, unknown(task));
      await reach(task, task.challengeEnd + BigInt(120));
      const sent: string[] = [];
      const send = async (_profile: unknown, transaction: { data: Hex }) => { sent.push(calls(transaction.data).functionName); return `0x${"0f".repeat(32)}`; };
      await expect(withdraw(keys.stranger, task.id, send)).rejects.toThrow(/does not name this attestor/);
      expect(await withdraw(keys.attestor, task.id, send)).toMatchObject([{ action: "withdrew" }, { action: "sent" }]);
      expect(sent).toEqual(["retireAttestor"]);
      expect(await notified(task, "announcement-disputed")).toContain(early.id);
      // The running process sends the same withdrawal again until the chain shows it.
      expect(await sends(task)).toEqual(["retireAttestor"]);
      await reach(task, task.challengeEnd + BigInt(60) + WAIT);
      await expect(withdraw(keys.attestor, task.id, send)).rejects.toThrow(/too late/);
      retireAttestor(chain, task.escrow, block());
      await expect(withdraw(keys.attestor, task.id, send)).rejects.toThrow(/already withdrew/);
    });

    it("a choice that a person made is not asked for again while its announcement stands", async () => {
      const { task, submission } = await decided({ selection: { method: "sponsor-choice", rules: "The clearest answer." } });
      await reach(task, task.challengeEnd + BigInt(120));
      expect(await asked(task)).toMatchObject([{ action: "choose-winner" }]);
      await restored(task.challengeEnd);
      announce(task, unknown(task, submission.payoutAddress));
      await reach(task, task.challengeEnd + BigInt(180));
      expect(await asked(task)).toEqual([]);
      await reach(task, task.challengeEnd + BigInt(60) + WAIT);
      expect([await asked(task), await asked(task, sponsor)]).toEqual([[], []]);
      expect(await asked(task, early)).toMatchObject([{ action: "send-transaction", label: "Send the payment" }]);
    });

    it("everybody is told for two weeks what is missing", async () => {
      expect((await inbox(early.session, true)).restored).toBeNull();
      await restored(BigInt(1));
      expect((await inbox(early.session, true)).restored).toMatchObject({ text: expect.stringMatching(/restored from a backup.*is missing\. If you submitted work/) });
      await pool.query("UPDATE vector_restores SET records_until = records_until - interval '15 days', restored_at = restored_at - interval '15 days'");
      expect((await inbox(early.session, true)).restored).toBeNull();
    });
  });

  describe("the sponsor", () => {
    it("announces a payment where no attestor does, and never a refund", async () => {
      const task = await listed({ attested: false, selection: { method: "sponsor-choice", rules: "The clearest answer." } });
      const submission = await enter(task, early);
      await reach(task, task.submissionEnd + BigInt(10));
      await nominateWinner(task.id, sponsor.session, { submissionId: submission.id, reason });
      const announce = (value: unknown = {}, token = sponsor.session) => attempt(() => announcementPlan(task.id, token, value));
      await expect(announce()).rejects.toMatchObject({ code: "not-final" });
      await reach(task, task.challengeEnd + SECOND);
      expect(await freeze(task)).toBe(true);
      expect(await standing(task)).toMatchObject({ proposer: { role: "sponsor" }, sponsorCanAnnounce: true });
      await expect(announce({}, early.session)).rejects.toMatchObject({ status: 404 });
      const plan = await announce();
      await expect(announce({ signature: await keys.stranger.signTypedData(plan.typedData!) })).rejects.toMatchObject({ status: 403 });
      const signed = await announce({ signature: await keys.sponsor.signTypedData(plan.typedData!) });
      expect(calls(signed.transaction!.data).functionName).toBe("propose");
      expect((await settlementStatus(task.id, early.credential, false)).standing).toMatchObject({ signed: true, sponsorCanAnnounce: false, transactions: { announce: expect.anything() } });
      expect((await settled(task)).progress).toMatchObject({ state: "signed", text: expect.stringContaining("Anyone involved can announce it on chain now.") });
      // Signing twice tells nobody twice.
      const told = await notified(task, "outcome-signed");
      expect(await announce({ signature: await keys.sponsor.signTypedData(plan.typedData!) })).toMatchObject({ signed: true });
      expect(await notified(task, "outcome-signed")).toEqual(told);
      const readyAt = task.challengeEnd + BigInt(2) * DAY;
      announceOutcome(chain, task.escrow, keys.sponsor.address, hashTypedData(plan.typedData!), readyAt, block(), { ...plan.typedData!.message });
      await reach(task, task.challengeEnd + HOUR);
      await expect(announce()).rejects.toMatchObject({ code: "already-announced" });
      expect((await settled(task)).progress).toMatchObject({ state: "announced", text: "The payment is announced on chain. When the wait is over, anyone can send it, unless a reviewer settles it first." });
      await reach(task, readyAt);
      expect((await settled(task)).progress).toMatchObject({ state: "ready", text: "The announced payment has waited long enough. Anyone can send it now." });

      const empty = await listed({ attested: false, selection: { method: "sponsor-choice", rules: "The clearest answer." } });
      await reach(empty, empty.challengeEnd + SECOND);
      expect(await freeze(empty)).toBe(true);
      await expect(attempt(() => announcementPlan(empty.id, sponsor.session, {}))).rejects.toMatchObject({ code: "payment-only" });
      const slow = await listed({ attested: false, selection: { method: "sponsor-choice", rules: "The clearest answer." } });
      const chosen = await enter(slow, early);
      await reach(slow, slow.submissionEnd + BigInt(10));
      await nominateWinner(slow.id, sponsor.session, { submissionId: chosen.id, reason });
      await reach(slow, slow.challengeEnd + SECOND);
      expect((await settled(slow)).progress).toMatchObject({ state: "undecided", text: expect.stringContaining("is still open") });
      expect(await freeze(slow)).toBe(true);
      await reach(slow, slow.challengeEnd + BigInt(5) * DAY);
      await expect(attempt(() => announcementPlan(slow.id, sponsor.session, {}))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/until the refund opens/) });
      const attested = await listed();
      await expect(attempt(() => announcementPlan(attested.id, sponsor.session, {}))).rejects.toMatchObject({ code: "attestor-announces" });
    });

    it("announces the payment itself after the attestor withdrew", async () => {
      const task = await listed({ selection: { method: "sponsor-choice", rules: "The clearest answer." } });
      const submission = await enter(task, early);
      await reach(task, task.submissionEnd + BigInt(10));
      await nominateWinner(task.id, sponsor.session, { submissionId: submission.id, reason });
      await reach(task, task.challengeEnd + SECOND);
      expect(await freeze(task)).toBe(true);
      await expect(attempt(() => announcementPlan(task.id, sponsor.session, {}))).rejects.toMatchObject({ code: "attestor-announces" });
      retireAttestor(chain, task.escrow, block());
      await reach(task, task.challengeEnd + HOUR);
      expect(await standing(task)).toMatchObject({ attestorWithdrawn: true, proposer: { role: "sponsor" }, sponsorCanAnnounce: true });
      const plan = await announcementPlan(task.id, sponsor.session, {});
      expect(await announcementPlan(task.id, sponsor.session, { signature: await keys.sponsor.signTypedData(plan.typedData!) })).toMatchObject({ signed: true, transaction: { to: stubContract } });
    });

    it("reads that nobody but the attestor is waited for where the agreement has no reviewers", async () => {
      const task = await listed({ reviewed: false });
      const submission = await enter(task, early);
      await reach(task, task.challengeEnd + SECOND);
      expect(await freeze(task)).toBe(true);
      const document = await frozen(task) as ResolutionDocument;
      const typed = outcomeTypedData(stubProfileV4 as never, document, (await settled(task)).resolutionHash!, "Proposal");
      announceOutcome(chain, task.escrow, keys.attestor.address, hashTypedData(typed), task.challengeEnd + BigInt(2) * DAY, block(), { ...typed.message });
      await reach(task, task.challengeEnd + HOUR);
      expect((await settled(task)).progress).toMatchObject({ state: "announced", text: "The payment is announced on chain. When the wait is over, the attestor sends it." });
      expect(document.winner).toBe(submission.id);
    });

    it("can have accepted work paid at once with the attestor, which makes the outcome final", async () => {
      const participation = { mode: "claim" as const, reservationMinutes: 60, maxReservationsPerAccount: 2, cooldownMinutes: 5, maxRevisions: 3 };
      const task = await listed({ criteria: [automatic, human], participation });
      const release = (value: unknown = {}, token = sponsor.session) => attempt(() => releasePlan(task.id, token, value));
      await reach(task, task.submissionEnd - DAY);
      await expect(release()).rejects.toMatchObject({ code: "nothing-accepted" });
      const submission = await enter(task, early);
      await expect(release()).rejects.toMatchObject({ code: "nothing-accepted" });
      await sponsorAssessment(task.id, sponsor.session, { submissionId: submission.id, criterion: "quality", outcome: "passed", reason });
      await expect(release({}, early.session)).rejects.toMatchObject({ status: 404 });
      const plan = await release();
      expect(plan).toMatchObject({ winner: submission.id, recipient: submission.payoutAddress });
      // Looking freezes nothing.
      expect((await settled(task)).resolutionHash).toBeNull();
      expect(await events(task)).toEqual([]);
      await expect(release({ signature: await keys.stranger.signTypedData(plan.typedData!) })).rejects.toMatchObject({ status: 403 });
      expect((await settled(task)).resolutionHash).toBeNull();
      await release({ signature: await keys.sponsor.signTypedData(plan.typedData!) });
      expect(await standing(task)).toMatchObject({ releaseRequested: true, releaseAgreed: false, transactions: {} });
      // Asked again, it is the same outcome, and nobody is told twice.
      const told = await notified(task, "release-requested");
      expect(await release()).toMatchObject({ resolutionHash: plan.resolutionHash, winner: submission.id });
      expect(await release({ signature: await keys.sponsor.signTypedData(plan.typedData!) })).toMatchObject({ signed: true });
      expect(await notified(task, "release-requested")).toEqual(told);
      expect(await events(task)).toEqual([{ taskId: task.id, action: "agreed" }]);
      const { transactions } = (await settlementStatus(task.id, early.credential, false)).standing!;
      expect(calls(transactions.release!.data).functionName).toBe("release");
      expect((await settled(task)).next).toMatchObject({ action: "release" });
      expect(await sends(task)).toEqual(["release"]);

      // Final means final, long before the deadline.
      await expect(attempt(() => sponsorAssessment(task.id, sponsor.session, { submissionId: submission.id, criterion: "quality", outcome: "failed", reason }))).rejects.toMatchObject({ status: 409 });
      await expect(attempt(() => requestChanges(task.id, sponsor.session, { submissionId: submission.id, message: "Please change the summary as well." }))).rejects.toMatchObject({ status: 409 });
      await expect(attempt(() => reserveSlot(task.id, late.session, task.manifestHash))).rejects.toMatchObject({ status: 409 });
      expect((await listTasks(sponsor.session)).tasks.find(item => item.id === task.id)!.lifecycle).toMatchObject({ phase: "resolved" });
      // Without the payment being sent, the ordinary way still works after the challenge window.
      await reach(task, task.challengeEnd + SECOND);
      expect(await events(task)).toEqual([{ taskId: task.id, action: "signed" }]);
    });

    it("cannot do that over somebody else's head, or in a competition", async () => {
      const participation = { mode: "claim" as const, reservationMinutes: 60, maxReservationsPerAccount: 2, cooldownMinutes: 5 };
      const task = await listed({ participation });
      await enter(task, early, bad);
      await enter(task, late);
      await reach(task, task.submissionEnd - DAY);
      await expect(attempt(() => releasePlan(task.id, sponsor.session, {}))).rejects.toMatchObject({ code: "others-involved" });
      const competition = await listed();
      await enter(competition, early);
      await reach(competition, competition.submissionEnd - DAY);
      await expect(attempt(() => releasePlan(competition.id, sponsor.session, {}))).rejects.toMatchObject({ code: "not-in-agreement" });
      const nobody = await listed({ participation });
      await reach(nobody, nobody.challengeEnd + SECOND);
      expect(await freeze(nobody)).toBe(true);
      await expect(attempt(() => releasePlan(nobody.id, sponsor.session, {}))).rejects.toMatchObject({ code: "payment-only" });
      retireAttestor(chain, nobody.escrow, block());
      await reach(nobody, nobody.challengeEnd + HOUR);
      await expect(attempt(() => releasePlan(nobody.id, sponsor.session, {}))).rejects.toMatchObject({ code: "attestor-withdrawn" });
    });
  });

  it("opens the refund five days after the challenge window, or 30 days after an announced outcome became executable", async () => {
    const task = await listed();
    await enter(task, early);
    const end = task.challengeEnd + BigInt(5) * DAY;
    await reach(task, end - BigInt(5));
    await expect(attempt(() => fallbackPlan(task.id, sponsor.session, true))).rejects.toMatchObject({ status: 409 });
    await reach(task, end);
    expect(calls((await fallbackPlan(task.id, sponsor.session, true)).transaction.data as Hex).functionName).toBe("refundAfterTimeout");
    const announced = await listed();
    await enter(announced, early);
    const readyAt = announced.challengeEnd + BigInt(2) * DAY;
    announceOutcome(chain, announced.escrow, keys.attestor.address, `0x${"77".repeat(32)}`, readyAt, block());
    await reach(announced, end + DAY);
    await expect(attempt(() => fallbackPlan(announced.id, sponsor.session, true))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/was announced/) });
    await reach(announced, readyAt + BigInt(30) * DAY);
    expect(await fallbackPlan(announced.id, sponsor.session, true)).toMatchObject({ transaction: { to: stubContract } });
  });
});
