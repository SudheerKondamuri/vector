/**
 * Shared, dependency-free lifecycle derivation. The server uses it with the confirmed chain timestamp; the
 * deadline sweep uses it with the database clock for advisory reminders; client components use it only to
 * label server-provided state.
 */
import type { AgreementDraft } from "./types.ts";

export const DAY = BigInt(86400);
/**
 * Stages after the challenge window: the reviewer holding discretionary authority (dispute rulings, judgment-lane
 * settlement) is primary, then backup. Agreements committed with a recovery period (escrow generation 3,
 * `recoveryHours` from the committed settlement profile) continue with recovery-primary, then recovery-backup, each half
 * of the recovery period. `unresolved` is from the terminal deadline: only the timeout refund remains.
 */
export const REVIEW_STAGES = ["submission", "sponsor-review", "challenge", "primary", "backup", "recovery-primary", "recovery-backup", "unresolved"] as const;
export type ReviewStage = typeof REVIEW_STAGES[number];
/** The schedule terms of a committed agreement. `recoveryHours` is absent for agreements without a recovery period. */
export type ScheduleTerms = Pick<AgreementDraft, "submissionDeadline" | "reviewHours" | "challengeHours" | "recoveryHours">;

/** The reviewer role holding discretionary authority in a stage, or null outside the reviewer stages. */
export function authorityOf(stage: ReviewStage): "primary" | "backup" | null {
  return stage === "primary" || stage === "recovery-primary" ? "primary" : stage === "backup" || stage === "recovery-backup" ? "backup" : null;
}

export function chainTimes(draft: Pick<AgreementDraft, "submissionDeadline" | "reviewHours" | "challengeHours">) {
  const submissionEnd = BigInt(Math.ceil(Date.parse(draft.submissionDeadline!) / 1000));
  const reviewSeconds = BigInt(draft.reviewHours! * 3600);
  const challengeSeconds = BigInt(draft.challengeHours! * 3600);
  return { submissionEnd, reviewSeconds, challengeSeconds, challengeEnd: submissionEnd + reviewSeconds + challengeSeconds };
}

/**
 * Stage boundaries in Unix seconds. Each stage is the half-open interval [start, end). `terminalEnd` is when settlement
 * stops being possible and the timeout refund opens; without a recovery period it equals `backupEnd`.
 */
export function stageBoundaries(draft: ScheduleTerms) {
  const { submissionEnd, reviewSeconds, challengeEnd } = chainTimes(draft);
  const backupEnd = challengeEnd + DAY * BigInt(2);
  const recovery = BigInt((draft.recoveryHours ?? 0) * 3600);
  return { submissionEnd, reviewEnd: submissionEnd + reviewSeconds, challengeEnd, primaryEnd: challengeEnd + DAY, backupEnd,
    recoveryPrimaryEnd: backupEnd + recovery / BigInt(2), terminalEnd: backupEnd + recovery };
}

/** What a generation 4 escrow adds to the schedule: an announced outcome and the time left after a cancelled one, in Unix seconds. */
export interface ChainDeadlines { readyAt?: bigint | null; extendedTo?: bigint | null }

/** When settlement by a reviewer stops being possible. An announcement near the end, or its cancellation, moves it later. */
export function settlementEnd(draft: ScheduleTerms, chain: ChainDeadlines = {}) {
  return [chain.readyAt, chain.extendedTo].reduce<bigint>((end, at) => at && at > end ? at : end, stageBoundaries(draft).terminalEnd);
}

export function stageAt(draft: ScheduleTerms, now: bigint, chain?: ChainDeadlines): ReviewStage {
  const end = stageBoundaries(draft);
  return now < end.submissionEnd ? "submission" : now < end.reviewEnd ? "sponsor-review" : now < end.challengeEnd ? "challenge"
    : now < end.primaryEnd ? "primary" : now < end.backupEnd ? "backup" : now < end.recoveryPrimaryEnd ? "recovery-primary"
      : now < settlementEnd(draft, chain) ? "recovery-backup" : "unresolved";
}

/** When each stage ends; the recovery stages appear only for agreements with a recovery period. */
export function stageEnd(draft: ScheduleTerms, stage: ReviewStage) {
  const end = stageBoundaries(draft);
  return ({ submission: end.submissionEnd, "sponsor-review": end.reviewEnd, challenge: end.challengeEnd, primary: end.primaryEnd, backup: end.backupEnd,
    "recovery-primary": end.recoveryPrimaryEnd, "recovery-backup": end.terminalEnd, unresolved: null } as const)[stage];
}

export function stageSchedule(draft: ScheduleTerms) {
  const end = stageBoundaries(draft);
  const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
  return [
    { stage: "submission", endsAt: iso(end.submissionEnd) }, { stage: "sponsor-review", endsAt: iso(end.reviewEnd) },
    { stage: "challenge", endsAt: iso(end.challengeEnd) }, { stage: "primary", endsAt: iso(end.primaryEnd) }, { stage: "backup", endsAt: iso(end.backupEnd) },
    ...(end.terminalEnd > end.backupEnd ? [{ stage: "recovery-primary", endsAt: iso(end.recoveryPrimaryEnd) }, { stage: "recovery-backup", endsAt: iso(end.terminalEnd) }] : []),
  ] as { stage: ReviewStage; endsAt: string }[];
}

/** Formats token base units with the deployment's display decimals. Exact: no floating point. */
export function formatAmount(atomic: string, decimals: number, symbol: string) {
  if (!/^\d+$/.test(atomic)) return `${atomic} ${symbol}`;
  const value = BigInt(atomic);
  const scale = BigInt(10) ** BigInt(decimals);
  const whole = (value / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = decimals ? (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "") : "";
  return `${whole}${fraction ? `.${fraction.length < 2 ? fraction.padEnd(2, "0") : fraction}` : decimals ? ".00" : ""} ${symbol}`;
}

/** Converts a decimal string to base units, or returns null when it is not a positive amount with at most `decimals` places. */
export function parseAmount(text: string, decimals: number) {
  const match = /^(\d{1,30})(?:\.(\d+))?$/.exec(text.trim().replaceAll(",", ""));
  if (!match || (match[2]?.length ?? 0) > decimals) return null;
  const atomic = BigInt(match[1]) * BigInt(10) ** BigInt(decimals) + BigInt((match[2] ?? "").padEnd(decimals, "0") || "0");
  return atomic > BigInt(0) ? atomic.toString() : null;
}

export const PHASES = ["draft", "awaiting-funding", "funding-unconfirmed", "funding-lapsed", "open", "sponsor-review", "challenge", "primary-review",
  "backup-review", "recovery-review", "resolution-overdue", "resolved", "announced", "paid", "refunded", "unresolved-refunded", "timeout-refunded", "abandoned"] as const;
export type Phase = typeof PHASES[number];

export const PHASE_LABELS: Record<Phase, string> = {
  draft: "Draft", "awaiting-funding": "Committed, awaiting funding", "funding-unconfirmed": "Funding not yet confirmed", "funding-lapsed": "Deadline passed without funding",
  open: "Open for submissions", "sponsor-review": "Sponsor review", challenge: "Challenge window", "primary-review": "Independent review",
  "backup-review": "Backup reviewer", "recovery-review": "Recovery period: reviewers can still authorize",
  "resolution-overdue": "Not settled in time: refund available", resolved: "Outcome final, settlement pending", announced: "Outcome announced, settlement pending",
  paid: "Paid to winner", refunded: "Refunded to sponsor: no eligible submission", "unresolved-refunded": "Refunded to sponsor: verification unresolved",
  "timeout-refunded": "Refunded to sponsor: not settled in time", abandoned: "Cancelled",
};

export interface LifecycleInput {
  state: "draft" | "committed" | "abandoned";
  draft: ScheduleTerms;
  /**
   * Latest recorded escrow status: 0 none, 1 funded, 2 paid, 3 no-winner refund, 4 timeout refund (generation 1: unadjudicated
   * recovery), 5 unresolved-verification refund (generation 3); null when never observed.
   */
  escrowStatus: number | null;
  fundingPlanned: boolean;
  resolution: Decision | null;
  /** When an announced outcome can be executed (generation 4); null without one. */
  readyAt?: bigint | null;
  now: bigint;
  clock: "chain" | "observed-chain" | "server";
}

/** A frozen resolution's decision: pay the winner, refund because nothing was eligible, or refund because verification stayed unresolved. */
export type Decision = "pay" | "refund" | "unresolved-refund";

export function deriveLifecycle(input: LifecycleInput) {
  const terminal = (phase: Phase) => ["paid", "refunded", "unresolved-refunded", "timeout-refunded", "abandoned"].includes(phase);
  let phase: Phase;
  let nextDeadline: string | null = null;
  const schedule = input.state === "committed" && input.draft.submissionDeadline ? stageSchedule(input.draft) : [];
  if (input.state === "draft") phase = "draft";
  else if (input.state === "abandoned") phase = "abandoned";
  else if (input.escrowStatus === 2) phase = "paid";
  else if (input.escrowStatus === 3) phase = "refunded";
  else if (input.escrowStatus === 4) phase = "timeout-refunded";
  else if (input.escrowStatus === 5) phase = "unresolved-refunded";
  else if (input.escrowStatus === 1) {
    const stage = stageAt(input.draft, input.now);
    const announced = input.readyAt ?? null;
    if (announced !== null) {
      phase = "announced";
      if (input.now < announced) nextDeadline = new Date(Number(announced) * 1000).toISOString();
    }
    // From the terminal deadline no settlement is possible, frozen resolution or not: only the timeout refund.
    else if (stage === "unresolved") phase = "resolution-overdue";
    else if (input.resolution) {
      phase = "resolved";
      nextDeadline = schedule.at(-1)?.endsAt ?? null;
    } else {
      phase = ({ submission: "open", "sponsor-review": "sponsor-review", challenge: "challenge", primary: "primary-review", backup: "backup-review",
        "recovery-primary": "recovery-review", "recovery-backup": "recovery-review", unresolved: "resolution-overdue" } as const)[stage];
      nextDeadline = schedule.find(item => item.stage === stage)?.endsAt ?? null;
    }
  } else {
    const lapsed = input.now >= stageBoundaries(input.draft).submissionEnd;
    phase = lapsed ? "funding-lapsed" : input.fundingPlanned ? "funding-unconfirmed" : "awaiting-funding";
    if (!lapsed) nextDeadline = schedule[0]?.endsAt ?? null;
  }
  return { phase, label: PHASE_LABELS[phase], terminal: terminal(phase), clock: input.clock, nextDeadline, schedule,
    funded: input.escrowStatus !== null && input.escrowStatus >= 1 && input.escrowStatus <= 5,
    resolution: input.resolution };
}
export type Lifecycle = ReturnType<typeof deriveLifecycle>;

/** A date and time in the viewer's zone, always naming the zone so deadlines are unambiguous. */
export function formatInstant(iso: string, timeZone?: string) {
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return iso;
  // dateStyle/timeStyle cannot be combined with timeZoneName (Intl throws), so the fields are listed explicitly.
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    timeZoneName: "short", ...(timeZone ? { timeZone } : {}) }).format(value);
}

export const STAGE_LABELS: Record<ReviewStage, string> = { submission: "Submissions close", "sponsor-review": "Sponsor review ends",
  challenge: "Challenge window ends", primary: "Independent review ends", backup: "Backup review ends", "recovery-primary": "Recovery: primary reviewer's turn ends",
  "recovery-backup": "Recovery: backup reviewer's turn ends (timeout refund opens)", unresolved: "Reviewer timeout: refund available" };

/** "2 days", "36 hours" or "90 minutes": the largest unit that is exact, and never "1 day" for 24 hours. */
export function formatDuration(seconds: number): string {
  const [value, unit] = seconds >= 172_800 && seconds % 86_400 === 0 ? [seconds / 86_400, "day"] : seconds >= 7200 && seconds % 3600 === 0 ? [seconds / 3600, "hour"] : [Math.round(seconds / 60), "minute"];
  return `${value} ${unit}${value === 1 ? "" : "s"}`;
}
