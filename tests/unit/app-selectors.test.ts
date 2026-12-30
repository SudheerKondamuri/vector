import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  byParticipant,
  classifyCriterionOutcome,
  contestable,
  DEFAULT_DISCOVERY_FILTERS,
  discoveryQueryFor,
  inboxHref,
  mergeUnifiedWorkspaceTasks,
  participantName,
  splitCriteriaByVerificationType,
  truncateHash,
  draftToSave,
  renameCriterion,
  renameDeliverable,
  validateDraftReadiness,
} from "../../lib/app-data/selectors";
import type { AdapterCapability, AgreementDraft, DiscoveryCriterion, ParticipationEntry, ReviewerAppointment, SentProposal, SponsoredTaskSummary } from "../../lib/app-data/types";
import { TERM_LIMITS } from "../../lib/competitive/policies";
import { completeDraft, draftInput } from "../../lib/competitive/validation";

describe("discoveryQueryFor", () => {
  it("sends only the filters that narrow the search, as the server's parameters", () => {
    assert.deepEqual(discoveryQueryFor(DEFAULT_DISCOVERY_FILTERS),
      { q: undefined, mode: undefined, selection: undefined, participation: undefined, open: undefined, sort: "reward", limit: 20, cursor: undefined });
    assert.deepEqual(discoveryQueryFor({ query: "  parser ", mode: "hybrid", selection: "best-measured", participation: "claim", onlyOpenSlots: true, sort: "deadline" }, "o20"),
      { q: "parser", mode: "hybrid", selection: "best-measured", participation: "claim", open: true, sort: "deadline", limit: 20, cursor: "o20" });
  });
});

describe("mergeUnifiedWorkspaceTasks", () => {
  it("merges sponsor, participant, and reviewer records for the same task without duplicates", () => {
    const sponsored: SponsoredTaskSummary[] = [
      {
        id: "t-shared",
        state: "committed",
        title: "Shared Protocol Audit",
        manifestHash: "ab".repeat(32),
        createdAt: "2026-12-01T00:00:00Z",
        submissions: 2,
        proposals: 0,
        lifecycle: {
          phase: "primary-review",
          label: "Independent review",
          terminal: false,
          clock: "chain",
          nextDeadline: "2027-01-01T00:00:00Z",
          schedule: [],
          funded: true,
          resolution: null,
          reward: { atomic: "1000000000", display: "1,000.00 USDC", symbol: "USDC", decimals: 6 },
        },
        actions: { edit: false, commit: false, fund: false, abandon: false, review: true, submissions: true },
      },
    ];
    const participation: ParticipationEntry[] = [
      {
        id: "res-1",
        taskId: "t-shared",
        title: "Shared Protocol Audit",
        manifestHash: "ab".repeat(32),
        payoutAddress: "0x1111111111111111111111111111111111111111",
        createdAt: "2026-12-02T00:00:00Z",
        expiresAt: "2026-12-03T00:00:00Z",
        state: "consumed",
        submissionId: "sub-1",
        revision: 1,
        changesRequested: false,
        verification: "complete",
        escalated: false,
        outcome: null,
        agent: "nightly",
        lifecycle: sponsored[0].lifecycle,
      },
    ];
    const appointments: ReviewerAppointment[] = [
      {
        id: "t-review-only",
        title: "Appointed Review Task",
        manifestHash: "0x1234",
        accepted: false,
        declined: false,
        role: "primary",
        lifecycle: {
          phase: "awaiting-funding",
          label: "Committed, awaiting funding",
          terminal: false,
          clock: "server",
          nextDeadline: "2026-12-20T00:00:00Z",
          schedule: [],
          funded: false,
          resolution: null,
        },
      },
    ];

    const merged = mergeUnifiedWorkspaceTasks({ sponsored, participation, appointments });
    assert.equal(merged.length, 2);
    const shared = merged.find(item => item.taskId === "t-shared");
    assert.ok(shared);
    assert.deepEqual(shared.roles, ["sponsor", "participant"]);
    const reviewOnly = merged.find(item => item.taskId === "t-review-only");
    assert.deepEqual([reviewOnly?.roles, reviewOnly?.href], [["reviewer"], "/workspace?view=task&task=t-review-only"]);
  });
});

describe("classifyCriterionOutcome & splitCriteriaByVerificationType", () => {
  it("never classifies infrastructure execution errors as failed criteria", () => {
    const execErr = classifyCriterionOutcome("execution-error");
    assert.equal(execErr.isInfrastructureError, true);
    assert.notEqual(execErr.category, "fail");

    const unresolved = classifyCriterionOutcome("unresolved");
    assert.equal(unresolved.isInfrastructureError, true);
    assert.notEqual(unresolved.category, "fail");

    const failed = classifyCriterionOutcome("failed");
    assert.equal(failed.isInfrastructureError, false);
    assert.equal(failed.category, "fail");
  });

  it("links every waiting item to where it can be done", () => {
    const href = (action: string) => inboxHref({ taskId: "t 1", action });
    assert.deepEqual(["commit", "fund", "replace-reviewer", "submit", "accept-appointment"].map(href), [...Array(3).fill("/workspace?view=compose&task=t%201"), "/explore?task=t%201", "/workspace?view=task&task=t%201"]);
    const tab = (action: string) => href(action).replace("/workspace?view=task&task=t%201&tab=", "");
    assert.deepEqual(["choose-participant", "judge", "resubmit", "retry-check"].map(tab), ["proposals", "evidence", "evidence", "evidence"]);
    assert.deepEqual(["choose-winner", "answer-challenges", "challenge", "rule", "finalize"].map(tab), Array(5).fill("review"));
    assert.deepEqual(["pay-now", "sign-payment", "sign-settlement", "send-transaction"].map(tab), Array(4).fill("settlement"));
  });

  it("lists proposals until the sponsor's answer", () => {
    const lifecycle = (phase: string) => ({ phase, label: "", terminal: false, nextDeadline: null, resolution: null }) as unknown as ParticipationEntry["lifecycle"];
    const sent = (taskId: string, state: SentProposal["state"], phase = "open"): SentProposal => ({ taskId, title: taskId, manifestHash: "ab".repeat(32), state, reply: null, createdAt: "", lifecycle: lifecycle(phase) });
    const mine = mergeUnifiedWorkspaceTasks({ sponsored: [], appointments: [], participation: [], proposals: [sent("waiting", "open"), sent("no", "declined"), sent("yes", "accepted"), sent("closed", "open", "sponsor-review")] });
    assert.deepEqual(mine.map(item => [item.taskId, item.phaseLabel, item.terminal]), [["waiting", "Proposal sent", false], ["no", "Proposal declined", true]]);
  });

  it("splits automated criteria from human review criteria", () => {
    const criteria: DiscoveryCriterion[] = [
      { id: "c1", description: "Fixture tests pass", deliverable: "patch.diff", method: "node-test@1" },
      { id: "c2", description: "Audit report clarity", deliverable: "patch.diff", method: "sponsor-review@1" },
    ];
    const split = splitCriteriaByVerificationType(criteria, [
      { criterion: "c1", status: "passed", source: "automated" },
      { criterion: "c2", status: "pending-human-review", source: null },
    ]);
    assert.equal(split.automated.length, 1);
    assert.equal(split.human.length, 1);
    assert.equal(split.automated[0].criterion.id, "c1");
    assert.equal(split.human[0].criterion.id, "c2");
  });
});

describe("validateDraftReadiness & formatting", () => {
  it("detects identical reviewers and past deadlines", () => {
    const draft: AgreementDraft = {
      title: "Valid task title",
      objective: "Detailed objective exceeding ten chars.",
      scope: "Strict scope exceeding ten chars.",
      deliverables: [{ name: "report.md", format: "markdown" }],
      criteria: [{ id: "c1", description: "Check report", deliverable: "report.md", method: "sponsor-review@1" }],
      selection: { method: "sponsor-choice" },
      rewardAtomic: "500000000",
      capacity: 3,
      reviewHours: 24,
      challengeHours: 24,
      submissionDeadline: new Date(Date.now() - 60_000).toISOString(),
      primaryReviewerId: "user-1",
      backupReviewerId: "user-1",
    };
    const result = validateDraftReadiness(draft);
    assert.equal(result.ready, false);
    assert.ok(result.issues.includes("Choose two different reviewers."));
    assert.ok(result.issues.some(msg => msg.includes("future")));
  });

  it("refuses the same numbers as the server, before the sponsor commits", () => {
    const refusedByServer = (draft: object) => { try { draftInput(draft); return false; } catch { return true; } };
    for (const [key, [least, most]] of Object.entries(TERM_LIMITS)) for (const value of [least - 1, least, most, most + 1, least + 0.5]) {
      const draft = ["capacity", "reviewHours", "challengeHours"].includes(key) ? { [key]: value } : { participation: { [key]: value } };
      const others: AgreementDraft = { capacity: 1, reviewHours: 1, challengeHours: 1 };
      const about = /participants at once|review window|challenge window|time to submit can|after extending can be|pause before|One account can|submissions per participant/;
      const refusedByPage = validateDraftReadiness({ ...others, ...draft }).issues.some(issue => about.test(issue));
      assert.equal(refusedByPage, refusedByServer(draft), `${key} = ${value}`);
    }
  });

  it("saves an unfinished draft, and an agreement says what it still needs", () => {
    const deliverables = [{ name: "report.md", format: "markdown" as const }];
    const blank: AgreementDraft = { title: "", objective: " ", scope: "", deliverables, criteria: [{ id: "one", description: "", deliverable: "report.md", method: "sponsor-review@1" }],
      selection: { method: "sponsor-choice", rules: "" }, primaryReviewerId: "", backupReviewerId: "", rewardAtomic: "" };
    assert.deepEqual(draftInput(draftToSave(blank)), { deliverables, criteria: [{ id: "one", description: "", deliverable: "report.md", method: "sponsor-review@1" }], selection: { method: "sponsor-choice" } });

    // Changing one's mind about who wins leaves nothing behind that the server would refuse.
    const selection = { rules: "The clearest one.", metric: "words", direction: undefined };
    assert.deepEqual((["first-valid", "sponsor-choice", "best-measured"] as const).map(method => draftInput(draftToSave({ selection: { ...selection, method } })).selection),
      [{ method: "first-valid" }, { method: "sponsor-choice", rules: "The clearest one." }, { method: "best-measured", metric: "words", direction: "min" }]);

    const terms: AgreementDraft = { title: "Report", objective: "Write it.", scope: "One page.", capacity: 2, submissionDeadline: new Date(Date.now() + 3_600_000).toISOString(), reviewHours: 1, challengeHours: 1,
      rewardAtomic: "1", primaryReviewerId: "first-reviewer", backupReviewerId: "second-reviewer", deliverables,
      criteria: [{ id: "length", description: "Long enough.", deliverable: "report.md", method: "document-structure@1", config: { minWords: 10 } }, { id: "style", description: "Reads well.", deliverable: "report.md", method: "sponsor-review@1" }],
      selection: { method: "sponsor-choice", rules: "The clearest one." } };
    const checks = [{ id: "document-structure@1", capabilities: { formats: ["markdown", "text"], metric: "words" } }, { id: "sponsor-review@1", capabilities: { formats: ["markdown"], metric: null } }] as unknown as AdapterCapability[];
    const said = (change: Partial<AgreementDraft>) => {
      let server = "";
      try { completeDraft(draftInput(draftToSave({ ...terms, ...change }))); } catch (error) { server = (error as Error).message; }
      return [server, ...validateDraftReadiness({ ...terms, ...change }, false, false, checks).issues];
    };
    assert.deepEqual(said({}), [""]);
    for (const [change, server, page] of [
      [{ selection: { method: "sponsor-choice", rules: " " } }, /how you will choose/, /how you will choose/],
      [{ selection: { method: "best-measured" } }, /whose result decides/, /whose result decides/],
      [{ selection: { method: "best-measured", metric: "style" } }, /whose result decides/, /whose result decides/],
      [{ criteria: [{ ...terms.criteria![0], description: "" }] }, /Criterion length: say/, /"length" needs a description/],
      [{ objective: "" }, /Complete the brief/, /Describe the objective/],
      [{ deliverables: [{ name: "report.md", format: "json" }] }, /not json/, /"length" cannot check this kind/],
    ] as [Partial<AgreementDraft>, RegExp, RegExp][]) {
      const [refusal, ...issues] = said(change);
      assert.match(refusal, server);
      assert.equal(issues.length, 1, issues.join(" "));
      assert.match(issues[0], page);
    }
    assert.deepEqual(said({ selection: { method: "best-measured", metric: "length" } }), [""]);
  });

  it("takes along what refers to a renamed deliverable or criterion, unless two have the same name", () => {
    const criterion = (id: string, deliverable: string) => ({ id, description: "", deliverable, method: "sponsor-review@1" as const });
    const draft: AgreementDraft = { deliverables: [{ name: "a.md", format: "markdown" }, { name: "b.md", format: "markdown" }],
      criteria: [criterion("one", "a.md"), criterion("two", "b.md")], selection: { method: "best-measured", metric: "one" } };
    const about = (next: AgreementDraft) => next.criteria!.map(item => item.deliverable);
    const typed = (next: AgreementDraft, ...names: string[]) => names.reduce((state, name) => renameDeliverable(state, 0, name), next);
    assert.deepEqual(about(typed(draft, "a.m", "a", "", "n", "notes.md")), ["notes.md", "b.md"]);
    // On the way, the name was the same as the other one's. The first criterion must not end up with the second deliverable.
    const passed = typed(draft, "b.md", "b.md.txt");
    assert.deepEqual([about(passed), passed.deliverables!.map(item => item.name)], [["a.md", "b.md"], ["b.md.txt", "b.md"]]);
    assert.equal(validateDraftReadiness(passed).issues.filter(item => item.includes('criterion "one" is about')).length, 1);
    assert.equal(renameCriterion(draft, 0, "speed").selection!.metric, "speed");
    assert.equal(renameCriterion(draft, 1, "speed").selection!.metric, "one");
    assert.equal(renameCriterion(renameCriterion(draft, 1, "one"), 1, "ones").selection!.metric, "one");
  });

  it("lets a sponsor go without reviewers only where automatic checks decide and an attestor exists", () => {
    const draft: AgreementDraft = {
      criteria: [{ id: "shape", description: "An array", deliverable: "result.json", method: "json-schema@1", config: { schema: { type: "array" } } }],
      selection: { method: "first-valid" },
    };
    const reviewers = (terms: AgreementDraft, attested: boolean) => validateDraftReadiness(terms, false, attested).issues.filter(item => item.includes("reviewer"));
    assert.deepEqual(reviewers(draft, true), []);
    assert.deepEqual(reviewers(draft, false), ["Choose two reviewers."]);
    assert.deepEqual(reviewers({ ...draft, selection: { method: "sponsor-choice" } }, true), ["Choose two reviewers."]);
    assert.deepEqual(reviewers({ ...draft, criteria: [{ ...draft.criteria![0], method: "sponsor-review@1", config: undefined }] }, true), ["Choose two reviewers."]);
    assert.deepEqual(reviewers({ ...draft, primaryReviewerId: "user-1" }, true), ["Choose a second reviewer, or none."]);
    assert.deepEqual(reviewers({ ...draft, primaryReviewerId: "user-1", backupReviewerId: "user-2" }, true), []);
  });

  it("truncates long hashes and formats CLI replay command", () => {
    assert.equal(truncateHash("0x1234567890abcdef1234567890abcdef", 8, 4), "0x123456…cdef");
  });
});

describe("participantName", () => {
  it("numbers participants by their first submission, whatever they send afterwards", () => {
    const at = (hour: number) => `2026-12-25T0${hour}:00:00.000Z`;
    const review = { candidates: [{ id: "late", at: at(2) }, { id: "again", at: at(3) }], ownSubmission: null as string | null,
      revisions: { again: [{ id: "first", createdAt: at(1) }, { id: "again", createdAt: at(3) }] } } as unknown as Parameters<typeof participantName>[0];
    assert.deepEqual(byParticipant(review).map(item => item.id), ["again", "late"]);
    assert.deepEqual(["again", "first", "late"].map(id => participantName(review, id)), ["Participant 1", "Participant 1", "Participant 2"]);
    assert.equal(participantName({ ...review, ownSubmission: "late" }, "late"), "Your submission");
    assert.equal(participantName(review, "01234567-89ab"), "Submission 01234567");
  });
});

describe("contestable", () => {
  const criteria = [{ id: "shape", method: "json-schema@1", description: "Has the form." }, { id: "clear", method: "sponsor-review@1", description: "Is clear." }] as DiscoveryCriterion[];
  const outcomes = (shape: string, clear: string) => [{ criterion: "shape", status: shape }, { criterion: "clear", status: clear }];
  const view = (over: object) => ({ ownSubmission: "me", criteria, reviewed: true, disputes: [], corrections: [], selection: { method: "sponsor-choice" }, current: { winner: "other" },
    candidates: [{ id: "me", outcomes: outcomes("passed", "failed") }], ...over }) as unknown as Parameters<typeof contestable>[0];
  const keys = (over: object = {}) => contestable(view(over)).map(item => item.key);

  it("offers what the server accepts: own results that did not pass, and what a person decided for the leader", () => {
    assert.deepEqual(contestable(view({})).map(({ text, criterion, target }) => ({ text, criterion, target })), [
      { text: "Not met: Is clear.", criterion: "clear", target: undefined },
      { text: "Chosen as the winner", criterion: undefined, target: undefined },
      { text: "Met: Is clear.", criterion: undefined, target: { submissionId: "other", criterion: "clear" } }]);
    // The winner of a measured or timed competition follows from the results, so nobody can contest the choice itself.
    assert.deepEqual(keys({ selection: { method: "first-valid" } }), ["own/clear", "leader/clear"]);
    assert.deepEqual(keys({ current: { winner: "me" }, candidates: [{ id: "me", outcomes: outcomes("passed", "passed") }] }), []);
    assert.deepEqual(keys({ current: { winner: null }, candidates: [{ id: "me", outcomes: outcomes("unresolved", "passed") }] }), ["own/shape"]);
    assert.deepEqual(keys({ ownSubmission: null }), []);
  });

  it("leaves out what is contested already, and without reviewers everything but one repetition of an automatic check", () => {
    assert.deepEqual(keys({ disputes: [{ kind: "rejection", criterion: "clear" }, { kind: "selection" }] }), ["leader/clear"]);
    assert.deepEqual(keys({ disputes: [{ kind: "eligibility", targetCriterion: "clear" }] }), ["own/clear", "choice"]);
    const alone = { reviewed: false, candidates: [{ id: "me", outcomes: outcomes("failed", "failed") }] };
    assert.deepEqual(keys(alone), ["own/shape"]);
    assert.deepEqual(keys({ ...alone, corrections: [{ basis: "contested-result" }] }), []);
  });
});
