/**
 * Shared, dependency-free lifecycle derivation. The server uses it with the confirmed chain timestamp; the
 * deadline sweep uses it with the database clock for advisory reminders; client components use it only to
 * label server-provided state.
 */
import type { AgreementDraft } from "./types.ts";

export const DAY = BigInt(86400);
export const REVIEW_STAGES = ["submission", "sponsor-review", "challenge", "primary", "backup", "unresolved"] as const;
export type ReviewStage = typeof REVIEW_STAGES[number];

export function chainTimes(draft: Pick<AgreementDraft, "submissionDeadline" | "reviewHours" | "challengeHours">) {
  const submissionEnd = BigInt(Math.ceil(Date.parse(draft.submissionDeadline!) / 1000));
  const reviewSeconds = BigInt(draft.reviewHours! * 3600);
  const challengeSeconds = BigInt(draft.challengeHours! * 3600);
  return { submissionEnd, reviewSeconds, challengeSeconds, challengeEnd: submissionEnd + reviewSeconds + challengeSeconds };
}

/** Stage boundaries in Unix seconds. Each stage is the half-open interval [start, end). */
export function stageBoundaries(draft: Pick<AgreementDraft, "submissionDeadline" | "reviewHours" | "challengeHours">) {
  const { submissionEnd, reviewSeconds, challengeEnd } = chainTimes(draft);
  return { submissionEnd, reviewEnd: submissionEnd + reviewSeconds, challengeEnd, primaryEnd: challengeEnd + DAY, backupEnd: challengeEnd + DAY * BigInt(2) };
}

export function stageAt(draft: Pick<AgreementDraft, "submissionDeadline" | "reviewHours" | "challengeHours">, now: bigint): ReviewStage {
  const end = stageBoundaries(draft);
  return now < end.submissionEnd ? "submission" : now < end.reviewEnd ? "sponsor-review" : now < end.challengeEnd ? "challenge"
    : now < end.primaryEnd ? "primary" : now < end.backupEnd ? "backup" : "unresolved";
}

export function stageSchedule(draft: Pick<AgreementDraft, "submissionDeadline" | "reviewHours" | "challengeHours">) {
  const end = stageBoundaries(draft);
  const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
  return [
    { stage: "submission", endsAt: iso(end.submissionEnd) }, { stage: "sponsor-review", endsAt: iso(end.reviewEnd) },
    { stage: "challenge", endsAt: iso(end.challengeEnd) }, { stage: "primary", endsAt: iso(end.primaryEnd) }, { stage: "backup", endsAt: iso(end.backupEnd) },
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
  "backup-review", "resolution-overdue", "resolved", "paid", "refunded", "timeout-refunded", "abandoned"] as const;
export type Phase = typeof PHASES[number];

export const PHASE_LABELS: Record<Phase, string> = {
  draft: "Draft", "awaiting-funding": "Committed, awaiting funding", "funding-unconfirmed": "Funding not yet confirmed", "funding-lapsed": "Deadline passed without funding",
  open: "Open for submissions", "sponsor-review": "Sponsor review", challenge: "Challenge window", "primary-review": "Independent review",
  "backup-review": "Backup reviewer", "resolution-overdue": "Reviewers did not settle: timeout refund available", resolved: "Resolved, settlement pending",
  paid: "Paid to winner", refunded: "Refunded to sponsor", "timeout-refunded": "Refunded to sponsor after reviewer timeout", abandoned: "Abandoned",
};

export interface LifecycleInput {
  state: "draft" | "committed" | "abandoned";
  draft: Pick<AgreementDraft, "submissionDeadline" | "reviewHours" | "challengeHours">;
  /** Latest recorded escrow status: 0 none, 1 funded, 2 paid, 3 refunded, 4 reviewer-timeout refund; null when never observed. */
  escrowStatus: number | null;
  fundingPlanned: boolean;
  resolution: "pay" | "refund" | null;
  now: bigint;
  clock: "chain" | "observed-chain" | "server";
}

export function deriveLifecycle(input: LifecycleInput) {
  const terminal = (phase: Phase) => ["paid", "refunded", "timeout-refunded", "abandoned"].includes(phase);
  let phase: Phase;
  let nextDeadline: string | null = null;
  const schedule = input.state === "committed" && input.draft.submissionDeadline ? stageSchedule(input.draft) : [];
  if (input.state === "draft") phase = "draft";
  else if (input.state === "abandoned") phase = "abandoned";
  else if (input.escrowStatus === 2) phase = "paid";
  else if (input.escrowStatus === 3) phase = "refunded";
  else if (input.escrowStatus === 4) phase = "timeout-refunded";
  else if (input.escrowStatus === 1) {
    const stage = stageAt(input.draft, input.now);
    // Once both reviewer windows have ended no settlement is possible, frozen resolution or not: only the timeout refund.
    if (stage === "unresolved") phase = "resolution-overdue";
    else if (input.resolution) phase = "resolved";
    else {
      phase = ({ submission: "open", "sponsor-review": "sponsor-review", challenge: "challenge", primary: "primary-review", backup: "backup-review", unresolved: "resolution-overdue" } as const)[stage];
      nextDeadline = schedule.find(item => item.stage === stage)?.endsAt ?? null;
    }
  } else {
    const lapsed = input.now >= stageBoundaries(input.draft).submissionEnd;
    phase = lapsed ? "funding-lapsed" : input.fundingPlanned ? "funding-unconfirmed" : "awaiting-funding";
    if (!lapsed) nextDeadline = schedule[0]?.endsAt ?? null;
  }
  return { phase, label: PHASE_LABELS[phase], terminal: terminal(phase), clock: input.clock, nextDeadline, schedule,
    funded: input.escrowStatus === 1 || input.escrowStatus === 2 || input.escrowStatus === 3 || input.escrowStatus === 4,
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
  challenge: "Challenge window ends", primary: "Independent review ends", backup: "Backup review ends (timeout refund opens)", unresolved: "Reviewer timeout: refund available" };
