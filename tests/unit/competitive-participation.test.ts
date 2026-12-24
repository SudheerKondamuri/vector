/** Ways to take part: open competition, first-come claim, and sponsor's choice from proposals; and extending a reservation. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { chainTimes } from "../../lib/competitive/funding";
import { handleCompetitiveRequest } from "../../lib/competitive/http";
import { runCompetitiveJob } from "../../lib/competitive/jobs";
import { discover, discoverTask, discoveryQuery, participationHistory, releaseSlot, extendSlot, reserveSlot } from "../../lib/competitive/marketplace";
import { listNotifications } from "../../lib/competitive/notifications";
import { agreementPolicies, participationLimits, type Policies } from "../../lib/competitive/policies";
import { decideProposal, listProposals, sendProposal, withdrawProposal } from "../../lib/competitive/proposals";
import { finalizeResolution, reviewView } from "../../lib/competitive/review";
import { sponsorAssessment, submitArtifacts } from "../../lib/competitive/submissions";
import type { AgreementDraft } from "../../lib/competitive/types";
import { completeDraft, draftInput } from "../../lib/competitive/validation";
import { poolFor } from "../../lib/platform/database";
import { evaluatePure } from "../../lib/verification/engine";
import { appoint, disposableSchema, fixtureWallet, person, seedPeople, seedTask, testDatabaseUrl, type SeedOptions } from "../support/pg-fixture";
import { mirrorEscrow, StubChain, stubProfileV4 } from "../support/stub-chain";

const engine = { pure: async (input: Parameters<typeof evaluatePure>[0]) => evaluatePure(input), sandbox: async () => ({ kind: "infrastructure" as const, code: "sandbox-unavailable", message: "none" }), profile: () => null };
const deliverables = [{ name: "answer.json", format: "json" as const }];
const automatic = { id: "answer", description: "The total is 42.", method: "json-schema@1" as const, deliverable: "answer.json", config: { schema: { type: "object", required: ["total"], properties: { total: { const: 42 } } } } };
const human = { id: "quality", description: "It reads well.", method: "sponsor-review@1" as const, deliverable: "answer.json" };
const claim = { mode: "claim", reservationMinutes: 60, maxReservationsPerAccount: 1 } as const;
const assigned = { mode: "assigned", reservationMinutes: 60 } as const;

describe("ways to take part", () => {
  const brief = { title: "T", objective: "O", scope: "S", capacity: 1, submissionDeadline: "2030-01-01T00:00:00.000Z", reviewHours: 1, challengeHours: 1, primaryReviewerId: "p", backupReviewerId: "b",
    rewardAtomic: "1", deliverables, criteria: [automatic], selection: { method: "first-valid" } } as AgreementDraft;
  const complete = (participation: AgreementDraft["participation"], rest: Partial<AgreementDraft> = {}) => () => completeDraft({ ...brief, participation, ...rest });

  it("accepts terms that fit together and refuses those that contradict each other", () => {
    expect(draftInput({ participation: { mode: "claim", maxHoldMinutes: 600 } }).participation).toEqual({ mode: "claim", maxHoldMinutes: 600 });
    expect(() => draftInput({ participation: { mode: "auction" } })).toThrow(/way to take part/);
    expect(complete(claim)).not.toThrow();
    expect(complete(assigned)).not.toThrow();
    expect(complete(claim, { capacity: 2 })).toThrow(/exactly one slot/);
    expect(complete(assigned, { selection: { method: "sponsor-choice", rules: "Best." } })).toThrow(/nothing to rank or choose/);
    expect(complete({ ...claim, reservationMinutes: undefined })).toThrow(/how long/);
    expect(complete({ ...claim, maxReservationsPerAccount: undefined })).toThrow(/how often one account/);
    expect(complete({ ...assigned, cooldownMinutes: 5 })).toThrow(/do not apply/);
    expect(complete({ maxHoldMinutes: 20 }, { capacity: 3 })).toThrow(/cannot be shorter/);
    expect(complete({ maxHoldMinutes: 90 }, { capacity: 3 })).not.toThrow();
  });

  it("discloses them, and reads earlier agreements as open competitions that cannot be extended", () => {
    const terms = (participation: AgreementDraft["participation"]) => agreementPolicies({ ...brief, participation });
    expect(terms({ ...claim, maxHoldMinutes: 300 }).participation).toMatchObject({ mode: "claim", maxHoldSeconds: 18_000, summary: expect.stringMatching(/Whoever claims the task first.*up to 5 hours in total.*free for the next participant/) });
    expect(terms(assigned).participation).toMatchObject({ mode: "assigned", maxHoldSeconds: null, summary: expect.stringMatching(/chosen by the sponsor.*cannot be extended/) });
    expect(terms(undefined).participation).toMatchObject({ mode: "open", summary: expect.not.stringContaining("next participant") });
    const earlier = terms({ ...claim, maxHoldMinutes: 300 });
    expect(participationLimits({ ...earlier, set: "vector-mvp-provisional@3", participation: { ...earlier.participation, id: "per-task-reservation-terms@2" } } as Policies)).toMatchObject({ mode: "open", maxHoldSeconds: null });
  });
});

describe.skipIf(!testDatabaseUrl)("participation on PostgreSQL", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const [sponsor, a, b, c, walletless] = ["pt-sponsor", "pt-operator-a", "pt-operator-b", "pt-operator-c", "pt-walletless"].map(id => person(id));
  const primary = person("pt-primary", true);
  const backup = person("pt-backup", true);

  async function listed(participation: AgreementDraft["participation"], options: Partial<SeedOptions> = {}) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: stubProfileV4, deliverables, criteria: [automatic], capacity: 1, participation, ...options });
    await mirrorEscrow(chain, pool, task, 1, options.criteria ? 2 : 1);
    for (const who of [primary, backup]) await appoint(pool, task.id, who.id);
    return { ...task, ...chainTimes(task.draft as unknown as AgreementDraft) };
  }
  type Listed = Awaited<ReturnType<typeof listed>>;
  const reserve = (task: Listed, who: typeof a) => reserveSlot(task.id, who.session, task.manifestHash);
  const propose = (task: Listed, who: typeof a, message = "I will read the rules, then add a test for each.") => sendProposal(task.id, who.session, { manifestHash: task.manifestHash, message });
  const send = (task: Listed, who: typeof a, answer: object, replaces?: string) => submitArtifacts(task.id, who.session, { manifestHash: task.manifestHash,
    artifacts: [{ name: "answer.json", base64: Buffer.from(JSON.stringify(answer)).toString("base64") }], ...(replaces ? { replaces } : {}) });
  const check = async () => { while (await runCompetitiveJob(database, { workerId: "participation-test", engine })) { /* every queued job */ } };
  const submit = async (...input: Parameters<typeof send>) => { const { submission } = await send(...input); await check(); return submission; };
  const view = (task: Listed, who: typeof a) => discoverTask(task.id, who.session);
  const code = (value: string, status = 409) => ({ status, code: value });
  /** Moves what happened in a task into the past. The guards that keep history unchanged are off for this only. */
  async function elapse(task: Listed, minutes: number) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      const by = `- make_interval(mins => ${minutes})`;
      await client.query(`UPDATE vector_competitive_reservations SET created_at = created_at ${by}, expires_at = expires_at ${by}, closed_at = closed_at ${by} WHERE task_id = $1`, [task.id]);
      for (const table of ["evidence", "assessments"]) await client.query(`UPDATE vector_competitive_${table} SET created_at = created_at ${by} WHERE submission_id IN (SELECT id FROM vector_competitive_submissions WHERE task_id = $1)`, [task.id]);
      await client.query("COMMIT");
    } finally { client.release(); }
  }

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "takepart"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    await seedPeople([sponsor, primary, backup, a, b, c, walletless], ["tasks:read", "reservations:write", "submissions:read", "submissions:write"]);
    for (const who of [a, b, c, primary, backup]) await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING", [who.id, fixtureWallet(who.id)]);
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(() => { chain.reset(); chain.useGeneration4(); });

  it("gives a claimed task to one participant, and to the next one when the claim ends", async () => {
    const task = await listed(claim);
    expect((await view(task, a)).eligibility).toMatchObject({ canReserve: true, message: "You can claim this task." });
    const both = await Promise.allSettled([reserve(task, a), reserve(task, b)]);
    expect(both.map(item => item.status).sort()).toEqual(["fulfilled", "rejected"]);
    const [holder, other] = both[0].status === "fulfilled" ? [a, b] : [b, a];
    expect((await view(task, other)).eligibility).toMatchObject({ canReserve: false, reason: "full", message: expect.stringContaining("becomes free") });
    await expect(reserve(task, other)).rejects.toMatchObject(code("full"));
    const listing = async (query: string) => (await discover(c.session, discoveryQuery(new URLSearchParams(query)))).tasks.map(item => item.id);
    expect(await listing("participation=claim")).toContain(task.id);
    expect(await listing("participation=claim&open=true")).not.toContain(task.id);
    expect(await listing("participation=open")).not.toContain(task.id);

    await elapse(task, 61);
    expect(await listing("participation=claim&open=true")).toContain(task.id);
    // The account that let its claim lapse cannot keep taking it back.
    await expect(reserve(task, holder)).rejects.toMatchObject(code("reservation-limit"));
    await reserve(task, other);
    await releaseSlot(task.id, other.session);
    await reserve(task, c);
  });

  it("extends a reservation up to the committed total, and never a lapsed one", async () => {
    const task = await listed({ ...claim, maxHoldMinutes: 150 });
    const { reservation } = await reserve(task, a);
    const minutes = (value: Date) => Math.round((value.getTime() - Date.now()) / 60_000);
    // Nothing to gain yet: the answer is the same reservation.
    expect((await extendSlot(task.id, a.session)).reservation.id).toBe(reservation.id);
    await elapse(task, 50);
    expect((await view(task, a)).actions).toMatchObject({ extend: { allowed: true } });
    const first = await extendSlot(task.id, a.session);
    expect([first.extended, minutes(first.reservation.expiresAt)]).toEqual([true, 60]);
    await elapse(task, 55);
    // 105 of 150 minutes have passed.
    expect(minutes((await extendSlot(task.id, a.session)).reservation.expiresAt)).toBe(45);
    expect(await extendSlot(task.id, a.session)).toMatchObject({ extended: false });
    expect((await view(task, a)).actions).toMatchObject({ extend: { allowed: false, reason: "longest-reservation" } });
    await expect(pool.query("UPDATE vector_competitive_reservations SET expires_at = expires_at + interval '1 minute' WHERE id = $1", [reservation.id])).rejects.toThrow(/does not allow this extension/);
    await expect(extendSlot(task.id, b.session)).rejects.toMatchObject(code("no-reservation"));
    await elapse(task, 46);
    await expect(extendSlot(task.id, a.session)).rejects.toMatchObject(code("no-reservation"));

    const fixed = await listed(claim);
    await reserve(fixed, a);
    await expect(extendSlot(fixed.id, a.session)).rejects.toMatchObject(code("not-extendable"));
    expect((await view(fixed, a)).actions).not.toHaveProperty("extend");
    await expect(pool.query("UPDATE vector_competitive_reservations SET expires_at = expires_at + interval '1 minute' WHERE task_id = $1", [fixed.id])).rejects.toThrow(/does not allow this extension/);
  });

  it("frees a claimed task after failed work, but not while the work is checked or can still be replaced", async () => {
    const task = await listed({ ...claim, maxRevisions: 2 });
    await reserve(task, a);
    const { submission: first } = await send(task, a, { total: 1 });
    await elapse(task, 90);
    expect((await view(task, b)).eligibility.reason).toBe("full");
    await check();
    // Failed: one more reservation length to replace it.
    expect((await view(task, b)).eligibility.reason).toBe("full");
    await elapse(task, 61);
    expect((await view(task, b)).eligibility.canReserve).toBe(true);
    expect((await view(task, a)).entry).toMatchObject({ canRevise: true, lapsed: true });
    await reserve(task, b);
    expect((await view(task, a)).entry).toMatchObject({ canRevise: false, reason: "passed-on" });
    await expect(send(task, a, { total: 42 }, first.id)).rejects.toMatchObject(code("revision-passed-on"));
    await expect(pool.query(`INSERT INTO vector_competitive_submissions (id, task_id, reservation_id, operator_id, bundle_hash, revision)
      SELECT gen_random_uuid(), task_id, reservation_id, operator_id, repeat('a', 64), 2 FROM vector_competitive_submissions WHERE id = $1`, [first.id])).rejects.toThrow(/does not allow this revision/);
    const winner = await submit(task, b, { total: 42 });
    // Valid work keeps the task, for as long as it takes.
    await elapse(task, 10_000);
    await expect(reserve(task, c)).rejects.toMatchObject(code("full"));
    chain.at(task.challengeEnd);
    await finalizeResolution(task.id, primary.session, {});
    expect((await reviewView(task.id, sponsor.session, true)).resolution).toMatchObject({ winner: winner.id });
  });

  it("never gives a claimed task to two participants who both failed before", async () => {
    const task = await listed({ ...claim, maxRevisions: 3 });
    await reserve(task, a);
    const first = await submit(task, a, { total: 1 });
    await elapse(task, 61);
    await reserve(task, b);
    const second = await submit(task, b, { total: 2 });
    await elapse(task, 61);
    // Both let go. Whoever replaces their work first has the task again, whichever of them had it last.
    expect((await view(task, a)).entry).toMatchObject({ canRevise: true });
    expect((await view(task, b)).entry).toMatchObject({ canRevise: true });
    const tries = await Promise.allSettled([send(task, a, { total: 3 }, first.id), send(task, b, { total: 3 }, second.id)]);
    expect(tries.map(item => item.status).sort()).toEqual(["fulfilled", "rejected"]);
    const [kept, out, stale] = tries[0].status === "fulfilled" ? [a, b, second] : [b, a, first];
    expect((await view(task, out)).entry).toMatchObject({ canRevise: false, reason: "passed-on" });
    await expect(send(task, out, { total: 42 }, stale.id)).rejects.toMatchObject(code("revision-passed-on"));
    await expect(pool.query(`INSERT INTO vector_competitive_submissions (id, task_id, reservation_id, operator_id, bundle_hash, revision)
      SELECT gen_random_uuid(), task_id, reservation_id, operator_id, repeat('b', 64), 2 FROM vector_competitive_submissions WHERE id = $1`, [stale.id])).rejects.toThrow(/does not allow this revision/);
    expect((await pool.query("SELECT vector_competitive_slots_used($1) AS used", [task.id])).rows[0].used).toBe(1);
    // It fails again and lets go, so the other one may try once more.
    await check();
    await elapse(task, 61);
    expect((await view(task, out)).entry).toMatchObject({ canRevise: true });
    expect((await view(task, kept)).entry).toMatchObject({ canRevise: true });
  });

  it("does not give a task back to failed work because the sponsor judges it later", async () => {
    const task = await listed({ ...claim, maxRevisions: 3 }, { criteria: [automatic, human] });
    await reserve(task, a);
    const first = await submit(task, a, { total: 1 });
    await elapse(task, 61);
    await reserve(task, b);
    const judge = (submissionId: string) => sponsorAssessment(task.id, sponsor.session, { submissionId, criterion: "quality", outcome: "failed", reason: "It does not answer the question." });
    const used = async () => (await pool.query("SELECT vector_competitive_slots_used($1) AS used", [task.id])).rows[0].used;
    await judge(first.id);
    expect(await used()).toBe(1);
    const second = await submit(task, b, { total: 2 });
    expect((await view(task, b)).entry).toMatchObject({ canRevise: true });
    // A second failed result does not add time either: the participant has known since the first one.
    await elapse(task, 40);
    await judge(second.id);
    expect(await used()).toBe(1);
    await elapse(task, 21);
    expect(await used()).toBe(0);
    await send(task, b, { total: 42 }, second.id);
    expect(await used()).toBe(1);
  });

  it("starts the time to replace failed work when it can be replaced, not while it is still checked", async () => {
    const task = await listed({ ...claim, maxRevisions: 2 }, { criteria: [automatic, human] });
    await reserve(task, a);
    const { submission } = await send(task, a, { total: 1 });
    await sponsorAssessment(task.id, sponsor.session, { submissionId: submission.id, criterion: "quality", outcome: "failed", reason: "It does not answer the question." });
    await elapse(task, 90);
    expect((await view(task, a)).entry).toMatchObject({ canRevise: false, reason: "still-checking", lapsed: false });
    await check();
    expect((await view(task, a)).entry).toMatchObject({ canRevise: true, lapsed: false });
    await expect(reserve(task, b)).rejects.toMatchObject(code("full"));
    await elapse(task, 61);
    expect((await view(task, a)).entry).toMatchObject({ canRevise: true, lapsed: true });
    await reserve(task, b);
  });

  it("keeps the place of work that waits for the sponsor, and frees it when the sponsor finds that it fails", async () => {
    const task = await listed(claim, { criteria: [human] });
    await reserve(task, a);
    const entry = await submit(task, a, { total: 1 });
    await elapse(task, 500);
    await expect(reserve(task, b)).rejects.toMatchObject(code("full"));
    await sponsorAssessment(task.id, sponsor.session, { submissionId: entry.id, criterion: "quality", outcome: "failed", reason: "It does not answer the question." });
    await reserve(task, b);
  });

  it("lets the sponsor choose one participant from private proposals", async () => {
    const task = await listed({ ...assigned, maxHoldMinutes: 600 });
    await expect(reserve(task, a)).rejects.toMatchObject(code("assigned-by-sponsor"));
    expect(await view(task, a)).toMatchObject({ eligibility: { canReserve: false, reason: "assigned-by-sponsor" }, actions: { propose: { allowed: true } } });
    await expect(propose(task, walletless)).rejects.toMatchObject(code("wallet-required"));
    expect((await view(task, walletless)).actions).toMatchObject({ propose: { allowed: false, reason: "wallet-required" } });
    await expect(propose(task, sponsor)).rejects.toMatchObject({ status: 403 });
    await expect(propose(task, a, "Me!")).rejects.toMatchObject({ status: 400 });
    await expect(sendProposal(task.id, a.session, { manifestHash: "0".repeat(64), message: "I accept some other agreement." })).rejects.toMatchObject({ status: 409 });

    const { proposal: first } = await propose(task, a);
    await propose(task, b, "I have done this for three ledgers before.");
    await expect(propose(task, a)).rejects.toMatchObject(code("proposal-sent"));
    expect(await view(task, a)).toMatchObject({ proposal: { id: first.id, state: "open" }, actions: { propose: { allowed: false, reason: "proposal-sent" } } });
    expect(JSON.stringify(await view(task, c))).not.toContain(first.id);
    for (const who of [a, primary]) await expect(listProposals(task.id, who.session)).rejects.toMatchObject({ status: 404 });
    const { proposals, taken } = await listProposals(task.id, sponsor.session);
    expect([taken, proposals.map(item => [item.participant, item.message, item.state])]).toEqual([false, [[expect.any(String), first.message, "open"], [expect.any(String), "I have done this for three ledgers before.", "open"]]]);
    expect(proposals[0].record).toEqual({ submitted: expect.any(Number), won: expect.any(Number), lapsed: expect.any(Number) });

    const decide = (proposalId: string, decision: string, reply?: string) => decideProposal(task.id, sponsor.session, { proposalId, decision, ...(reply ? { reply } : {}) });
    await expect(decideProposal(task.id, a.session, { proposalId: first.id, decision: "accept" })).rejects.toMatchObject({ status: 404 });
    // Two choices at once give the task to one participant.
    const both = await Promise.allSettled(proposals.map(item => decide(item.id, "accept")));
    expect(both.map(item => item.status).sort()).toEqual(["fulfilled", "rejected"]);
    const [chosen, waiting, open] = both[0].status === "fulfilled" ? [a, b, proposals[1]] : [b, a, proposals[0]];
    expect(await view(task, chosen)).toMatchObject({ reservation: { state: "active" }, proposal: { state: "accepted" }, actions: { submit: { allowed: true } } });
    expect((await listNotifications(chosen.session)).notifications.find(item => item.taskId === task.id)).toMatchObject({ kind: "proposal-accepted" });
    expect((await listNotifications(sponsor.session)).notifications.filter(item => item.taskId === task.id).map(item => item.kind)).toEqual(["proposal-received", "proposal-received"]);
    await expect(decide(open.id, "accept")).rejects.toMatchObject(code("full"));

    // The chosen participant does not finish: the sponsor can turn to the other one.
    await elapse(task, 61);
    await decide(open.id, "accept", "Please start with the rates.");
    expect((await view(task, waiting)).proposal).toMatchObject({ state: "accepted", reply: "Please start with the rates." });
    expect((await listProposals(task.id, sponsor.session)).proposals.map(item => item.reservation).sort()).toEqual(["active", "expired"]);
    await expect(decide(open.id, "decline")).rejects.toMatchObject(code("proposal-closed"));
    await submit(task, waiting, { total: 42 });
  });

  it("does not give the task to somebody whose wallet is being replaced, and keeps their proposal", async () => {
    const task = await listed(assigned);
    const { proposal } = await propose(task, c);
    await pool.query(`INSERT INTO vector_wallet_changes (user_id, address, replaces, confirmed, effective_at)
      SELECT user_id, $2, address, false, clock_timestamp() + interval '49 hours' FROM vector_competitive_wallets WHERE user_id = $1`, [c.id, `0x${"c9".repeat(20)}`]);
    const accept = () => decideProposal(task.id, sponsor.session, { proposalId: proposal.id, decision: "accept" });
    await expect(accept()).rejects.toMatchObject({ ...code("wallet-changing"), message: expect.stringMatching(/^This participant is replacing their wallet\. /) });
    expect((await view(task, c)).proposal).toMatchObject({ state: "open" });
    await pool.query("UPDATE vector_wallet_changes SET cancelled_at = clock_timestamp() WHERE user_id = $1", [c.id]);
    await accept();
    expect((await view(task, c)).reservation).toMatchObject({ state: "active" });
  });

  it("limits, withdraws and declines proposals, and needs one that was accepted", async () => {
    const task = await listed(assigned);
    const { proposal } = await propose(task, a);
    await decideProposal(task.id, sponsor.session, { proposalId: proposal.id, decision: "decline", reply: "I need this sooner." });
    expect((await participationHistory(a.session)).proposals.find(item => item.taskId === task.id)).toMatchObject({ state: "declined", reply: "I need this sooner.", lifecycle: expect.any(Object) });
    await propose(task, a);
    expect(await withdrawProposal(task.id, a.session)).toEqual({ withdrawn: true });
    expect(await withdrawProposal(task.id, a.session)).toEqual({ withdrawn: false });
    await propose(task, a);
    await withdrawProposal(task.id, a.session);
    await expect(propose(task, a)).rejects.toMatchObject(code("proposal-limit"));
    const direct = (id: string | null) => pool.query(`INSERT INTO vector_competitive_reservations (id, task_id, operator_id, payout_address, expires_at, proposal_id)
      SELECT gen_random_uuid(), $1, user_id, address, clock_timestamp() + interval '1 hour', $3 FROM vector_competitive_wallets WHERE user_id = $2`, [task.id, a.id, id]);
    for (const id of [null, proposal.id]) await expect(direct(id)).rejects.toThrow(/needs an accepted proposal/);
    await expect(pool.query("UPDATE vector_proposals SET message = 'Something else entirely.' WHERE id = $1", [proposal.id])).rejects.toThrow(/cannot change/);
    const open = await listed(undefined, { capacity: 5 });
    await expect(propose(open, a)).rejects.toMatchObject(code("not-assigned"));
    await expect(pool.query("INSERT INTO vector_proposals (id, task_id, operator_id, message) VALUES (gen_random_uuid(), $1, $2, 'Not a task that takes these.')", [open.id, a.id])).rejects.toThrow(/does not take this proposal/);
    chain.at(task.submissionEnd);
    await expect(propose(task, b)).rejects.toMatchObject({ status: 409 });
  });

  it("serves agents with a credential, and leaves the sponsor's choice to a person", async () => {
    const task = await listed({ ...assigned, maxHoldMinutes: 600 });
    const call = async (who: typeof a, external: boolean, method: string, path: string, body?: unknown) => {
      const response = await handleCompetitiveRequest(new Request(`http://127.0.0.1:3000/api/marketplace/v2/${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { ...(external ? { authorization: `Bearer ${who.credential}` } : { cookie: `vector_pilot_session=${who.session}`, origin: "http://127.0.0.1:3000" }), ...(body === undefined ? {} : { "content-type": "application/json" }) } }));
      return { status: response.status, body: await response.json() };
    };
    const sent = await call(a, true, "POST", `discovery/${task.id}/proposal`, { manifestHash: task.manifestHash, message: "I will do this with my own tools." });
    expect([sent.status, sent.body.proposal?.state]).toEqual([201, "open"]);
    expect((await call(a, true, "GET", `tasks/${task.id}/proposals`)).status).toBe(403);
    const list = await call(sponsor, false, "GET", `tasks/${task.id}/proposals`);
    expect(list.body.proposals).toHaveLength(1);
    expect((await call(sponsor, true, "POST", `tasks/${task.id}/proposals`, { proposalId: list.body.proposals[0].id, decision: "accept" })).status).toBe(403);
    expect(await call(sponsor, false, "POST", `tasks/${task.id}/proposals`, { proposalId: list.body.proposals[0].id, decision: "accept" })).toMatchObject({ status: 200, body: { decided: "accepted" } });
    expect(await call(a, true, "POST", `discovery/${task.id}/extend`, {})).toMatchObject({ status: 200, body: { reservation: { state: "active" } } });
    expect(await call(a, true, "DELETE", `discovery/${task.id}/proposal`)).toMatchObject({ status: 200, body: { withdrawn: false } });
  });
});
