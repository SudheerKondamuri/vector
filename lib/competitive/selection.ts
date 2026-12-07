import type { AgreementDraft } from "./types.ts";

export type Candidate = { id: string; at: string; eligibility: "eligible" | "ineligible" | "pending"; metric?: number };

const byTime = (left: Candidate, right: Candidate) => left.at !== right.at ? (left.at < right.at ? -1 : 1) : left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

/**
 * Applies the committed selection rule. undefined means unresolved; null means a completed evaluation found
 * no eligible entry (the only case in which a refund can be justified).
 *
 * - first-valid: the earliest eligible entry by (submission time, submission ID). Later entries cannot change
 *   that result, so only pending entries earlier than it keep the outcome unresolved.
 * - best-measured: every entry must be resolved, because any pending entry could outrank the leader.
 * - sponsor-choice: every entry must be resolved, and the winner is the nominated eligible entry.
 */
export function selectWinner(policy: Pick<NonNullable<AgreementDraft["selection"]>, "method" | "direction">, entries: Candidate[], nomination?: string) {
  if (policy.method === "first-valid") {
    for (const entry of [...entries].sort(byTime)) {
      if (entry.eligibility === "pending") return undefined;
      if (entry.eligibility === "eligible") return entry.id;
    }
    return null;
  }
  if (entries.some(entry => entry.eligibility === "pending")) return undefined;
  const eligible = entries.filter(entry => entry.eligibility === "eligible");
  if (!eligible.length) return null;
  if (policy.method === "sponsor-choice") return eligible.find(entry => entry.id === nomination)?.id;
  if (eligible.some(entry => typeof entry.metric !== "number")) return undefined;
  eligible.sort((left, right) => {
    if (left.metric !== right.metric) return policy.direction === "min" ? left.metric! - right.metric! : right.metric! - left.metric!;
    return byTime(left, right);
  });
  return eligible[0].id;
}
