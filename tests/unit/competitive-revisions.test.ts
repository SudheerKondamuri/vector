/** Submitting again: which submission counts, from when, and who can see and decide about it (lib/competitive/revisions.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { chainTimes } from "../../lib/competitive/funding";
import { runCompetitiveJob } from "../../lib/competitive/jobs";
import { discoverTask, participationHistory, reserveSlot } from "../../lib/competitive/marketplace";
import { listNotifications } from "../../lib/competitive/notifications";
import { agreementPolicies, participationLimits, type Policies } from "../../lib/competitive/policies";
import { correctVerification, finalizeResolution, independentAssessment, nominateWinner, openDispute, reviewView } from "../../lib/competitive/review";
import { inspectSubmission, requestChanges, sponsorAssessment, submitArtifacts, taskSubmissions } from "../../lib/competitive/submissions";
import type { AgreementDraft } from "../../lib/competitive/types";
import { draftInput } from "../../lib/competitive/validation";
import { retryVerification } from "../../lib/competitive/verification";
import { poolFor } from "../../lib/platform/database";
import { evaluatePure } from "../../lib/verification/engine";
import { appoint, disposableSchema, fixtureWallet, person, seedPeople, seedTask, testDatabaseUrl, type SeedOptions } from "../support/pg-fixture";
import { mirrorEscrow, StubChain, stubProfileV4 } from "../support/stub-chain";

const engine = { pure: async (input: Parameters<typeof evaluatePure>[0]) => evaluatePure(input), sandbox: async () => ({ kind: "infrastructure" as const, code: "sandbox-unavailable", message: "none" }), profile: () => null };
const deliverables = [{ name: "answer.json", format: "json" }];
const automatic = { id: "answer", method: "json-schema@1", deliverable: "answer.json", config: { schema: { type: "object", required: ["total"], properties: { total: { const: 42 } } } } };
const human = { id: "quality", method: "sponsor-review@1", deliverable: "answer.json" };
const reason = "Explained in enough detail.";

describe("revision terms", () => {
  const draft = (participation?: AgreementDraft["participation"], method: "first-valid" | "sponsor-choice" = "first-valid") => ({ title: "T", submissionDeadline: "2030-01-01T00:00:00.000Z", reviewHours: 1, challengeHours: 1,
    criteria: [], selection: { method }, participation }) as unknown as AgreementDraft;

  it("commits how often a participant may submit, and leaves earlier agreements at once", () => {
    const { participation } = agreementPolicies(draft({ maxRevisions: 3 }));
    expect(participation).toMatchObject({ id: "per-task-participation-terms@3", maxRevisions: 3, summary: expect.stringMatching(/up to 3 times.*Only the latest one counts, from the time it was submitted.*cannot be replaced/) });
    expect(agreementPolicies(draft({ maxRevisions: 3 }, "sponsor-choice")).participation.summary).not.toContain("cannot be replaced");
    expect(agreementPolicies(draft()).participation).toMatchObject({ maxRevisions: 1, summary: expect.stringContaining("submits once") });
    expect(participationLimits(agreementPolicies(draft({ maxRevisions: 3 }))).maxRevisions).toBe(3);
    // An agreement of set @3 says nothing about revisions. Its reservation length still holds.
    const earlier = { ...agreementPolicies(draft({ maxRevisions: 3, reservationMinutes: 60 })), set: "vector-mvp-provisional@3" };
    expect(participationLimits({ ...earlier, participation: { ...earlier.participation, id: "per-task-reservation-terms@2" } } as Policies)).toMatchObject({ maxRevisions: 1, reservationSeconds: 3600 });
    expect(participationLimits(null).maxRevisions).toBe(1);
  });

  it("accepts one to ten", () => {
    expect(draftInput({ participation: { maxRevisions: 10 } }).participation).toEqual({ maxRevisions: 10 });
    for (const maxRevisions of [0, 11, 1.5, "3"]) expect(() => draftInput({ participation: { maxRevisions } })).toThrow(/submissions per participant/);
  });
});

describe.skipIf(!testDatabaseUrl)("revisions on PostgreSQL", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const [sponsor, a, b, c] = ["rv-sponsor", "rv-operator-a", "rv-operator-b", "rv-operator-c"].map(id => person(id));
  const primary = person("rv-primary", true);
  const backup = person("rv-backup", true);

  async function listed(options: Partial<SeedOptions> = {}) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: stubProfileV4, deliverables, criteria: [automatic], participation: { maxRevisions: 3 }, ...options });
    await mirrorEscrow(chain, pool, task, 1, options.selection?.method === "sponsor-choice" ? 2 : 1);
    for (const who of [primary, backup]) await appoint(pool, task.id, who.id);
    for (const who of [a, b, c]) await reserveSlot(task.id, who.session, task.manifestHash);
    return { ...task, ...chainTimes(task.draft as unknown as AgreementDraft) };
  }
  type Listed = Awaited<ReturnType<typeof listed>>;
  const send = (task: Listed, who: typeof a, answer: object, replaces?: string) => submitArtifacts(task.id, who.session, { manifestHash: task.manifestHash,
    artifacts: [{ name: "answer.json", base64: Buffer.from(JSON.stringify(answer)).toString("base64") }], ...(replaces ? { replaces } : {}) });
  const check = async () => { while (await runCompetitiveJob(database, { workerId: "revisions-test", engine })) { /* every queued job */ } };
  const submit = async (...input: Parameters<typeof send>) => { const { submission } = await send(...input); await check(); return submission; };
  const code = (value: string) => ({ status: 409, code: value });

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "revise"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    await seedPeople([sponsor, primary, backup, a, b, c]);
    for (const who of [a, b, c, primary, backup]) await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING", [who.id, fixtureWallet(who.id)]);
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(() => { chain.reset(); chain.useGeneration4(); });

  it("replaces failed work with a new submission that has its own time and evidence, and keeps the old one", async () => {
    const task = await listed();
    const first = await submit(task, a, { total: 41 });
    const rival = await submit(task, b, { total: 42 });
    expect(await discoverTask(task.id, a.session)).toMatchObject({ entry: { revision: 1, maxRevisions: 3, canRevise: true, submissionId: first.id }, actions: { submit: { allowed: false }, revise: { allowed: true, replaces: first.id } } });
    await expect(send(task, a, { total: 42 })).rejects.toMatchObject({ ...code("replaces-required"), message: expect.stringContaining(first.id) });
    const second = await submit(task, a, { total: 42 }, first.id);
    expect(second).toMatchObject({ revision: 2, payoutAddress: first.payoutAddress });
    // A repeated request is the same submission, not a third one.
    expect(await send(task, a, { total: 42 }, first.id)).toMatchObject({ created: false, submission: { id: second.id } });

    const [old, now] = [await inspectSubmission(first.id, a.session, true), await inspectSubmission(second.id, a.session, true)];
    expect([old.supersededBy, now.supersededBy, now.revisions.map(item => item.revision)]).toEqual([second.id, null, [1, 2]]);
    expect([old, now].map(item => item.receipts[0].results[0].status)).toEqual(["failed", "passed"]);
    expect((await taskSubmissions(task.id, sponsor.session)).submissions.map(item => [item.id, item.revision])).toEqual([[rival.id, 1], [second.id, 2]]);
    expect((await participationHistory(a.session)).reservations.find(item => item.taskId === task.id)).toMatchObject({ submissionId: second.id, revision: 2 });

    // The first attempt was earlier than the rival's, but only the second one is valid, and it came later.
    const review = async () => reviewView(task.id, sponsor.session, true);
    expect((await review()).candidates.map(item => [item.id, item.revision, item.eligibility])).toEqual([[rival.id, undefined, "eligible"], [second.id, 2, "eligible"]]);
    expect((await review()).revisions[second.id].map(item => item.id)).toEqual([first.id, second.id]);
    chain.at(task.challengeEnd);
    await finalizeResolution(task.id, primary.session, {});
    expect((await review()).resolution).toMatchObject({ winner: rival.id });
  });

  it("accepts one at a time, none after the last, none that changes nothing, and none in place of a valid first-valid entry", async () => {
    const task = await listed();
    const { submission: first } = await send(task, a, { total: 1 });
    await expect(send(task, a, { total: 2 }, first.id)).rejects.toMatchObject(code("revision-still-checking"));
    await check();
    const { submission: second } = await send(task, a, { total: 2 }, first.id);
    await check();
    await expect(send(task, a, { total: 3 }, first.id)).rejects.toMatchObject(code("submission-superseded"));
    await expect(send(task, a, { total: 1 }, second.id)).rejects.toMatchObject({ ...code("revision-unchanged"), message: expect.stringContaining("submission 1") });
    await expect(send(task, a, { total: 3 }, "not-an-id")).rejects.toMatchObject({ status: 400 });
    const third = await submit(task, a, { total: 3 }, second.id);
    await expect(send(task, a, { total: 42 }, third.id)).rejects.toMatchObject(code("revision-last-revision"));
    await expect(pool.query(`INSERT INTO vector_competitive_submissions (id, task_id, reservation_id, operator_id, bundle_hash, revision)
      SELECT gen_random_uuid(), task_id, reservation_id, operator_id, repeat('a', 64), 4 FROM vector_competitive_submissions WHERE id = $1`, [third.id])).rejects.toThrow(/does not allow this revision/);

    const valid = await submit(task, b, { total: 42 });
    await expect(send(task, b, { total: 42, more: true }, valid.id)).rejects.toMatchObject(code("revision-already-valid"));
    await expect(send(task, c, { total: 42 }, valid.id)).rejects.toMatchObject({ status: 409, message: "You have no submission to replace." });

    // Two requests at once make one new submission.
    const start = await submit(task, c, { total: 1 });
    const both = await Promise.allSettled([send(task, c, { total: 5 }, start.id), send(task, c, { total: 6 }, start.id)]);
    expect(both.map(item => item.status).sort()).toEqual(["fulfilled", "rejected"]);

    // Nothing is replaced once the deadline has passed.
    await check();
    const { entry } = await discoverTask(task.id, c.session);
    chain.at(task.submissionEnd);
    await expect(send(task, c, { total: 42 }, entry!.submissionId)).rejects.toMatchObject({ status: 409 });
  });

  it("stays at one submission where the agreement does not say otherwise", async () => {
    const task = await listed({ participation: undefined });
    const first = await submit(task, a, { total: 1 });
    await expect(send(task, a, { total: 42 }, first.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/different immutable/) });
    expect((await discoverTask(task.id, a.session)).actions).not.toHaveProperty("revise");
    await expect(requestChanges(task.id, sponsor.session, { submissionId: first.id, message: reason })).rejects.toMatchObject(code("revision-last-revision"));
    expect((await reviewView(task.id, sponsor.session, true)).actions.requestChanges).toBe(false);
  });

  it("lets the sponsor ask one participant for changes, and nobody else reads it", async () => {
    const task = await listed({ criteria: [automatic, human], selection: { method: "sponsor-choice", rules: "The best answer." } });
    const first = await submit(task, a, { total: 42 });
    const other = await submit(task, b, { total: 42 });
    const ask = (value: object, who = sponsor) => requestChanges(task.id, who.session, { submissionId: first.id, message: "Please explain the total.", ...value });
    expect((await reviewView(task.id, sponsor.session, true)).actions.requestChanges).toBe(true);
    for (const who of [a, b, primary]) await expect(ask({}, who)).rejects.toMatchObject({ status: 404 });
    for (const value of [{ message: "short" }, { criteria: ["unknown"] }, { criteria: "quality" }, { submissionId: "x" }, { extra: 1 }]) await expect((async () => ask(value))()).rejects.toMatchObject({ status: 400 });
    expect(await ask({ criteria: ["quality"] })).toEqual({ recorded: true });
    await expect(ask({})).rejects.toMatchObject({ status: 409, message: expect.stringContaining("already asked") });

    expect((await listNotifications(a.session)).notifications.filter(item => item.kind === "changes-requested")).toHaveLength(1);
    expect((await listNotifications(b.session)).notifications.filter(item => item.kind === "changes-requested")).toHaveLength(0);
    expect((await inspectSubmission(first.id, a.session, true)).changeRequest).toMatchObject({ message: "Please explain the total.", criteria: ["quality"] });
    expect(JSON.stringify(await reviewView(task.id, b.session, true, true))).not.toMatch(/explain the total/);
    expect((await participationHistory(a.session)).reservations.find(item => item.taskId === task.id)).toMatchObject({ changesRequested: true });

    // A verdict on the old submission does not carry over, and can no longer be added.
    await sponsorAssessment(task.id, sponsor.session, { submissionId: first.id, criterion: "quality", outcome: "failed", reason });
    const second = await submit(task, a, { total: 42, why: "Added." }, first.id);
    expect((await participationHistory(a.session)).reservations.find(item => item.taskId === task.id)).toMatchObject({ changesRequested: false });
    const assess = (submissionId: string, outcome = "passed") => sponsorAssessment(task.id, sponsor.session, { submissionId, criterion: "quality", outcome, reason });
    await expect(assess(first.id)).rejects.toMatchObject(code("submission-superseded"));
    await expect(ask({})).rejects.toMatchObject(code("submission-superseded"));
    await expect(retryVerification(first.id, a.session, true, { reason })).rejects.toMatchObject(code("submission-superseded"));
    expect((await reviewView(task.id, sponsor.session, true)).candidates.map(item => item.eligibility)).toEqual(["pending", "pending"]);

    // From the deadline on, only the latest submission can be selected, disputed or judged.
    chain.at(task.submissionEnd);
    await assess(second.id); await assess(other.id, "failed");
    await expect(requestChanges(task.id, sponsor.session, { submissionId: other.id, message: reason })).rejects.toMatchObject({ status: 409 });
    await expect(nominateWinner(task.id, sponsor.session, { submissionId: first.id, reason })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("eligible submission") });
    expect(await nominateWinner(task.id, sponsor.session, { submissionId: second.id, reason })).toEqual({ nominated: second.id });
    chain.at(task.submissionEnd + task.reviewSeconds);
    await expect(openDispute(task.id, a.session, { submissionId: first.id, criterion: "quality", reason })).rejects.toMatchObject(code("submission-superseded"));
    chain.at(task.challengeEnd);
    await finalizeResolution(task.id, primary.session, { reason });
    const { resolution, audit } = await reviewView(task.id, primary.session, true, true) as { resolution: { winner: string }; audit: { evidence: { submission: { id: string } }[] } };
    expect(resolution.winner).toBe(second.id);
    expect(audit.evidence.map(item => item.submission.id).sort()).toEqual([first.id, other.id, second.id].sort());
  });

  it("lets a reviewer decide only about the latest submission", async () => {
    const task = await listed({ criteria: [automatic, human], selection: { method: "sponsor-choice", rules: "The best answer." } });
    const elsewhere = await listed();
    const first = await submit(task, a, { total: 1 });
    const second = await submit(task, a, { total: 42 }, first.id);
    chain.at(task.challengeEnd);
    const judge = (submissionId: string) => independentAssessment(task.id, primary.session, { submissionId, criterion: "quality", outcome: "passed", reason });
    await expect(judge(first.id)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("not pending") });
    await expect(correctVerification(task.id, primary.session, { submissionId: first.id, basis: "environment-defect", disposition: "re-execute", reason })).rejects.toMatchObject(code("submission-superseded"));
    // Another task's reviewer learns nothing about it.
    await expect(correctVerification(elsewhere.id, primary.session, { submissionId: first.id, basis: "environment-defect", disposition: "re-execute", reason })).rejects.toMatchObject({ status: 404 });
    await judge(second.id);
    expect((await reviewView(task.id, primary.session, true)).candidates.map(item => [item.id, item.eligibility])).toEqual([[second.id, "eligible"]]);
  });
});
