import { settlementLane, TERM_LIMITS } from "../competitive/policies.ts";
import type {
  AdapterCapability,
  AgreementDraft,
  CriterionOutcomeStatus,
  CriterionOutcomeView,
  DiscoveryCriterion,
  DiscoveryQuery,
  InboxItem,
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

/** The page, and there the tab, where an item of the inbox can be done. */
export function inboxHref({ taskId, action }: Pick<InboxItem, "taskId" | "action">): string {
  const id = encodeURIComponent(taskId);
  if (["commit", "fund", "abandon", "replace-reviewer"].includes(action)) return `/workspace?view=compose&task=${id}`;
  if (action === "submit") return `/explore?task=${id}`;
  if (action === "accept-appointment") return `/workspace?view=task&task=${id}`;
  const tab = action === "choose-participant" ? "proposals" : ["judge", "resubmit", "retry-check"].includes(action) ? "evidence"
    : ["pay-now", "sign-payment", "sign-settlement", "send-transaction"].includes(action) ? "settlement" : "review";
  return `/workspace?view=task&task=${id}&tab=${tab}`;
}

export function mergeUnifiedWorkspaceTasks(input: {
  sponsored: SponsoredTaskSummary[];
  participation: ParticipationEntry[];
  proposals?: SentProposal[];
  appointments: ReviewerAppointment[];
}): UnifiedWorkspaceTask[] {
  const byId = new Map<string, UnifiedWorkspaceTask>();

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
    if (existing) {
      if (!existing.roles.includes("participant")) existing.roles.push("participant");
      existing.outcome = entry.outcome;
      existing.verificationStatus = entry.verification;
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
        href:
          entry.state === "active" && !entry.submissionId
            ? `/explore?task=${encodeURIComponent(entry.taskId)}`
            : `/workspace?view=task&task=${encodeURIComponent(entry.taskId)}`,
        outcome: entry.outcome,
        agent: entry.agent,
        verificationStatus: entry.verification,
      });
    }
  }

  // A proposal matters until the sponsor's answer turns it into a reservation.
  for (const item of input.proposals ?? []) {
    if (byId.has(item.taskId) || item.state === "accepted" || (item.lifecycle.phase !== "open" && item.state === "open")) continue;
    byId.set(item.taskId, {
      taskId: item.taskId, title: item.title, roles: ["participant"], phase: item.lifecycle.phase, phaseLabel: item.state === "open" ? "Proposal sent" : "Proposal declined", terminal: item.state === "declined" || item.lifecycle.terminal,
      rewardDisplay: item.lifecycle.reward?.display ?? "—", nextDeadline: item.lifecycle.nextDeadline, submissionsCount: null, href: `/explore?task=${encodeURIComponent(item.taskId)}`,
    });
  }

  for (const appt of input.appointments) {
    const existing = byId.get(appt.id);
    if (existing) {
      if (!existing.roles.includes("reviewer")) existing.roles.push("reviewer");
      existing.appointmentAccepted = appt.accepted;
      existing.reviewerRole = appt.role;
    } else {
      byId.set(appt.id, {
        taskId: appt.id,
        title: appt.title,
        roles: ["reviewer"],
        phase: appt.lifecycle.phase,
        phaseLabel: appt.declined && ["awaiting-funding", "funding-lapsed"].includes(appt.lifecycle.phase) ? "You declined" : appt.lifecycle.label,
        terminal: appt.lifecycle.terminal,
        rewardDisplay: appt.lifecycle.reward?.display ?? "—",
        nextDeadline: appt.lifecycle.nextDeadline,
        submissionsCount: null,
        href: `/workspace?view=task&task=${encodeURIComponent(appt.id)}`,
        appointmentAccepted: appt.accepted,
        reviewerRole: appt.role,
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.terminal !== b.terminal) return a.terminal ? 1 : -1;
    if (a.nextDeadline && b.nextDeadline) return Date.parse(a.nextDeadline) - Date.parse(b.nextDeadline);
    if (a.nextDeadline) return -1;
    if (b.nextDeadline) return 1;
    return a.title.localeCompare(b.title);
  });
}

/** Whoever submitted first comes first. Another submission of somebody changes nothing about that. */
type Revised = Record<string, { id: string; createdAt: string }[]>;
export function byParticipant<Entry extends { id: string; at: string }>({ candidates, revisions }: { candidates: Entry[]; revisions: Revised }) {
  const started = (item: Entry) => Date.parse(revisions[item.id]?.[0]?.createdAt ?? item.at);
  return [...candidates].sort((x, y) => started(x) - started(y));
}

/** Participants stay unnamed while their work is judged, so they are numbered. */
export function participantName(review: { candidates: { id: string; at: string }[]; ownSubmission: string | null; revisions: Revised }, submissionId: string) {
  const entry = review.candidates.find(item => item.id === submissionId || review.revisions[item.id]?.some(earlier => earlier.id === submissionId));
  if (!entry) return `Submission ${submissionId.slice(0, 8)}`;
  if (entry.id === review.ownSubmission) return "Your submission";
  return `Participant ${byParticipant(review).indexOf(entry) + 1}`;
}

/** Something a participant can contest: their own result, or what a person decided in favour of the submission that is ahead. */
export interface Contestable { key: string; about: "own" | "leader"; text: string; criterion?: string; target?: { submissionId: string; criterion: string } }

/** What the viewer, a participant, can still contest with a chance to be right. The server decides by the same rules. */
export function contestable({ candidates, ownSubmission, criteria, current, selection, disputes, corrections, reviewed }: Pick<ReviewView, "candidates" | "ownSubmission" | "criteria" | "current" | "selection" | "disputes" | "corrections" | "reviewed">): Contestable[] {
  const own = candidates.find(item => item.id === ownSubmission);
  if (!own) return [];
  const human = (id: string) => criteria.find(item => item.id === id)?.method === "sponsor-review@1";
  const text = (id: string) => criteria.find(item => item.id === id)?.description || id;
  // Without reviewers only an automatic check can be repeated, and only once.
  const rejected = own.outcomes.filter(item => item.status !== "passed" && (reviewed || (!human(item.criterion) && !corrections.length)))
    .map(({ criterion, status }): Contestable => ({ key: `own/${criterion}`, about: "own", text: `${status === "failed" ? "Not met" : "No result"}: ${text(criterion)}`, criterion }));
  const leader = reviewed && current?.winner !== own.id ? current?.winner : null;
  const accepted = !leader ? [] : [
    // A winner that follows from the rules changes only with the results behind it.
    ...(selection.method === "sponsor-choice" ? [{ key: "choice", about: "leader" as const, text: "Chosen as the winner" }] : []),
    ...criteria.filter(item => human(item.id)).map(({ id }): Contestable => ({ key: `leader/${id}`, about: "leader", text: `Met: ${text(id)}`, target: { submissionId: leader, criterion: id } })),
  ];
  const done = new Set(disputes.map(item => item.kind === "rejection" ? `own/${item.criterion}` : item.kind === "selection" ? "choice" : `leader/${item.targetCriterion}`));
  return [...rejected, ...accepted].filter(item => !done.has(item.key));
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
      return { category: "infra-error", label: "Could not finish", isInfrastructureError: true };
    case "unresolved":
      return { category: "infra-error", label: "No result", isInfrastructureError: true };
    case "inconclusive":
      return { category: "pending", label: "Inconclusive", isInfrastructureError: false };
    case "re-executing":
      return { category: "pending", label: "Running again", isInfrastructureError: false };
    case "pending-human-review":
      return { category: "pending", label: "Waits for a decision", isInfrastructureError: false };
    case "not-evaluated":
    default:
      return { category: "pending", label: "Not checked yet", isInfrastructureError: false };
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

/** What to send when a draft is saved: not what is still to be chosen, and only the terms that its way to select a winner has. */
export function draftToSave({ selection, ...draft }: AgreementDraft): AgreementDraft {
  const saved: AgreementDraft = { ...draft };
  for (const key of ["primaryReviewerId", "backupReviewerId", "rewardAtomic"] as const) if (!saved[key]) delete saved[key];
  if (selection?.method === "sponsor-choice") saved.selection = { method: selection.method, rules: selection.rules };
  else if (selection?.method === "best-measured") saved.selection = { method: selection.method, metric: selection.metric, direction: selection.direction ?? "min" };
  else if (selection) saved.selection = { method: selection.method };
  return saved;
}

/** Renames a deliverable, and with it what the criteria refer to. While its name equals another one, it is not clear which of them a criterion means. */
export function renameDeliverable(draft: AgreementDraft, index: number, name: string): AgreementDraft {
  const { deliverables = [], criteria } = draft;
  const before = deliverables[index].name;
  const unclear = deliverables.some((item, at) => at !== index && (item.name === before || item.name === name));
  return { ...draft, deliverables: deliverables.map((item, at) => at === index ? { ...item, name } : item),
    criteria: unclear ? criteria : criteria?.map(item => item.deliverable === before ? { ...item, deliverable: name } : item) };
}

/** Renames a criterion, and with it the result that decides who wins. */
export function renameCriterion(draft: AgreementDraft, index: number, id: string): AgreementDraft {
  const { criteria = [], selection } = draft;
  const before = criteria[index].id;
  const unclear = criteria.some((item, at) => at !== index && (item.id === before || item.id === id));
  return { ...draft, criteria: criteria.map((item, at) => at === index ? { ...item, id } : item),
    selection: selection && !unclear && selection.metric === before ? { ...selection, metric: id } : selection };
}

/** `attested`: the deployment has an attestor, so a task that automatic checks decide can do without reviewers. `checks`: what the deployment's checks can do. */
export function validateDraftReadiness(draft: AgreementDraft, hasRepository = false, attested = false, checks: Pick<AdapterCapability, "id" | "capabilities">[] = []): { ready: boolean; issues: string[] } {
  const able = (method: string) => checks.find(item => item.id === method)?.capabilities;
  const issues: string[] = [];
  if (!draft.title?.trim()) issues.push("Add a task title.");
  if (!draft.objective?.trim()) issues.push("Describe the objective.");
  if (!draft.scope?.trim()) issues.push("Say what participants may change or use, and what is out of scope.");
  if (!draft.deliverables?.length) issues.push("Add at least one deliverable file.");
  const deliverableNames = new Set((draft.deliverables ?? []).map(d => d.name.trim()).filter(Boolean));
  if (deliverableNames.size !== (draft.deliverables ?? []).length) {
    issues.push("Deliverable filenames must be unique and non-empty.");
  }
  if (!draft.criteria?.length) issues.push("Add at least one acceptance criterion.");
  const criterionIds = (draft.criteria ?? []).map(item => item.id.trim());
  if (criterionIds.includes("") || new Set(criterionIds).size !== criterionIds.length) issues.push("Give every criterion an ID of its own.");
  for (const criterion of draft.criteria ?? []) {
    if (!criterion.description.trim()) issues.push(`Criterion "${criterion.id || "unnamed"}" needs a description.`);
    const format = draft.deliverables?.find(item => item.name === criterion.deliverable)?.format;
    if (!format) issues.push(`Choose the deliverable that criterion "${criterion.id || "unnamed"}" is about.`);
    else if (criterion.method !== "sponsor-review@1" && !(able(criterion.method)?.formats ?? [format]).includes(format)) {
      issues.push(`The method of criterion "${criterion.id || "unnamed"}" cannot check this kind of deliverable.`);
    }
  }
  for (const { name } of draft.deliverables ?? []) {
    if (name.trim() && !(draft.criteria ?? []).some(criterion => criterion.deliverable === name)) issues.push(`Say how "${name}" is checked: no criterion covers it.`);
  }
  if (draft.deliverables?.some(item => item.format === "change-set") && !hasRepository) issues.push("Attach the repository that participants should change, under Materials.");
  if (draft.work?.access === "participants" && !draft.work.summary?.trim()) issues.push("Describe the materials for people who have not reserved a slot, or let everyone read them.");
  const { method, rules, metric } = draft.selection ?? {};
  if (!method) issues.push("Say who wins.");
  if (method === "sponsor-choice" && !rules?.trim()) issues.push("Say how you will choose the winner.");
  if (method === "best-measured" && !draft.criteria?.some(item => item.id === metric && able(item.method)?.metric !== null)) issues.push("Choose the check whose result decides who wins.");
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

