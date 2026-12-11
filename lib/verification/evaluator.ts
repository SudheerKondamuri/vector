/**
 * Identity of the evaluator package: the code that turns committed criteria, committed materials and submitted
 * bytes into verification results. Agreements from manifest schema 3 commit this identity, and the verifier
 * worker refuses to evaluate when its own code differs (an environment defect, never a participant failure).
 *
 * The digest covers every file whose behaviour can change a result. `evaluator-package.json` holds the digest
 * the web process seals into new manifests; `tests/unit/evaluator-package.test.ts` fails when it is stale, and
 * `node scripts/evaluator-digest.mjs --write` regenerates it. Changing any listed file is a new evaluator
 * version: bump EVALUATOR_VERSION when the change can alter a result.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { canonicalJson } from "../platform/canonical.ts";
import committed from "./evaluator-package.json" with { type: "json" };

export const EVALUATOR_ID = "vector-evaluators";
export const EVALUATOR_VERSION = "1.2.0";
/** Repository-relative files of the evaluator package, in a fixed order. */
export const EVALUATOR_FILES = [
  "lib/platform/canonical.ts",
  "lib/verification/adapters.ts",
  "lib/verification/csv.ts",
  "lib/verification/engine.ts",
  "lib/verification/json-schema.ts",
  "lib/verification/methods.ts",
  "lib/verification/patch.ts",
  "lib/verification/sandbox-harness.mjs",
  "lib/verification/sandbox-reporter.mjs",
  "lib/verification/sandbox-runner.mjs",
  "lib/verification/sandbox.ts",
  "worker/competitive-evaluate.ts",
] as const;

export interface EvaluatorIdentity { id: string; version: string; digest: string }

/** The identity sealed into new manifests (from the generated package file; no file I/O in the web process). */
export function committedEvaluator(): EvaluatorIdentity {
  return { id: committed.id, version: committed.version, digest: committed.digest };
}

/** Computes the identity of the evaluator code on disk. Used by the worker and the replay tool, never by the web process. */
export function liveEvaluator(root = process.cwd()): EvaluatorIdentity & { files: { path: string; sha256: string }[] } {
  const files = EVALUATOR_FILES.map(path => ({ path, sha256: createHash("sha256").update(readFileSync(resolve(root, path))).digest("hex") }));
  const digest = createHash("sha256").update(canonicalJson({ id: EVALUATOR_ID, version: EVALUATOR_VERSION, files })).digest("hex");
  return { id: EVALUATOR_ID, version: EVALUATOR_VERSION, digest, files };
}

/** Digest of one criterion's committed configuration (absent configuration is null). */
export function configDigest(config: unknown) {
  return createHash("sha256").update(canonicalJson(config ?? null)).digest("hex");
}
