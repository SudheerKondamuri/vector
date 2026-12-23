/**
 * Every evaluator release that agreements may have committed to, and what the current evaluator may do for each.
 *
 * The worker never evaluates an agreement with different code silently. For an agreement committed to an earlier
 * release (or, before manifest schema 3, to no release at all), each criterion is either:
 * - compatible: the current code for that method is the release's code (only the files of other methods changed
 *   since), so it reproduces the committed evaluation; the receipt records both the committed and the executing
 *   evaluator and this basis; or
 * - quarantined: the release's code for that method is known to be unsafe or defective, so it is neither run nor
 *   replaced by newer code with different results. The criterion is left unresolved with code
 *   `evaluator-quarantined` (cause adapter-defect, never the participant's), immediately and without retries.
 *
 * Releasing a new evaluator digest requires adding the previous one here (scripts/evaluator-digest.mjs enforces it).
 * Recovery and the upgrade procedure: docs/EVALUATOR_COMPATIBILITY.md.
 */
export type Compatibility = { status: "compatible"; basis: string } | { status: "quarantined"; reason: string };
type Criterion = { method: string; config?: unknown };
export interface EvaluatorRelease { version: string; digest: string | null; summary: string; rule(criterion: Criterion): Compatibility }

export const LINEAGE_ID = "vector-evaluator-lineage@1";

const compatible = (basis: string): Compatibility => ({ status: "compatible", basis });
const quarantined = (reason: string): Compatibility => ({ status: "quarantined", reason });
const UNCHANGED = "this method's code is unchanged since the committed release";
const NODE_TEST_FORGEABLE = "node-test@1 before evaluator 1.1.0 read results from output the submitted code could forge";
const OUTPUT_MATCH_BEFORE_1_2 = "output-match@1 before evaluator 1.2.0 accepted CSV rows with swapped cells under ignoreOrder and failed correct submissions above 50,000 compared values";

function withTolerancePairing(config: unknown) {
  const value = (config ?? {}) as { ignoreOrder?: unknown; absoluteTolerance?: unknown; relativeTolerance?: unknown };
  return value.ignoreOrder === true && (Number(value.absoluteTolerance ?? 0) > 0 || Number(value.relativeTolerance ?? 0) > 0);
}

export const EVALUATOR_LINEAGE: readonly EvaluatorRelease[] = [
  { version: "unversioned", digest: null, summary: "Agreements of manifest schema 1 and 2, which commit no evaluator.",
    rule: ({ method }) => method === "node-test@1" ? quarantined(NODE_TEST_FORGEABLE)
      : method === "output-match@1" ? quarantined("output-match@1 did not exist before manifest schema 3")
      : compatible(`${UNCHANGED}; one deviation: an adapter programming error now leaves the criterion unresolved instead of failing it`) },
  { version: "1.0.0", digest: "867205979afcb0d4fd4fad52f0f1cfa479e97470c692b0ed48c932363c18e928", summary: "First committed evaluator (manifest schema 3).",
    rule: ({ method }) => method === "node-test@1" ? quarantined(NODE_TEST_FORGEABLE)
      : method === "output-match@1" ? quarantined(OUTPUT_MATCH_BEFORE_1_2) : compatible(UNCHANGED) },
  { version: "1.1.0", digest: "160adcc6bec7a8c58e1a87449c074c9bbf69e09a07eb74dfc3a79ac4df2647a4", summary: "Authenticated node-test@1 reporter, first revision.",
    rule: ({ method }) => method === "node-test@1" ? quarantined("node-test@1 in this revision let submitted code read the result-signing key or count tests it defined itself")
      : method === "output-match@1" ? quarantined(OUTPUT_MATCH_BEFORE_1_2) : compatible(UNCHANGED) },
  { version: "1.1.0", digest: "22bfba03713f09d60c92b4466eeca73ea4fde27927e59b6adeac6987df78942e", summary: "Authenticated node-test@1 reporter, second revision.",
    rule: ({ method }) => method === "node-test@1" ? quarantined("node-test@1 in this revision let submitted code alter the signed result through prototype pollution")
      : method === "output-match@1" ? quarantined(OUTPUT_MATCH_BEFORE_1_2) : compatible(UNCHANGED) },
  { version: "1.1.0", digest: "047e1a0dab69db9b26e22da0cdbda993146dc7c9e6063afcca9195424b986be0", summary: "Authenticated node-test@1 reporter, final revision.",
    rule: ({ method }) => method === "output-match@1" ? quarantined(OUTPUT_MATCH_BEFORE_1_2) : compatible(UNCHANGED) },
  { version: "1.2.0", digest: "452d26f46c7e96dd24b67eb4887bd160c035da7c174ee8092081aca18b12f527", summary: "Bounded output-match@1 comparison.",
    rule: ({ method, config }) => method === "output-match@1" && withTolerancePairing(config)
      ? quarantined("output-match@1 in 1.2.0 paired unordered items greedily under a tolerance and could fail a correct submission")
      : compatible(method === "output-match@1" ? "output-match@1 without tolerance pairing is unchanged since 1.2.0" : UNCHANGED) },
  { version: "1.3.0", digest: "3180be871fb8c60981abafb4aedb1c7c8d8792012df35f2c2799154c08bb9323", summary: "Optimal pairing under tolerances in output-match@1. 1.4.0 adds the methods that run a repository and changes no earlier method.",
    rule: () => compatible(UNCHANGED) },
];

/** The release an agreement committed to: by digest, or the unversioned entry for agreements that commit none. */
export function releaseOf(digest: string | null) {
  return EVALUATOR_LINEAGE.find(release => release.digest === digest) ?? null;
}
