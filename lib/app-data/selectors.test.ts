import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildReplayCommand,
  classifyCriterionOutcome,
  DEFAULT_DISCOVERY_FILTERS,
  extractDiscoveryDomains,
  filterAndSortDiscoveryTasks,
  mergeUnifiedWorkspaceTasks,
  splitCriteriaByVerificationType,
  truncateHash,
  validateDraftReadiness,
} from "./selectors";
import type { AgreementDraft, DiscoveryTask, ParticipationEntry, ReviewerAppointment, SponsoredTaskSummary } from "./types";

const sampleTask = (overrides: Partial<DiscoveryTask>): DiscoveryTask => ({
  id: "task-1",
  title: "Deterministic JSON parser repair",
  objective: "Fix edge-case parsing bugs and pass the committed fixture suite.",
  scope: "Modify parser only.",
  domain: "Systems",
  deliverables: [{ name: "patch.diff", format: "unified-diff" }],
  criteria: [
    { id: "c1", description: "Fixture tests pass", deliverable: "patch.diff", method: "node-test@1" },
    { id: "c2", description: "Audit report clarity", deliverable: "patch.diff", method: "sponsor-review@1" },
  ],
  selection: { method: "first-valid" },
  capacity: 5,
  availableSlots: 3,
  submissionDeadline: new Date(Date.now() + 86_400_000).toISOString(),
  rewardAtomic: "1500000000",
  reward: { atomic: "1500000000", display: "1,500.00 USDC", symbol: "USDC", decimals: 6 },
  schedule: [],
  mode: "hybrid",
  chainId: 84532,
  tokenAddress: "0x0000000000000000000000000000000000000001",
  manifestHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  status: "funded",
  policies: null,
  ...overrides,
});

describe("filterAndSortDiscoveryTasks", () => {
  const tasks = [
    sampleTask({ id: "t1", title: "Alpha Benchmark", domain: "Systems", mode: "automatic", availableSlots: 0, rewardAtomic: "500000000", submissionDeadline: "2027-01-10T00:00:00Z" }),
    sampleTask({ id: "t2", title: "Beta Verification", domain: "Security", mode: "hybrid", availableSlots: 4, rewardAtomic: "2500000000", submissionDeadline: "2027-01-05T00:00:00Z" }),
    sampleTask({ id: "t3", title: "Gamma Synthesis", domain: "Data", mode: "sponsor-reviewed", availableSlots: 2, rewardAtomic: "1200000000", submissionDeadline: "2027-01-02T00:00:00Z" }),
  ];

  it("sorts by descending atomic reward using BigInt", () => {
    const out = filterAndSortDiscoveryTasks(tasks, DEFAULT_DISCOVERY_FILTERS);
    assert.deepEqual(out.map(t => t.id), ["t2", "t3", "t1"]);
  });

  it("filters by open slots, mode, and query text", () => {
    const out = filterAndSortDiscoveryTasks(tasks, {
      ...DEFAULT_DISCOVERY_FILTERS,
      onlyOpenSlots: true,
      mode: "hybrid",
      query: "security",
    });
    assert.deepEqual(out.map(t => t.id), ["t2"]);
  });

  it("extracts sorted unique domains", () => {
    assert.deepEqual(extractDiscoveryDomains(tasks), ["Data", "Security", "Systems"]);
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
        verification: "complete",
        escalated: false,
        outcome: null,
        lifecycle: sponsored[0].lifecycle,
      },
    ];
    const appointments: ReviewerAppointment[] = [
      {
        id: "t-review-only",
        title: "Appointed Review Task",
        manifestHash: "0x1234",
        accepted: false,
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
    assert.equal(reviewOnly?.actionNeeded, "Review & accept appointment");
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

  it("splits automated criteria from human review criteria", () => {
    const task = sampleTask({});
    const split = splitCriteriaByVerificationType(task.criteria, [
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
    assert.ok(result.issues.some(msg => msg.includes("two distinct")));
    assert.ok(result.issues.some(msg => msg.includes("future")));
  });

  it("truncates long hashes and formats CLI replay command", () => {
    assert.equal(truncateHash("0x1234567890abcdef1234567890abcdef", 8, 4), "0x123456…cdef");
    assert.ok(buildReplayCommand("sub-12345678", "https://vector.example").includes("cli/vector.ts evidence sub-12345678"));
  });
});
