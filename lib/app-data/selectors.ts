import { settlementLane, TERM_LIMITS } from "../competitive/policies.ts";
import type {
  AgreementDraft,
  CriterionOutcomeStatus,
  CriterionOutcomeView,
  DiscoveryCriterion,
  DiscoveryQuery,
  ParticipationEntry,
  ParticipationMode,
  ReviewerAppointment,
  SentProposal,
  SponsoredTaskSummary,
  UnifiedWorkspaceTask,
  CandidateView,
  ReviewView,
} from "./types";

export interface DiscoveryFilters {
  query: string;
  mode: "all" | "automatic" | "sponsor-reviewed" | "hybrid";
  selection: "all" | "sponsor-choice" | "first-valid" | "best-measured";
  participation: "all" | ParticipationMode;
  onlyOpenSlots: boolean;
  sort: "newest" | "reward" | "deadline";
}

export const DEFAULT_DISCOVERY_FILTERS: DiscoveryFilters = {
  query: "",
  mode: "all",
  selection: "all",
  participation: "all",
  onlyOpenSlots: false,
  sort: "reward",
};

/** Discovery filters as the server's search parameters (search, filtering and sorting happen in the API). */
export function discoveryQueryFor(filters: DiscoveryFilters, cursor?: string): DiscoveryQuery {
  return {
    q: filters.query.trim() || undefined,
    mode: filters.mode === "all" ? undefined : filters.mode,
    selection: filters.selection === "all" ? undefined : filters.selection,
    participation: filters.participation === "all" ? undefined : filters.participation,
    open: filters.onlyOpenSlots || undefined,
    sort: filters.sort,
    limit: 20,
    cursor,
  };
}

export function mergeUnifiedWorkspaceTasks(input: {
  sponsored: SponsoredTaskSummary[];
  participation: ParticipationEntry[];
  proposals?: SentProposal[];
  appointments: ReviewerAppointment[];
}): UnifiedWorkspaceTask[] {
  const byId = new Map<string, UnifiedWorkspaceTask>();

  const sponsorActionFor = (task: SponsoredTaskSummary): string | null => {
    if (task.state === "draft") return "Finish draft & commit";
    if (task.actions.fund && task.lifecycle.phase === "awaiting-funding") return "Fund escrow";
    if (task.lifecycle.phase === "funding-unconfirmed") return "Confirming escrow deposit";
    if (task.proposals > 0) return task.proposals === 1 ? "Answer a proposal" : `Choose from ${task.proposals} proposals`;
    if (task.lifecycle.phase === "sponsor-review") return "Review the submissions";
    if (task.lifecycle.phase === "challenge") return "Answer challenges";
    if (["primary-review", "backup-review", "recovery-review"].includes(task.lifecycle.phase)) return "Respond in review";
    if (task.lifecycle.phase === "resolution-overdue") return "Refund available";
    if (task.lifecycle.phase === "resolved") return "See the payment";
    return null;
  };

  for (const task of input.sponsored) {
    byId.set(task.id, {
      taskId: task.id,
      title: task.title || "Untitled draft",
      roles: ["sponsor"],
      phase: task.lifecycle.phase,
      phaseLabel: task.lifecycle.label,
      terminal: task.lifecycle.terminal,
      rewardDisplay: task.lifecycle.reward?.display ?? "—",
      nextDeadline: task.lifecycle.nextDeadline,
      submissionsCount: task.submissions,
      actionNeeded: sponsorActionFor(task),
      href:
        task.state === "draft" ||
        task.lifecycle.phase === "awaiting-funding" ||
        task.lifecycle.phase === "funding-unconfirmed" ||
        task.lifecycle.phase === "funding-lapsed"
          ? `/workspace?view=compose&task=${encodeURIComponent(task.id)}`
          : `/workspace?view=task&task=${encodeURIComponent(task.id)}`,
      state: task.state,
    });
  }

  for (const entry of input.participation) {
    const existing = byId.get(entry.taskId);
    const participantAction =
      entry.state === "active" && !entry.submissionId
        ? "Submit artifacts"
        : entry.changesRequested && entry.lifecycle.phase === "open"
          ? "Make the requested changes"
        : entry.verification === "unresolved"
          ? "Retry or inspect error"
          : entry.lifecycle.phase === "challenge"
            ? "Review provisional outcome"
            : entry.lifecycle.phase === "resolved" && entry.outcome === "won"
              ? "Execute payout"
              : null;

    if (existing) {
      if (!existing.roles.includes("participant")) existing.roles.push("participant");
      existing.outcome = entry.outcome;
      existing.verificationStatus = entry.verification;
      if (!existing.actionNeeded && participantAction) existing.actionNeeded = participantAction;
    } else {
      byId.set(entry.taskId, {
        taskId: entry.taskId,
        title: entry.title,
        roles: ["participant"],
        phase: entry.lifecycle.phase,
        phaseLabel: entry.lifecycle.label,
        terminal: entry.lifecycle.terminal,
        rewardDisplay: entry.lifecycle.reward?.display ?? "—",
        nextDeadline: entry.lifecycle.nextDeadline,
        submissionsCount: null,
        actionNeeded: participantAction,
        href:
          entry.state === "active" && !entry.submissionId
            ? `/explore?task=${encodeURIComponent(entry.taskId)}`
            : `/workspace?view=task&task=${encodeURIComponent(entry.taskId)}`,
        outcome: entry.outcome,
        verificationStatus: entry.verification,
      });
    }
  }

  // A proposal matters until the sponsor's answer turns it into a reservation.
  for (const item of input.proposals ?? []) {
    if (byId.has(item.taskId) || item.state === "accepted" || (item.lifecycle.phase !== "open" && item.state === "open")) continue;
    byId.set(item.taskId, {
      taskId: item.taskId, title: item.title, roles: ["participant"], phase: item.lifecycle.phase, phaseLabel: item.state === "open" ? "Proposal sent" : "Proposal declined", terminal: item.state === "declined" || item.lifecycle.terminal,
      rewardDisplay: item.lifecycle.reward?.display ?? "—", nextDeadline: item.lifecycle.nextDeadline, submissionsCount: null, actionNeeded: null, href: `/explore?task=${encodeURIComponent(item.taskId)}`,
    });
  }

  for (const appt of input.appointments) {
    const existing = byId.get(appt.id);
    const reviewerAction = !appt.accepted
      ? "Review & accept appointment"
      : ["primary-review", "backup-review", "recovery-review"].includes(appt.lifecycle.phase)
        ? "Decide what is open"
        : appt.lifecycle.phase === "resolved"
          ? "Check and sign the outcome"
          : null;

    if (existing) {
      if (!existing.roles.includes("reviewer")) existing.roles.push("reviewer");
      existing.appointmentAccepted = appt.accepted;
      existing.reviewerRole = appt.role;
      if (reviewerAction) existing.actionNeeded = reviewerAction;
    } else {
      byId.set(appt.id, {
        taskId: appt.id,
        title: appt.title,
        roles: ["reviewer"],
        phase: appt.lifecycle.phase,
        phaseLabel: appt.lifecycle.label,
        terminal: appt.lifecycle.terminal,
        rewardDisplay: appt.lifecycle.reward?.display ?? "—",
        nextDeadline: appt.lifecycle.nextDeadline,
        submissionsCount: null,
        actionNeeded: reviewerAction,
        href: !appt.accepted
          ? `/workspace?view=profile&appointment=${encodeURIComponent(appt.id)}`
          : `/workspace?view=task&task=${encodeURIComponent(appt.id)}`,
        appointmentAccepted: appt.accepted,
        reviewerRole: appt.role,
      });
    }
  }

  const urgency = (item: UnifiedWorkspaceTask): number => {
    if (item.terminal) return 3;
    if (item.actionNeeded) return 0;
    return 1;
  };

  return Array.from(byId.values()).sort((a, b) => {
    const rank = urgency(a) - urgency(b);
    if (rank !== 0) return rank;
    if (a.nextDeadline && b.nextDeadline) return Date.parse(a.nextDeadline) - Date.parse(b.nextDeadline);
    if (a.nextDeadline) return -1;
    if (b.nextDeadline) return 1;
    return a.title.localeCompare(b.title);
  });
}

/** Participants stay unnamed while their work is judged: they are numbered by their first submission, so another submission changes no number. */
export function participantName(review: Pick<ReviewView, "candidates" | "ownSubmission" | "revisions">, submissionId: string) {
  const entry = review.candidates.find(item => item.id === submissionId || review.revisions[item.id]?.some(earlier => earlier.id === submissionId));
  if (!entry) return `Submission ${submissionId.slice(0, 8)}`;
  if (entry.id === review.ownSubmission) return "Your submission";
  const started = (item: CandidateView) => Date.parse(review.revisions[item.id]?.[0]?.createdAt ?? item.at);
  return `Participant ${[...review.candidates].sort((x, y) => started(x) - started(y)).indexOf(entry) + 1}`;
}

export function classifyCriterionOutcome(status: CriterionOutcomeStatus): {
  category: "pass" | "fail" | "infra-error" | "pending";
  label: string;
  isInfrastructureError: boolean;
} {
  switch (status) {
    case "passed":
      return { category: "pass", label: "Passed", isInfrastructureError: false };
    case "failed":
      return { category: "fail", label: "Failed", isInfrastructureError: false };
    case "execution-error":
      return { category: "infra-error", label: "Execution error", isInfrastructureError: true };
    case "unresolved":
      return { category: "infra-error", label: "Unresolved (infra)", isInfrastructureError: true };
    case "inconclusive":
      return { category: "pending", label: "Inconclusive", isInfrastructureError: false };
    case "re-executing":
      return { category: "pending", label: "Re-executing", isInfrastructureError: false };
    case "pending-human-review":
      return { category: "pending", label: "Awaiting human review", isInfrastructureError: false };
    case "not-evaluated":
    default:
      return { category: "pending", label: "Not evaluated", isInfrastructureError: false };
  }
}

export function splitCriteriaByVerificationType(
  criteria: DiscoveryCriterion[],
  outcomes: CriterionOutcomeView[],
): {
  automated: Array<{ criterion: DiscoveryCriterion; outcome: CriterionOutcomeView | null }>;
  human: Array<{ criterion: DiscoveryCriterion; outcome: CriterionOutcomeView | null }>;
} {
  const byId = new Map(outcomes.map(item => [item.criterion, item]));
  const automated: Array<{ criterion: DiscoveryCriterion; outcome: CriterionOutcomeView | null }> = [];
  const human: Array<{ criterion: DiscoveryCriterion; outcome: CriterionOutcomeView | null }> = [];
  for (const criterion of criteria) {
    const entry = { criterion, outcome: byId.get(criterion.id) ?? null };
    if (criterion.method === "sponsor-review@1") {
      human.push(entry);
    } else {
      automated.push(entry);
    }
  }
  return { automated, human };
}

/** `attested`: the deployment has an attestor, so a task that automatic checks decide can do without reviewers. */
export function validateDraftReadiness(draft: AgreementDraft, hasRepository = false, attested = false): { ready: boolean; issues: string[] } {
  const issues: string[] = [];
  if (!draft.title?.trim() || draft.title.trim().length < 4) issues.push("Add a clear task title (at least 4 characters).");
  if (!draft.objective?.trim() || draft.objective.trim().length < 10) issues.push("Describe the objective clearly.");
  if (!draft.scope?.trim() || draft.scope.trim().length < 10) issues.push("Define explicit scope boundaries.");
  if (!draft.deliverables?.length) issues.push("Add at least one deliverable file.");
  const deliverableNames = new Set((draft.deliverables ?? []).map(d => d.name.trim()).filter(Boolean));
  if (deliverableNames.size !== (draft.deliverables ?? []).length) {
    issues.push("Deliverable filenames must be unique and non-empty.");
  }
  if (!draft.criteria?.length) issues.push("Add at least one acceptance criterion.");
  for (const criterion of draft.criteria ?? []) {
    if (!criterion.id.trim()) issues.push("Every criterion needs a unique identifier.");
    if (!criterion.description.trim()) issues.push(`Criterion "${criterion.id || "unnamed"}" needs a description.`);
    if (!deliverableNames.has(criterion.deliverable)) {
      issues.push(`Criterion "${criterion.id || "unnamed"}" references unknown deliverable "${criterion.deliverable}".`);
    }
  }
  for (const { name } of draft.deliverables ?? []) {
    if (name.trim() && !(draft.criteria ?? []).some(criterion => criterion.deliverable === name)) issues.push(`Say how "${name}" is checked: no criterion covers it.`);
  }
  if (draft.deliverables?.some(item => item.format === "change-set") && !hasRepository) issues.push("Attach the repository that participants should change, under Materials.");
  if (draft.work?.access === "participants" && !draft.work.summary?.trim()) issues.push("Describe the materials for people who have not reserved a slot, or let everyone read them.");
  if (!draft.selection?.method) issues.push("Choose a winner selection method.");
  if (draft.selection?.method === "best-measured" && !draft.selection.metric?.trim()) {
    issues.push("Best-measured selection requires a metric name.");
  }
  if (!draft.rewardAtomic || !/^\d+$/.test(draft.rewardAtomic) || BigInt(draft.rewardAtomic) <= BigInt(0)) {
    issues.push("Enter a positive escrow reward amount.");
  }
  const outside = (key: keyof typeof TERM_LIMITS, value: number | undefined) => value !== undefined && !(Number.isInteger(value) && value >= TERM_LIMITS[key][0] && value <= TERM_LIMITS[key][1]);
  if (!draft.capacity || outside("capacity", draft.capacity)) issues.push("Allow 1 to 1,000 participants at once.");
  const { mode = "open", reservationMinutes, maxHoldMinutes, maxReservationsPerAccount, cooldownMinutes, maxRevisions } = draft.participation ?? {};
  if (mode !== "open" && !reservationMinutes) issues.push("Say how long the participant has to submit.");
  if (mode === "claim" && !maxReservationsPerAccount) issues.push("Say how often one account may claim the task.");
  if (outside("reservationMinutes", reservationMinutes)) issues.push("The time to submit can be 5 minutes to 7 days.");
  if (outside("maxHoldMinutes", maxHoldMinutes)) issues.push("The time after extending can be up to 30 days.");
  if (outside("cooldownMinutes", cooldownMinutes)) issues.push("The pause before trying again can be up to 1 day.");
  if (outside("maxReservationsPerAccount", maxReservationsPerAccount)) issues.push("One account can be allowed 1 to 1,000 attempts.");
  if (outside("maxRevisions", maxRevisions)) issues.push("Allow 1 to 10 submissions per participant.");
  if (maxHoldMinutes && maxHoldMinutes < (reservationMinutes ?? 30)) issues.push("The time after extending cannot be shorter than the time to submit.");
  if (!draft.reviewHours || outside("reviewHours", draft.reviewHours)) issues.push("The review window can be 1 to 720 hours.");
  if (!draft.challengeHours || outside("challengeHours", draft.challengeHours)) issues.push("The challenge window can be 1 to 720 hours.");
  const { primaryReviewerId: primary, backupReviewerId: backup } = draft;
  // The server enforces the same rule when the agreement is committed.
  const optional = attested && settlementLane(draft as Parameters<typeof settlementLane>[0]) === "objective";
  if (primary && primary === backup) issues.push("Choose two different reviewers.");
  else if (!optional && !(primary && backup)) issues.push("Choose two reviewers.");
  else if (Boolean(primary) !== Boolean(backup)) issues.push("Choose a second reviewer, or none.");
  const deadlineMs = draft.submissionDeadline ? Date.parse(draft.submissionDeadline) : NaN;
  if (!Number.isFinite(deadlineMs) || deadlineMs <= Date.now()) {
    issues.push("Submission deadline must be in the future.");
  }
  return { ready: issues.length === 0, issues };
}

export function formatRelativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return "—";
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) return "—";
  const diff = target - nowMs;
  const abs = Math.abs(diff);
  const mins = Math.floor(abs / 60_000);
  const hours = Math.floor(abs / 3_600_000);
  const days = Math.floor(abs / 86_400_000);
  const text =
    days >= 2
      ? `${days}d`
      : hours >= 1
        ? `${hours}h ${Math.floor((abs % 3_600_000) / 60_000)}m`
        : `${Math.max(1, mins)}m`;
  return diff >= 0 ? `${text} left` : `${text} ago`;
}

export function formatShortTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function truncateHash(hash: string | null | undefined, leading = 10, trailing = 6): string {
  if (!hash) return "—";
  if (hash.length <= leading + trailing + 2) return hash;
  return `${hash.slice(0, leading)}…${hash.slice(-trailing)}`;
}

