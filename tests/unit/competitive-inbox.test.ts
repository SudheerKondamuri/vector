/**
 * The inbox: one list of everything that waits for an account, on real PostgreSQL. Each task is taken through its life, and at every
 * stage the list names whoever has to act, until when, and nobody else. It must follow from recorded state alone, without the chain.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { hashTypedData } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { attest } from "../../lib/competitive/attestation";
import { chainTimes, profileSetting } from "../../lib/competitive/funding";
import { handleCompetitiveRequest } from "../../lib/competitive/http";
import { sweepDeadlines } from "../../lib/competitive/deadlines";
import { inbox, type AgreementLine, type InboxItem } from "../../lib/competitive/inbox";
import { runCompetitiveJob } from "../../lib/competitive/jobs";
import { DAY } from "../../lib/competitive/lifecycle";
import { acceptAppointment, declineAppointment } from "../../lib/competitive/appointments";
import { extendSlot, reserveSlot } from "../../lib/competitive/marketplace";
import { decideProposal, sendProposal } from "../../lib/competitive/proposals";
import { reconcileChain } from "../../lib/competitive/reconcile";
import { counterDispute, finalizeResolution, freezeEstablished, independentAssessment, openDispute, reviewView, ruleOnDispute, type ResolutionDocument } from "../../lib/competitive/review";
import { createDraft } from "../../lib/competitive/service";
import { announcementPlan, outcomeTypedData, releasePlan, settlementPlan, settlementStatus } from "../../lib/competitive/settlement";
import { requestChanges, sponsorAssessment, submitArtifacts } from "../../lib/competitive/submissions";
import type { AgreementDraft } from "../../lib/competitive/types";
import { poolFor } from "../../lib/platform/database";
import { evaluatePure } from "../../lib/verification/engine";
import { appoint, disposableSchema, fixtureWallet, person, seedPeople, seedSubmission, seedTask, testDatabaseUrl, type SeedOptions } from "../support/pg-fixture";
import { announceOutcome, mirrorEscrow, retireAttestor, StubChain, stubContract, stubProfileV4, stubToken } from "../support/stub-chain";

const deliverables = [{ name: "answer.json", format: "json" }];
const automatic = { id: "shape", method: "json-schema@1", deliverable: "answer.json", config: { schema: { type: "object", required: ["total"], properties: { total: { const: 42 } } } } };
const human = { id: "quality", method: "sponsor-review@1", deliverable: "answer.json" };
const engine = { pure: async (input: Parameters<typeof evaluatePure>[0]) => evaluatePure(input), sandbox: async () => ({ kind: "infrastructure" as const, code: "sandbox-unavailable", message: "none" }), profile: () => null };
const reason = "The committed criteria determine this.";
const good = { total: 42 }, bad = { total: 1 };
const SECOND = BigInt(1), HOUR = BigInt(3600);
const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
const choice = { method: "sponsor-choice", rules: "The clearest answer." };
const claim = { mode: "claim" as const, reservationMinutes: 60, maxReservationsPerAccount: 2, cooldownMinutes: 5 };

describe.skipIf(!testDatabaseUrl)("the inbox", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const key = () => privateKeyToAccount(generatePrivateKey());
  const keys = { sponsor: key(), primary: key(), backup: key(), attestor: key(), stranger: key() };
  const sponsor = person("in-sponsor");
  const primary = person("in-primary", true);
  const backup = person("in-backup", true);
  const [early, late] = [person("in-early-entrant"), person("in-late-entrant")];

  type Options = Partial<SeedOptions> & { attested?: boolean; reviewed?: boolean };
  async function listed({ attested = true, reviewed = true, ...options }: Options = {}) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: reviewed ? primary.id : null, backup: reviewed ? backup.id : null, deliverables, criteria: [automatic],
      profile: { ...stubProfileV4, attestor: attested ? keys.attestor.address.toLowerCase() : null },
      wallets: { sponsor: keys.sponsor.address, primary: keys.primary.address, backup: keys.backup.address },
      ...(options.participation?.mode && options.participation.mode !== "open" ? { capacity: 1 } : {}), ...options });
    const times = chainTimes(task.draft as unknown as AgreementDraft);
    const known = { ...task, ...times, reviewEnd: times.submissionEnd + times.reviewSeconds };
    if (options.unfunded) return { ...known, escrow: "0x" as const };
    if (reviewed) for (const who of [primary, backup]) await appoint(pool, task.id, who.id);
    const judgment = options.selection?.method === "sponsor-choice" || options.criteria?.some(item => item.method === "sponsor-review@1");
    const { escrow } = await mirrorEscrow(chain, pool, task as Parameters<typeof mirrorEscrow>[2], 1, judgment ? 2 : 1, attested ? keys.attestor.address : undefined);
    return { ...known, escrow };
  }
  type Listed = Awaited<ReturnType<typeof listed>>;
  const drain = async () => { while (await runCompetitiveJob(database, { workerId: "inbox-test", engine })) { /* every queued job */ } };
  async function enter(task: Listed, who: typeof early, answer: object = good) {
    const submission = await seedSubmission(pool, task.id, who.id, [{ name: "answer.json", format: "json", content: JSON.stringify(answer) }]);
    await drain();
    return submission;
  }
  /** Moves the chain to `at` and lets the worker's reconciliation record it. */
  async function reach(task: Listed, at: bigint) { chain.at(at); await reconcileChain(pool, { taskIds: [task.id] }); }
  const block = () => { chain.head += BigInt(10); return chain.head - BigInt(5); };
  /** What waits for somebody in one task. Never asks the chain. */
  async function waiting(task: { id: string }, who: typeof early, token = who.session, isHuman = true): Promise<InboxItem[]> {
    const asked = chain.calls.length;
    const { items, incomplete } = await inbox(token, isHuman);
    expect(chain.calls.length).toBe(asked);
    expect(incomplete).toBe(false);
    for (const item of items) expect(item).toMatchObject({ title: expect.stringMatching(/\S/), label: expect.stringMatching(/^[A-Z]/), text: expect.stringMatching(/\.$/) });
    return items.filter(item => item.taskId === task.id);
  }
  const actions = async (task: Listed, who: typeof early) => (await waiting(task, who)).map(item => `${item.action}${item.expected ? "" : "?"}`);
  /** For everybody in turn: sponsor, primary reviewer, backup reviewer, first and second participant. */
  const everybody = async (task: Listed) => { const found = []; for (const who of [sponsor, primary, backup, early, late]) found.push(await actions(task, who)); return found; };

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "inbox"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    vi.stubEnv("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", profileSetting(stubProfileV4, stubContract, stubToken, keys.attestor.address));
    await seedPeople([sponsor, primary, backup, early, late], ["tasks:read", "reservations:write", "submissions:read", "submissions:write"]);
    for (const [who, address] of [[primary, keys.primary.address.toLowerCase()], [early, fixtureWallet(early.id)], [late, fixtureWallet(late.id)]] as const) {
      await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING", [who.id, address]);
    }
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(async () => { chain.reset(); chain.useGeneration4(); await pool.query("DELETE FROM vector_competitive_chain_clock"); });

  it("leads a task from its draft into escrow", async () => {
    const draft = await createDraft({}, sponsor.session);
    expect(await waiting(draft, sponsor)).toMatchObject([{ action: "commit", role: "sponsor", expected: false, due: null, title: "Untitled draft" }]);

    const task = await listed({ unfunded: true });
    expect(await everybody(task)).toEqual([[], ["accept-appointment"], ["accept-appointment"], [], []]);
    expect((await waiting(task, backup))[0].text).toMatch(/Link a wallet to your account first/);
    const [appointment] = await waiting(task, primary);
    expect(appointment).toMatchObject({ role: "reviewer", due: iso(task.submissionEnd) });
    expect(appointment.text).not.toMatch(/linked wallet/);
    await acceptAppointment(task.id, primary.session, task.manifestHash);
    expect(await everybody(task)).toEqual([[], [], ["accept-appointment"], [], []]);
    await appoint(pool, task.id, backup.id);
    expect(await waiting(task, sponsor)).toMatchObject([{ action: "fund", expected: true, due: iso(task.submissionEnd), reward: { atomic: "1000000" } }]);

    // A reviewer who declined is not asked again, and the sponsor learns that somebody else is needed.
    const refused = await listed({ unfunded: true });
    await acceptAppointment(refused.id, primary.session, refused.manifestHash);
    await declineAppointment(refused.id, backup.session, "No time this month.");
    expect(await everybody(refused)).toEqual([["replace-reviewer"], [], [], [], []]);
    expect((await waiting(refused, sponsor))[0]).toMatchObject({ due: iso(refused.submissionEnd), expected: true, text: expect.stringMatching(new RegExp(`^${backup.id} declined\\.`)) });
    // They may change their mind.
    await appoint(pool, refused.id, backup.id);
    expect(await everybody(refused)).toEqual([["fund"], [], [], [], []]);

    const lapsed = await listed({ unfunded: true, deadline: new Date(Date.now() - 1000).toISOString() });
    expect(await everybody(lapsed)).toEqual([["abandon?"], [], [], [], []]);
  });

  it("follows a competition that people judge, up to a payment that somebody has to send", async () => {
    const task = await listed({ criteria: [automatic, human], selection: choice });
    await reach(task, task.submissionEnd - DAY);
    expect(await everybody(task)).toEqual([[], [], [], [], []]);
    const submission = await enter(task, early);
    expect(await waiting(task, sponsor)).toMatchObject([{ action: "judge", label: "Judge 1 submission", expected: false, due: iso(task.reviewEnd), text: expect.stringMatching(/independent reviewer/) }]);
    await reach(task, task.submissionEnd + SECOND);
    expect(await everybody(task)).toEqual([["judge", "choose-winner"], [], [], [], []]);
    // The sponsor stays silent. The primary reviewer can already decide what is open, then has to choose.
    await reach(task, task.reviewEnd + SECOND);
    expect(await everybody(task)).toEqual([[], ["judge"], [], [], []]);
    await independentAssessment(task.id, primary.session, { submissionId: submission.id, criterion: "quality", outcome: "passed", reason });
    expect(await everybody(task)).toEqual([[], [], [], [], []]);
    await reach(task, task.challengeEnd + SECOND);
    expect(await waiting(task, primary)).toMatchObject([{ action: "choose-winner", expected: true, due: iso(task.challengeEnd + DAY), text: expect.stringMatching(/goes back to the sponsor/) }]);
    expect((await reviewView(task.id, primary.session, true)).actions).toMatchObject({ finalize: true });
    // The backup reviewer has the same task in the next turn.
    await reach(task, task.challengeEnd + DAY + SECOND);
    expect(await everybody(task)).toEqual([[], [], ["choose-winner"], [], []]);
    expect(await reviewView(task.id, backup.session, true)).toMatchObject({ choosing: true, actions: { finalize: true } });
    expect(await reviewView(task.id, early.session, true)).toMatchObject({ choosing: false, actions: { finalize: false } });
    await finalizeResolution(task.id, backup.session, { reason, selection: submission.id });

    // The attestor signs, and from there on the winner is the one who loses if nobody sends the transactions.
    expect(await everybody(task)).toEqual([[], [], [], [], []]);
    await attest(pool, keys.attestor);
    expect(await waiting(task, early)).toMatchObject([{ action: "send-transaction", label: "Announce the outcome", due: iso(task.challengeEnd + BigInt(5) * DAY) }]);
    const { resolution, resolutionHash } = await reviewView(task.id, sponsor.session, true);
    const readyAt = task.challengeEnd + BigInt(4) * DAY;
    announceOutcome(chain, task.escrow, keys.attestor.address, hashTypedData(outcomeTypedData(stubProfileV4 as never, resolution as ResolutionDocument, resolutionHash!, "Proposal")), readyAt, block(),
      { recipient: submission.payoutAddress as `0x${string}`, resolutionHash: `0x${resolutionHash}`, artifactHash: `0x${submission.bundleHash}` });
    await reach(task, readyAt - HOUR);
    expect(await everybody(task)).toEqual([[], [], [], [], []]);
    await reach(task, readyAt);
    expect(await everybody(task)).toEqual([[], [], [], ["send-transaction"], []]);
    expect(await waiting(task, early)).toMatchObject([{ label: "Send the payment", due: iso(readyAt + BigInt(30) * DAY), text: expect.stringMatching(/The attestor normally sends the transaction/) }]);
    expect((await settlementStatus(task.id, early.session, true)).next).toMatchObject({ action: "execute" });
  });

  it("tells a participant how long the place is held, and when the work needs another try", async () => {
    const task = await listed({ criteria: [automatic, human], participation: { ...claim, maxHoldMinutes: 120, maxRevisions: 3 } });
    await reach(task, task.submissionEnd - DAY);
    expect(await waiting(task, early)).toEqual([]);
    const { reservation } = await reserveSlot(task.id, early.session, task.manifestHash);
    expect(await waiting(task, early)).toMatchObject([{ action: "submit", due: reservation.expiresAt.toISOString(), text: expect.stringMatching(/held until then. You can extend it/) }]);
    const { submission: failed } = await submitArtifacts(task.id, early.session, { manifestHash: task.manifestHash, artifacts: [{ name: "answer.json", base64: Buffer.from(JSON.stringify(bad)).toString("base64") }] });
    expect(await waiting(task, early)).toEqual([]);
    await drain();
    const [again] = await waiting(task, early);
    expect(again).toMatchObject({ action: "resubmit", label: "Improve your submission", submissionId: failed.id, due: iso(task.submissionEnd), text: expect.stringMatching(/does not meet every requirement.*2 more times/) });
    // The same list for an agent with a credential of the account.
    expect(await waiting(task, early, early.credential, false)).toEqual([again]);
    await requestChanges(task.id, sponsor.session, { submissionId: failed.id, message: "The total has to include the delivery fee." });
    expect(await waiting(task, early)).toMatchObject([{ action: "resubmit", label: "Make the requested changes" }]);
  });

  it("warns once in the last quarter of a held place, and again after it was extended", async () => {
    const task = await listed({ participation: { ...claim, maxHoldMinutes: 120 } });
    await reach(task, task.submissionEnd - DAY);
    const { reservation } = await reserveSlot(task.id, early.session, task.manifestHash);
    const end = Math.floor(reservation.expiresAt.getTime() / 1000);
    const sweep = async (at: number) => { await sweepDeadlines(database, at); return (await pool.query("SELECT recipient_id AS who, subject FROM vector_competitive_notifications WHERE task_id = $1 AND kind = 'reservation-ending' ORDER BY id", [task.id])).rows; };
    expect(await sweep(end - 16 * 60)).toEqual([]);
    const first = { who: early.id, subject: reservation.expiresAt.toISOString() };
    expect(await sweep(end - 14 * 60)).toEqual([first]);
    expect(await sweep(end - 60)).toEqual([first]);
    const { reservation: longer } = await extendSlot(task.id, early.session);
    const later = Math.floor(longer.expiresAt.getTime() / 1000);
    expect(await sweep(later - 16 * 60)).toEqual([first]);
    expect(await sweep(later - 60)).toEqual([first, { who: early.id, subject: longer.expiresAt.toISOString() }]);
    // Nothing is said about a place that is already gone.
    const gone = await listed({ participation: claim });
    await reach(gone, gone.submissionEnd - DAY);
    await reserveSlot(gone.id, late.session, gone.manifestHash);
    await sweepDeadlines(database, end + 2 * 3600);
    expect((await pool.query("SELECT FROM vector_competitive_notifications WHERE task_id = $1", [gone.id])).rowCount).toBe(0);
  });

  it("asks for another run when the checks could not finish, and says that the work is not to blame", async () => {
    const task = await listed();
    await reach(task, task.submissionEnd - DAY);
    const { id } = await enter(task, early);
    await pool.query("UPDATE vector_competitive_jobs SET status = 'unresolved', unresolved_at = clock_timestamp(), last_error = 'sandbox-failed' WHERE submission_id = $1", [id]);
    expect(await waiting(task, early)).toMatchObject([{ action: "retry-check", submissionId: id, text: expect.stringMatching(/does not count against your work/) }]);
    await pool.query("UPDATE vector_competitive_jobs SET round = 3 WHERE submission_id = $1", [id]);
    expect(await waiting(task, early)).toEqual([]);
  });

  it("follows a challenge from the participant to the sponsor and the reviewer", async () => {
    const task = await listed();
    await enter(task, early);
    const rejected = await enter(task, late, bad);
    await reach(task, task.reviewEnd + SECOND);
    // Only whoever could contest the result is told so, and nobody waits for it.
    expect(await everybody(task)).toEqual([[], [], [], [], ["challenge?"]]);
    expect(await waiting(task, late)).toMatchObject([{ submissionId: rejected.id, due: iso(task.challengeEnd) }]);
    const dispute = await openDispute(task.id, late.session, { submissionId: rejected.id, criterion: "shape", reason: "My total is right, the check misread it." });
    expect(await everybody(task)).toEqual([["answer-challenges"], [], [], [], []]);
    await counterDispute(task.id, sponsor.session, { disputeId: dispute.id, reason: "The total in the file is 1, and the brief asks for 42." });
    expect(await everybody(task)).toEqual([[], [], [], [], []]);
    await reach(task, task.challengeEnd + SECOND);
    expect(await waiting(task, primary)).toMatchObject([{ action: "rule", label: "Rule on 1 challenge", due: iso(task.challengeEnd + DAY), text: expect.stringMatching(/lapses/) }]);
    await ruleOnDispute(task.id, primary.session, { disputeId: dispute.id, outcome: "dismissed", reason });
    expect(await everybody(task)).toEqual([[], [], [], [], []]);
  });

  it("offers the sponsor to pay accepted work at once, and then waits for the attestor", async () => {
    const task = await listed({ criteria: [automatic, human], participation: claim });
    await reach(task, task.submissionEnd - DAY);
    const submission = await enter(task, early);
    await sponsorAssessment(task.id, sponsor.session, { submissionId: submission.id, criterion: "quality", outcome: "passed", reason });
    expect(await everybody(task)).toEqual([["pay-now?"], [], [], [], []]);
    const plan = await releasePlan(task.id, sponsor.session, {});
    await releasePlan(task.id, sponsor.session, { signature: await keys.sponsor.signTypedData(plan.typedData!) });
    expect(await everybody(task)).toEqual([[], [], [], [], []]);
    await attest(pool, keys.attestor);
    expect(await everybody(task)).toEqual([[], [], [], ["send-transaction"], []]);
  });

  it("asks the sponsor or a reviewer to sign where no attestor does", async () => {
    const task = await listed({ attested: false, selection: choice });
    const submission = await enter(task, early);
    await reach(task, task.challengeEnd + SECOND);
    await finalizeResolution(task.id, primary.session, { reason, selection: submission.id });
    expect(await everybody(task)).toEqual([["sign-payment"], ["sign-settlement"], [], [], []]);
    expect(await waiting(task, sponsor)).toMatchObject([{ due: iso(task.challengeEnd + BigInt(5) * DAY), text: expect.stringMatching(/returns to you and the winner is not paid/) }]);
    const plan = await announcementPlan(task.id, sponsor.session, {});
    await announcementPlan(task.id, sponsor.session, { signature: await keys.sponsor.signTypedData(plan.typedData!) });
    expect(await waiting(task, early)).toMatchObject([{ action: "send-transaction", label: "Announce the outcome" }]);

    // Automatic checks decide here, so either reviewer can sign, and a refund is the sponsor's to send.
    const empty = await listed({ attested: false });
    await reach(empty, empty.challengeEnd + SECOND);
    expect(await freezeEstablished(pool)).toContain(empty.id);
    expect(await everybody(empty)).toEqual([[], ["sign-settlement"], ["sign-settlement"], [], []]);
    const refund = await settlementPlan(empty.id, backup.session, {});
    await settlementPlan(empty.id, backup.session, { signature: await keys.backup.signTypedData(refund.typedData!) });
    expect(await everybody(empty)).toEqual([["send-transaction"], [], [], [], []]);
  });

  it("raises the alarm for everybody when a wrong outcome was announced, and follows what its cancellation changes", async () => {
    const task = await listed();
    const submission = await enter(task, early);
    await reach(task, task.challengeEnd + SECOND);
    await freezeEstablished(pool);
    const terminal = task.challengeEnd + BigInt(5) * DAY;
    // The right recipient and artifact with another resolution hash is still not the recorded outcome.
    announceOutcome(chain, task.escrow, keys.attestor.address, `0x${"66".repeat(32)}`, terminal + DAY, block(), { recipient: submission.payoutAddress as `0x${string}`, artifactHash: `0x${submission.bundleHash}` });
    await reach(task, terminal - HOUR);
    expect(await everybody(task)).toEqual([[], ["sign-settlement"], ["sign-settlement"], [], []]);
    expect(await waiting(task, primary)).toMatchObject([{ due: iso(terminal + DAY), text: expect.stringMatching(/not the recorded one/) }]);
    await attest(pool, keys.attestor);
    expect((await everybody(task)).map(items => items.includes("send-transaction"))).toEqual([true, true, true, true, false]);
    expect(await waiting(task, early)).toMatchObject([{ label: "Cancel a wrong announcement", due: iso(terminal + DAY) }]);

    // The withdrawal leaves the reviewers 48 hours from its own time, as the contract does.
    const at = block();
    chain.at(terminal + HOUR);
    retireAttestor(chain, task.escrow, at, chain.clock + at + BigInt(2) * DAY);
    await reach(task, terminal + HOUR);
    expect(await everybody(task)).toEqual([[], ["sign-settlement"], ["sign-settlement"], [], []]);
    const [ask] = await waiting(task, primary);
    const plan = await settlementPlan(task.id, primary.session, {});
    expect(Date.parse(ask.due!) / 1000).toBe(plan.expiresAt);
    await reach(task, BigInt(plan.expiresAt!));
    expect(await waiting(task, sponsor)).toMatchObject([{ action: "send-transaction", label: "Take the reward back", due: null }]);
    expect((await settlementStatus(task.id, sponsor.session, true)).next).toMatchObject({ action: "timeout-refund" });
  });

  it("asks for a choice among proposals only while nobody has the task", async () => {
    const task = await listed({ participation: { mode: "assigned", reservationMinutes: 60 } });
    await reach(task, task.submissionEnd - DAY);
    expect(await actions(task, sponsor)).toEqual([]);
    for (const who of [early, late]) await sendProposal(task.id, who.session, { manifestHash: task.manifestHash, message: "I will read the rules, then add a test for each." });
    expect(await waiting(task, sponsor)).toMatchObject([{ action: "choose-participant", label: "Choose from 2 proposals", due: iso(task.submissionEnd) }]);
    expect(await everybody(task)).toEqual([["choose-participant"], [], [], [], []]);
  });

  /** The line of one task for somebody. It must never change what the list itself says. */
  async function lineFor(task: { id: string }, who: typeof early): Promise<AgreementLine | undefined> {
    const [plain, drawn] = [await inbox(who.session, true), await inbox(who.session, true, true)];
    expect(plain).not.toHaveProperty("lines");
    expect(drawn.items).toEqual(plain.items);
    return drawn.lines!.find(line => line.taskId === task.id);
  }

  it("draws the line of an agreement for everybody who has a part in it, and says no more than its review does", async () => {
    const task = await listed({ criteria: [automatic, human], selection: choice, capacity: 3 });
    await reach(task, task.submissionEnd - DAY);
    expect(await lineFor(task, sponsor)).toMatchObject({ capacity: 3, availableSlots: 3, place: null, proposals: [], criteria: [{ id: "shape" }, { id: "quality" }], review: { stage: "submission", ownSubmission: null, candidates: [] } });
    // Nobody else hears of it, except its reviewers.
    expect(await lineFor(task, early)).toBeUndefined();
    expect(await lineFor(task, primary)).toMatchObject({ taskId: task.id });
    const { reservation } = await reserveSlot(task.id, late.session, task.manifestHash);
    // A place is not a delivery yet, so there is no review to look at, on the page or in the list.
    expect(await lineFor(task, late)).toMatchObject({ availableSlots: 2, place: { until: reservation.expiresAt.toISOString() }, review: null });
    await expect(reviewView(task.id, late.session, true)).rejects.toMatchObject({ status: 404 });
    const first = await enter(task, early);
    const { submission: second } = await submitArtifacts(task.id, late.session, { manifestHash: task.manifestHash, artifacts: [{ name: "answer.json", base64: Buffer.from(JSON.stringify(bad)).toString("base64") }] });
    await drain();
    for (const viewer of [sponsor, primary]) {
      const line = await lineFor(task, viewer);
      expect(line).toMatchObject({ place: null, availableSlots: 1 });
      expect(line!.review!.candidates.map(({ id, eligibility, outcomes }) => [id, eligibility, outcomes])).toEqual([
        [first.id, "pending", [{ criterion: "shape", status: "passed" }, { criterion: "quality", status: "pending-human-review" }]],
        [second.id, "ineligible", [{ criterion: "shape", status: "failed" }, { criterion: "quality", status: "pending-human-review" }]]]);
      expect(Object.keys(line!.review!.revisions)).toEqual([first.id, second.id]);
    }
    // Participants see how they stand themselves, not that there are others.
    for (const [viewer, own] of [[early, first], [late, second]] as const) {
      const { review } = (await lineFor(task, viewer))!, shown = await reviewView(task.id, viewer.session, true);
      expect(review).toMatchObject({ ownSubmission: own.id, nomination: null, current: { winner: null } });
      expect([review!.candidates.map(item => item.id), Object.keys(review!.revisions)]).toEqual([[own.id], [own.id]]);
      expect(review!.candidates.map(item => item.eligibility)).toEqual(shown.candidates.map(item => item.eligibility));
    }
    // What the line says is what the review says, at every stage and for everybody.
    await reach(task, task.submissionEnd + SECOND);
    await sponsorAssessment(task.id, sponsor.session, { submissionId: first.id, criterion: "quality", outcome: "passed", reason });
    await reach(task, task.reviewEnd + SECOND);
    for (const viewer of [sponsor, primary, backup, early, late]) {
      const { review } = (await lineFor(task, viewer))!, shown = await reviewView(task.id, viewer.session, true);
      expect(review).toMatchObject({ stage: shown.stage, current: shown.current && { winner: shown.current.winner }, resolution: shown.resolution && { winner: shown.resolution.winner } });
      expect(review!.candidates.map(({ id, eligibility }) => [id, eligibility])).toEqual(shown.candidates.map(({ id, eligibility }) => [id, eligibility]));
      expect(review!.disputes).toEqual(shown.disputes.map(({ submissionId, criterion, outcome, lapsed }) => ({ submissionId, criterion, outcome: outcome ?? null, lapsed })));
    }
    // Credentials of agents and people without a session get the list only.
    const get = async (path: string, token: string, headers: Record<string, string>) => await (await handleCompetitiveRequest(new Request(`http://localhost/api/marketplace/v2/${path}`, { headers: { authorization: `Bearer ${token}`, ...headers } }))).json();
    expect(await get("inbox?lines=1", early.credential, {})).not.toHaveProperty("lines");
  });

  it("draws an offer for the sponsor and for the one who made it, and keeps an agreement that is over", async () => {
    const task = await listed({ participation: { mode: "assigned", reservationMinutes: 60 } });
    await reach(task, task.submissionEnd - DAY);
    const offer = async (who: typeof early) => (await sendProposal(task.id, who.session, { manifestHash: task.manifestHash, message: "I will read the rules, then add a test for each." })).proposal;
    await offer(early);
    const chosen = await offer(late);
    expect((await lineFor(task, sponsor))!.proposals).toMatchObject([{ participant: early.id, own: false }, { participant: late.id, own: false }]);
    expect((await lineFor(task, early))!.proposals).toMatchObject([{ participant: early.id, own: true }]);
    expect(await waiting(task, early)).toEqual([]);
    // The other one is chosen and delivers. Whoever was not answered learns from the list no more than from the review: nothing.
    await decideProposal(task.id, sponsor.session, { proposalId: chosen.id, decision: "accept" });
    const { submission: theirs } = await submitArtifacts(task.id, late.session, { manifestHash: task.manifestHash, artifacts: [{ name: "answer.json", base64: Buffer.from(JSON.stringify(good)).toString("base64") }] });
    await drain();
    await reach(task, task.reviewEnd + SECOND);
    expect((await lineFor(task, sponsor))!.review).toMatchObject({ stage: "challenge", current: { winner: theirs.id } });
    expect(await lineFor(task, early)).toMatchObject({ review: null, proposals: [{ own: true }] });
    await expect(reviewView(task.id, early.session, true)).rejects.toMatchObject({ status: 404 });
    const over = await listed();
    const work = await enter(over, early);
    await reach(over, over.challengeEnd + SECOND);
    await freezeEstablished(pool);
    const { resolutionHash } = await reviewView(over.id, sponsor.session, true);
    chain.settled(over.escrow, 2, block(), { recipient: work.payoutAddress as `0x${string}`, resolutionHash: `0x${resolutionHash}`, artifactHash: `0x${work.bundleHash}` });
    await reach(over, over.challengeEnd + DAY);
    for (const who of [sponsor, early]) {
      expect(await lineFor(over, who)).toMatchObject({ review: { resolution: { winner: work.id } } });
      expect(await waiting(over, who)).toEqual([]);
    }
  });

  it("says in the line what happens when nobody acts, as the agreement sets it", async () => {
    // This payment rule leaves the choice of silence to the agreement: an outcome stands on its own, with reviewers or without.
    const reviewed = await listed({ criteria: [automatic, human], selection: choice }), checked = await listed({ reviewed: false });
    for (const [task, rules] of [[reviewed, { lapses: true }], [checked, { silence: "open", lapses: true }]] as const) {
      await reach(task, task.submissionEnd - DAY);
      expect((await lineFor(task, sponsor))!.rules).toMatchObject(rules);
    }
  });

  it("gives a credential only what its account does as a participant, puts what is due first, and needs a valid token", async () => {
    const get = async (token?: string) => { const answer = await handleCompetitiveRequest(new Request("http://localhost/api/marketplace/v2/inbox", { headers: token ? { authorization: `Bearer ${token}` } : {} })); return { status: answer.status, body: await answer.json() }; };
    expect(await get()).toMatchObject({ status: 401 });
    expect((await get(sponsor.credential)).body).toEqual({ items: [], incomplete: false, restored: null });
    const { status, body } = await get(primary.credential);
    expect([status, body.items]).toEqual([200, []]);
    // What it says about results and payments needs the permission that reviews and settlements need.
    const narrow = person("in-narrow");
    await seedPeople([narrow], ["tasks:read", "reservations:write", "submissions:write"]);
    expect(await get(narrow.credential)).toMatchObject({ status: 403 });
    const { items } = await inbox(sponsor.session, true);
    const order = items.map(item => `${item.expected ? 0 : 1}${item.due ?? "~"}`);
    expect(order).toEqual([...order].sort());
    expect(new Set(items.map(item => item.expected))).toEqual(new Set([true, false]));
  });
});
