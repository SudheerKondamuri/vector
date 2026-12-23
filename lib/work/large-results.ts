import type { CommittedCriterion, CriterionResult } from "../verification/engine.ts";

/** Criteria on large artifacts are judged by people unless their method runs a repository. Those results are fixed here, for the worker and for replay alike. */
export function largeResults(criteria: CommittedCriterion[], artifacts: { name: string; format: string; sha256: string }[]): CriterionResult[] {
  return criteria.flatMap(criterion => {
    const artifact = artifacts.find(item => item.name === criterion.deliverable);
    return artifact && criterion.method === "sponsor-review@1" ? [{ criterion: criterion.id, method: criterion.method, artifactHash: artifact.sha256, status: "pending-human-review" as const, summary: "This criterion requires an accountable human assessment." }] : [];
  });
}
