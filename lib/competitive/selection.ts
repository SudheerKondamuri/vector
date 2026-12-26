import type { AgreementDraft } from "./types.ts";

/**
 * `metric` is present only when it comes from the current, usable evidence of a metric criterion that passed (see
 * candidates() in review.ts), so a pending entry may still carry a trustworthy metric.
 */
export type Candidate = { id: string; at: string; eligibility: "eligible" | "ineligible" | "pending"; metric?: number };

/**
 * How unresolved entries affect selection; committed with the agreement's policies.
 * - `unresolved-blocks@1` (every agreement before policy set @3): first-valid waits only for earlier unresolved
 *   entries; best-measured and sponsor-choice wait for every unresolved entry.
 * - `outcome-impact@1`: an unresolved entry blocks only when it could change the outcome (see analyzeSelection).
 */
export const SELECTION_RULES = ["unresolved-blocks@1", "outcome-impact@1"] as const;
export type SelectionRule = typeof SELECTION_RULES[number];

export interface SelectionAnalysis {
  /** The winner; null when completed evaluation found no eligible entry; undefined while the outcome is open. */
  winner: string | null | undefined;
  /** Unresolved entries that could still change the outcome. Empty when the outcome is decided or waits for a human. */
  blocking: string[];
  reason: "decided" | "no-eligible" | "unresolved-could-change-outcome" | "awaiting-nomination" | "metric-missing";
}

const byTime = (left: Candidate, right: Candidate) => left.at !== right.at ? (left.at < right.at ? -1 : 1) : left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

/** True when `left` ranks above `right` under the committed metric direction and tie-break (time, then ID). */
function outranks(left: Candidate, right: Candidate, direction: "min" | "max" | undefined) {
  if (left.metric !== right.metric) return direction === "min" ? left.metric! < right.metric! : left.metric! > right.metric!;
  return byTime(left, right) < 0;
}

/** The entries of a measured competition that met every requirement, best first, by the same order that decides the winner. */
export function ranking<T extends Candidate>(direction: "min" | "max" | undefined, entries: T[]): T[] {
  return entries.filter(entry => entry.eligibility === "eligible" && typeof entry.metric === "number").sort((left, right) => outranks(left, right, direction) ? -1 : 1);
}

/**
 * Applies the committed selection rule and says which unresolved entries, if any, keep the outcome open.
 *
 * - first-valid (both rules): the earliest eligible entry by (submission time, submission ID). Only unresolved
 *   entries earlier than it can change that, so only they block.
 * - best-measured, `unresolved-blocks@1`: every unresolved entry blocks.
 * - best-measured, `outcome-impact@1`: an unresolved entry blocks unless its trustworthy metric proves it cannot
 *   outrank the current leader under the committed direction and tie-break. With no eligible entry yet, any
 *   unresolved entry blocks. An eligible entry without a metric leaves the outcome open (metric-missing).
 * - sponsor-choice, `unresolved-blocks@1`: every unresolved entry blocks; the winner is the nominated eligible entry.
 * - sponsor-choice, `outcome-impact@1`: the nominated entry must itself be conclusively eligible; other unresolved
 *   entries do not block, because the committed rule lets the sponsor choose among conclusively eligible entries.
 * Conservative throughout: when independence from an unresolved entry cannot be shown, it blocks.
 */
export function analyzeSelection(policy: Pick<NonNullable<AgreementDraft["selection"]>, "method" | "direction">, entries: Candidate[],
  nomination?: string, rule: SelectionRule = "unresolved-blocks@1"): SelectionAnalysis {
  const pending = entries.filter(entry => entry.eligibility === "pending");
  const eligible = entries.filter(entry => entry.eligibility === "eligible");
  if (policy.method === "first-valid") {
    const ordered = [...entries].sort(byTime);
    const first = ordered.findIndex(entry => entry.eligibility === "eligible");
    const earlier = (first === -1 ? ordered : ordered.slice(0, first)).filter(entry => entry.eligibility === "pending").map(entry => entry.id);
    if (earlier.length) return { winner: undefined, blocking: earlier, reason: "unresolved-could-change-outcome" };
    return first === -1 ? { winner: null, blocking: [], reason: "no-eligible" } : { winner: ordered[first].id, blocking: [], reason: "decided" };
  }
  if (policy.method === "sponsor-choice") {
    if (rule === "unresolved-blocks@1" && pending.length) return { winner: undefined, blocking: pending.map(entry => entry.id), reason: "unresolved-could-change-outcome" };
    // The nominated entry must itself be conclusively eligible: while its verification is pending, the outcome waits for it.
    if (pending.some(entry => entry.id === nomination)) return { winner: undefined, blocking: [nomination!], reason: "unresolved-could-change-outcome" };
    if (!eligible.length) return pending.length ? { winner: undefined, blocking: pending.map(entry => entry.id), reason: "unresolved-could-change-outcome" } : { winner: null, blocking: [], reason: "no-eligible" };
    const chosen = eligible.find(entry => entry.id === nomination);
    return chosen ? { winner: chosen.id, blocking: [], reason: "decided" } : { winner: undefined, blocking: [], reason: "awaiting-nomination" };
  }
  // best-measured
  if (rule === "unresolved-blocks@1" && pending.length) return { winner: undefined, blocking: pending.map(entry => entry.id), reason: "unresolved-could-change-outcome" };
  if (!eligible.length) return pending.length ? { winner: undefined, blocking: pending.map(entry => entry.id), reason: "unresolved-could-change-outcome" } : { winner: null, blocking: [], reason: "no-eligible" };
  if (eligible.some(entry => typeof entry.metric !== "number")) return { winner: undefined, blocking: [], reason: "metric-missing" };
  const leader = eligible.reduce((best, entry) => outranks(entry, best, policy.direction) ? entry : best);
  const blocking = pending.filter(entry => typeof entry.metric !== "number" || outranks(entry, leader, policy.direction)).map(entry => entry.id);
  return blocking.length ? { winner: undefined, blocking, reason: "unresolved-could-change-outcome" } : { winner: leader.id, blocking: [], reason: "decided" };
}

/**
 * The winner under the committed rule: undefined while unresolved, null when completed evaluation found no eligible
 * entry (the only case in which a refund can be justified). Kept for callers that need only the winner.
 */
export function selectWinner(policy: Pick<NonNullable<AgreementDraft["selection"]>, "method" | "direction">, entries: Candidate[], nomination?: string, rule: SelectionRule = "unresolved-blocks@1") {
  return analyzeSelection(policy, entries, nomination, rule).winner;
}
