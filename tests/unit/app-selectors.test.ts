import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  classifyCriterionOutcome,
  DEFAULT_DISCOVERY_FILTERS,
  discoveryQueryFor,
  inboxHref,
  mergeUnifiedWorkspaceTasks,
  splitCriteriaByVerificationType,
  truncateHash,
  validateDraftReadiness,
} from "../../lib/app-data/selectors";
import type { AgreementDraft, DiscoveryCriterion, ParticipationEntry, ReviewerAppointment, SentProposal, SponsoredTaskSummary } from "../../lib/app-data/types";
import { TERM_LIMITS } from "../../lib/competitive/policies";
import { draftInput } from "../../lib/competitive/validation";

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
    const sent = (taskId: string, state: SentProposal["state"], phase = "open"): SentProposal => ({ taskId, title: taskId, state, reply: null, createdAt: "", lifecycle: lifecycle(phase) });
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
