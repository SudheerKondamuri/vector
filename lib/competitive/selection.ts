import type { AgreementDraft } from "./types.ts";

export type Candidate = { id: string; at: string; eligibility: "eligible" | "ineligible" | "pending"; metric?: number };

/** undefined is unresolved. null means the completed evaluation found no eligible entry. */
export function selectWinner(policy: Pick<NonNullable<AgreementDraft["selection"]>, "method" | "direction">, entries: Candidate[], nomination?: string) {
  if (entries.some(entry => entry.eligibility === "pending")) return undefined;
  const eligible = entries.filter(entry => entry.eligibility === "eligible");
  if (!eligible.length) return null;
  if (policy.method === "sponsor-choice") return eligible.find(entry => entry.id === nomination)?.id;
  if (policy.method === "best-measured" && eligible.some(entry => typeof entry.metric !== "number")) return undefined;
  eligible.sort((left, right) => {
    if (policy.method === "best-measured" && left.metric !== right.metric) {
      return policy.direction === "min" ? left.metric! - right.metric! : right.metric! - left.metric!;
    }
    if (left.at !== right.at) return left.at < right.at ? -1 : 1;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
  return eligible[0].id;
}
