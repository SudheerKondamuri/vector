/**
 * Review, challenge and resolution against real PostgreSQL transactions and triggers. Only the RPC boundary is
 * replaced: `inspectTasks` returns a confirmed observation at a controllable chain time, and the real
 * observation ordering (`settleObservations`) still runs.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { keccak256, toHex } from "viem";

const chain = { now: BigInt(0), status: 1, block: 100 };
vi.mock("../../lib/competitive/observation", async original => {
  const actual = await original<typeof import("../../lib/competitive/observation")>();
  return {
    ...actual,
    inspectTasks: async (tasks: { id: string }[]) => new Map(tasks.map(task => [task.id, {
      status: chain.status, recorded: chain.status > 0, block: BigInt(chain.block), hash: keccak256(toHex(`block:${chain.block}`)),
      timestamp: chain.now, headTimestamp: chain.now + BigInt(2),
    }])),
  };
});

const { counterDispute, finalizeResolution, independentAssessment, nominateWinner, openDispute, reviewView, ruleOnDispute } = await import("../../lib/competitive/review");
const { inspectSubmission, sponsorAssessment } = await import("../../lib/competitive/submissions");
const { replayCompetitiveEvidence } = await import("../../lib/competitive/evaluation");
const { runCompetitiveJob } = await import("../../lib/competitive/jobs");
const { evaluatePure } = await import("../../lib/verification/engine");
const { poolFor } = await import("../../lib/pilot-server/store");
const { appoint, disposableSchema, person, seedPeople, seedSubmission, seedTask, testDatabaseUrl } = await import("../support/pg-fixture");

const engine = { pure: async (input: Parameters<typeof evaluatePure>[0]) => evaluatePure(input), sandbox: async () => ({ kind: "infrastructure" as const, code: "sandbox-unavailable", message: "none" }), profile: () => null };
const deliverables = [{ name: "report.md", format: "markdown" }, { name: "data.json", format: "json" }];
const criteria = [{ id: "clarity", method: "sponsor-review@1", deliverable: "report.md" },
  { id: "shape", method: "json-schema@1", deliverable: "data.json", config: { schema: { type: "array", minItems: 1 } } }];
const entry = (data = "[1]") => [{ name: "report.md", format: "markdown", content: "# Findings\nThe agreed analysis." }, { name: "data.json", format: "json", content: data }];
const END = BigInt(Date.parse("2030-01-01T00:00:00.000Z") / 1000);
const HOUR = BigInt(3600);
const DAY = BigInt(86400);

describe.skipIf(!testDatabaseUrl)("review, challenges and resolution on PostgreSQL", () => {
  let pool: pg.Pool;
  let database: string;
  const sponsor = person("rv-sponsor");
  const primary = person("rv-primary", true);
  const backup = person("rv-backup", true);
  const stranger = person("rv-stranger", true);
  const [a, b, c] = ["rv-entrant-a", "rv-entrant-b", "rv-entrant-c"].map(id => person(id));

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "review"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    await seedPeople([sponsor, primary, backup, stranger, a, b, c]);
  }, 30_000);

  afterAll(async () => {
    if (database) await poolFor(database).end();
    vi.unstubAllEnvs();
  });

  async function competition(selection: Record<string, unknown> = { method: "first-valid" }, list = criteria) {
    chain.now = END - HOUR;
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, deliverables, criteria: list, selection });
    await appoint(pool, task.id, primary.id);
    await appoint(pool, task.id, backup.id);
    return task;
  }
  const submit = async (taskId: string, who: { id: string }, data?: string) => (await seedSubmission(pool, taskId, who.id, entry(data))).id;
  const verify = async () => { while (await runCompetitiveJob(database, { workerId: "review-test", engine })) { /* drain */ } };
  const assess = (taskId: string, submissionId: string, outcome: string) =>
    sponsorAssessment(taskId, sponsor.session, { submissionId, criterion: "clarity", outcome, reason: `Sponsor judged this report ${outcome}.` });
  const reason = "A specific, reasoned explanation for the record.";
  const view = (taskId: string, who: { session: string }) => reviewView(taskId, who.session, true, true);

  it("restores eligibility on an upheld rejection challenge, recalculates first-valid selection and marks the sponsor decision superseded", async () => {
    const { id: taskId } = await competition();
    const first = await submit(taskId, a);
    const second = await submit(taskId, b);
    const third = await submit(taskId, c, "[]");
    await verify();
    await assess(taskId, first, "failed");
    await assess(taskId, second, "passed");
    await assess(taskId, third, "passed");
    chain.now = END + HOUR;
    const opening = await view(taskId, a);
    expect(opening).toMatchObject({ stage: "challenge", role: "participant", provisional: { winner: second }, provisionalRecorded: false, actions: { challenge: true, rule: false } });
    expect((await pool.query("SELECT FROM vector_competitive_provisional WHERE task_id = $1", [taskId])).rowCount).toBe(0);
    // Spec 2.9: participants may challenge any rejection or selection. Automated results and computed selections are heard
    // but cannot be upheld (no approved override authority, P2-7).
    const { id: automated } = await openDispute(taskId, c.credential, { submissionId: third, criterion: "shape", reason });
    const { id: computed, kind } = await openDispute(taskId, a.credential, { submissionId: first, reason });
    expect(kind).toBe("selection");
    expect((await view(taskId, sponsor)).disputes.map((item: { id: string; upholdable: boolean }) => [item.id, item.upholdable]))
      .toEqual(expect.arrayContaining([[automated, false], [computed, false]]));
    await expect(openDispute(taskId, b.credential, { submissionId: first, criterion: "clarity", reason })).rejects.toMatchObject({ status: 404 });
    const { id: rejection } = await openDispute(taskId, a.credential, { submissionId: first, criterion: "clarity", reason });
    expect((await pool.query("SELECT FROM vector_competitive_provisional WHERE task_id = $1", [taskId])).rowCount).toBe(1);
    await counterDispute(taskId, sponsor.session, { disputeId: rejection, reason: "The first report omitted the agreed analysis." });
    await expect(ruleOnDispute(taskId, primary.session, { disputeId: rejection, outcome: "upheld", reason })).rejects.toMatchObject({ status: 403 });
    chain.now = END + HOUR * BigInt(2);
    await expect(ruleOnDispute(taskId, stranger.session, { disputeId: rejection, outcome: "upheld", reason })).rejects.toMatchObject({ status: 403 });
    await expect(ruleOnDispute(taskId, backup.session, { disputeId: rejection, outcome: "upheld", reason })).rejects.toMatchObject({ status: 403 });
    await expect(ruleOnDispute(taskId, sponsor.session, { disputeId: rejection, outcome: "upheld", reason })).rejects.toMatchObject({ status: 403 });
    await expect(counterDispute(taskId, sponsor.session, { disputeId: rejection, reason: "Too late to answer this challenge." })).rejects.toMatchObject({ status: 409 });
    expect(await ruleOnDispute(taskId, primary.session, { disputeId: rejection, outcome: "upheld", reason })).toMatchObject({ effect: "eligibility-restored" });
    for (const disputeId of [automated, computed]) {
      await expect(ruleOnDispute(taskId, primary.session, { disputeId, outcome: "upheld", reason })).rejects.toMatchObject({ status: 409, code: "override-not-authorized" });
      expect(await ruleOnDispute(taskId, primary.session, { disputeId, outcome: "dismissed", reason })).toMatchObject({ effect: "none" });
    }
    const reviewed = await view(taskId, primary);
    expect(reviewed).toMatchObject({ role: "reviewer", activeReviewer: true, actions: { finalize: true, rule: false }, current: { winner: first, status: "winner" }, provisional: { winner: second } });
    expect(reviewed.candidates.find(item => item.id === first)!.outcomes[0]).toMatchObject({ status: "passed", source: "reviewer", supersedes: { source: "sponsor", outcome: "failed" } });
    expect(reviewed.candidates.find(item => item.id === third)!.eligibility).toBe("ineligible");
    const { resolution } = await finalizeResolution(taskId, primary.session, { reason: "The upheld challenge makes the first entry the earliest valid one." });
    expect(resolution).toMatchObject({ decision: "pay", winner: first, reviewerId: primary.id });
    await expect(finalizeResolution(taskId, primary.session, { reason })).rejects.toMatchObject({ status: 409 });
    const kinds = (await view(taskId, sponsor)).audit!.decisions.map((item: { kind: string }) => item.kind);
    const order = ["sponsor-assessment", "challenge", "counterargument", "ruling", "resolution"].map(kind => kinds.indexOf(kind));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    const participantAudit = (await view(taskId, b)).audit!.decisions as { kind: string; actorId: string | null }[];
    expect(participantAudit.some(item => item.kind === "challenge")).toBe(false);
    const inbox = async (who: string, kind: string) => (await pool.query("SELECT 1 FROM vector_competitive_notifications WHERE recipient_id = $1 AND task_id = $2 AND kind = $3", [who, taskId, kind])).rowCount;
    expect(await inbox(sponsor.id, "dispute-opened")).toBe(3); // the rejection, automated-result and selection challenges
    expect(await inbox(primary.id, "dispute-countered")).toBe(1);
    expect(await inbox(a.id, "dispute-ruled")).toBe(2); // a's upheld rejection and dismissed selection challenge
    expect(await inbox(c.id, "dispute-ruled")).toBe(1);
    expect(await inbox(c.id, "resolution-finalized")).toBe(1);
  });

  it("removes a provisional winner's eligibility on an upheld eligibility challenge and selects the next valid entry", async () => {
    const { id: taskId } = await competition();
    const first = await submit(taskId, a);
    const second = await submit(taskId, b);
    await verify();
    await assess(taskId, first, "passed");
    await assess(taskId, second, "passed");
    chain.now = END + HOUR;
    await expect(openDispute(taskId, a.credential, { submissionId: first, target: { submissionId: first, criterion: "clarity" }, reason })).rejects.toMatchObject({ status: 400 });
    await expect(openDispute(taskId, b.credential, { submissionId: second, target: { submissionId: first, criterion: "shape" }, reason })).rejects.toMatchObject({ status: 400 });
    // The same participant may also contest the selection itself: both kinds are distinct challenges (migration 013).
    const selection = await openDispute(taskId, b.credential, { submissionId: second, reason });
    expect(selection.kind).toBe("selection");
    const { id, kind } = await openDispute(taskId, b.credential, { submissionId: second, target: { submissionId: first, criterion: "clarity" }, reason });
    expect(kind).toBe("eligibility");
    await expect(openDispute(taskId, b.credential, { submissionId: second, target: { submissionId: first, criterion: "clarity" }, reason })).rejects.toMatchObject({ status: 409 });
    await expect(openDispute(taskId, b.credential, { submissionId: second, reason })).rejects.toMatchObject({ status: 409 });
    chain.now = END + HOUR * BigInt(2);
    expect(await ruleOnDispute(taskId, primary.session, { disputeId: selection.id, outcome: "dismissed", reason })).toMatchObject({ effect: "none" });
    expect(await ruleOnDispute(taskId, primary.session, { disputeId: id, outcome: "upheld", reason })).toMatchObject({ effect: "eligibility-removed" });
    const reviewed = await view(taskId, primary);
    expect(reviewed.current).toMatchObject({ winner: second });
    expect(reviewed.candidates.find(item => item.id === first)!.outcomes[0]).toMatchObject({ status: "failed", source: "reviewer", supersedes: { outcome: "passed" } });
    expect((await finalizeResolution(taskId, primary.session, { reason: "The winner's clarity pass was overturned on challenge." })).resolution.winner).toBe(second);
  });

  it("supersedes a sponsor nomination only through an upheld selection challenge, and makes the reviewer choose among eligible entries", async () => {
    const { id: taskId } = await competition({ method: "sponsor-choice", rules: "Choose the most complete findings." });
    const first = await submit(taskId, a);
    const second = await submit(taskId, b);
    await verify();
    await assess(taskId, first, "passed");
    await assess(taskId, second, "passed");
    await expect(nominateWinner(taskId, sponsor.session, { submissionId: second, reason })).rejects.toMatchObject({ status: 409 });
    chain.now = END + BigInt(10);
    expect((await view(taskId, sponsor)).actions).toMatchObject({ nominate: true, assess: false });
    await nominateWinner(taskId, sponsor.session, { submissionId: second, reason: "The second report is more complete." });
    // The sponsor's private nomination reason is visible to the sponsor and reviewers, never in a participant's history.
    const kinds = async (who: { session: string }) => ((await view(taskId, who)).audit!.decisions as { kind: string }[]).map(item => item.kind);
    expect(await kinds(sponsor)).toContain("nomination");
    expect(await kinds(a)).not.toContain("nomination");
    chain.now = END + HOUR;
    await expect(openDispute(taskId, b.credential, { submissionId: second, reason })).rejects.toMatchObject({ status: 409 });
    const { id, kind } = await openDispute(taskId, a.credential, { submissionId: first, reason: "The nomination ignored the declared completeness rule." });
    expect(kind).toBe("selection");
    chain.now = END + HOUR * BigInt(2);
    await expect(finalizeResolution(taskId, primary.session, { reason, selection: first })).rejects.toMatchObject({ status: 409 });
    await ruleOnDispute(taskId, primary.session, { disputeId: id, outcome: "upheld", reason });
    const reviewed = await view(taskId, primary);
    expect(reviewed.nomination).toMatchObject({ id: second, superseded: true, supersededBy: `selection challenge ${id}` });
    expect(reviewed.current).toMatchObject({ status: "pending", winner: null });
    await expect(finalizeResolution(taskId, primary.session, { reason })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Select an eligible submission") });
    expect((await finalizeResolution(taskId, primary.session, { reason: "The first report better satisfies the declared rule.", selection: first })).resolution.winner).toBe(first);
  });

  it("escalates sponsor nonresponse to the reviewers, hands over to the backup on time, and decides first-valid without waiting for later entries", async () => {
    const { id: taskId } = await competition();
    const first = await submit(taskId, a);
    const second = await submit(taskId, b);
    await verify();
    chain.now = END + HOUR;
    const challengeView = await view(taskId, primary);
    expect(challengeView.candidates[0].outcomes[0]).toMatchObject({ status: "pending-human-review", escalated: true });
    expect(challengeView.current!.status).toBe("pending");
    chain.now = END + HOUR * BigInt(2) + DAY;
    await expect(independentAssessment(taskId, primary.session, { submissionId: first, criterion: "clarity", outcome: "passed", reason })).rejects.toMatchObject({ status: 403 });
    await expect(finalizeResolution(taskId, backup.session, { reason })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("cannot justify a refund") });
    await independentAssessment(taskId, backup.session, { submissionId: first, criterion: "clarity", outcome: "passed", reason });
    await expect(independentAssessment(taskId, backup.session, { submissionId: first, criterion: "clarity", outcome: "failed", reason })).rejects.toMatchObject({ status: 409 });
    const decided = await view(taskId, backup);
    expect(decided.candidates.find(item => item.id === second)!.eligibility).toBe("pending");
    expect(decided.current).toMatchObject({ status: "winner", winner: first });
    expect((await finalizeResolution(taskId, backup.session, { reason: "The earliest entry is valid; later entries cannot change first-valid selection." })).resolution).toMatchObject({ winner: first, reviewerId: backup.id });
    chain.now = END + HOUR * BigInt(2) + DAY * BigInt(2);
    expect((await view(taskId, backup)).stage).toBe("unresolved");
  });

  it("justifies a refund only after every entry is resolved and none is eligible", async () => {
    const { id: taskId } = await competition();
    const only = await submit(taskId, a);
    await verify();
    await assess(taskId, only, "failed");
    chain.now = END + HOUR * BigInt(2);
    const { resolution } = await finalizeResolution(taskId, primary.session, { reason: "The only report failed the frozen clarity criterion." });
    expect(resolution).toMatchObject({ decision: "refund", winner: null, status: "no-eligible" });
  });

  it("uses half-open committed stage boundaries on the chain clock", async () => {
    const { id: taskId } = await competition();
    const own = await submit(taskId, a);
    await verify();
    const stageAt = async (time: bigint) => { chain.now = time; return (await view(taskId, a)).stage; };
    expect(await stageAt(END - BigInt(1))).toBe("submission");
    expect(await stageAt(END)).toBe("sponsor-review");
    expect(await stageAt(END + HOUR - BigInt(1))).toBe("sponsor-review");
    expect(await stageAt(END + HOUR)).toBe("challenge");
    chain.now = END + HOUR * BigInt(2) - BigInt(1);
    await expect(openDispute(taskId, a.credential, { submissionId: own, criterion: "clarity", reason })).resolves.toMatchObject({ kind: "rejection" });
    expect(await stageAt(END + HOUR * BigInt(2))).toBe("primary");
    expect(await stageAt(END + HOUR * BigInt(2) + DAY)).toBe("backup");
    expect(await stageAt(END + HOUR * BigInt(2) + DAY * BigInt(2))).toBe("unresolved");
  });

  it("serves evidence receipts exactly as hashed, so an operator can replay the exported evidence", async () => {
    const { id: taskId } = await competition();
    const submission = await submit(taskId, a);
    await verify();
    const exported = JSON.parse(JSON.stringify(await inspectSubmission(submission, a.credential, false, true)));
    expect(exported.verification.currentEvidence).toMatch(/^[a-f0-9]{64}$/);
    for (const receipt of exported.receipts) expect(Object.keys(receipt)).not.toContain("current");
    const replay = await replayCompetitiveEvidence(exported, exported.verification.currentEvidence);
    expect(replay).toMatchObject({ evidenceHash: exported.verification.currentEvidence, notReplayed: [] });
    expect(replay.reproduced.length).toBeGreaterThan(0);
    exported.receipts[0].results = [];
    await expect(replayCompetitiveEvidence(exported, exported.verification.currentEvidence)).rejects.toThrow(/trusted digest/);
  });

  it("prevents conflicted accounts from entering or reviewing", async () => {
    const { id: taskId } = await competition();
    await expect(seedSubmission(pool, taskId, primary.id, entry())).rejects.toThrow(/closed or at capacity/);
    await expect(seedSubmission(pool, taskId, sponsor.id, entry())).rejects.toThrow(/closed or at capacity/);
    await expect(view(taskId, stranger)).rejects.toMatchObject({ status: 404 });
  });
});
