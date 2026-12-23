/**
 * Verification commitments of manifest schema 3 and 4.
 *
 * At commitment the agreement binds the evaluator package (id, semantic version, digest of its code), the execution
 * environment (the digest-pinned sandbox image and its resource limits, when a criterion runs submitted code), each
 * criterion's configuration digest, the dependency policy and every committed material, public or hidden. The
 * worker refuses to evaluate when its evaluator or environment differs: that is an environment defect and leaves the
 * criterion unresolved, never failed. Manifests of schema 1 and 2 carry no such block and are never given one.
 *
 * Schema 4 commits hidden material by a salted commitment instead of its plain SHA-256 and size (`hiddenScheme`).
 * A plain hash of a small or predictable hidden file (an expected answer such as `[1,2]`) can be found by guessing
 * and hashing candidates, so participants would learn the hidden answer from the agreement they are shown. The salt
 * is 32 random bytes stored immutably beside the input and given only to the sponsor and the appointed reviewers
 * (with the hidden bytes, in their replay bundles); the worker verifies the bytes against the commitment before use.
 * Schema 3 agreements keep their published plain hashes: they are not rewritten.
 */
import { createHmac } from "node:crypto";
import { PilotError } from "../platform/errors.ts";
import { adapter, artifactText } from "../verification/adapters.ts";
import { committedEvaluator, configDigest, type EvaluatorIdentity } from "../verification/evaluator.ts";
import { CHECK_LIMITS, SANDBOX_LIMITS, type SandboxProfile } from "../verification/profile.ts";
import type { CriterionResult } from "../verification/engine.ts";
import type { ArtifactFormat } from "../verification/methods.ts";
import type { AgreementDraft, DeliverableFormat, InputDescriptor } from "./types.ts";

/** Schema 5 adds the work terms and materials (lib/work). Its verification block is that of schema 4. */
export const MANIFEST_SCHEMA = 5;
/** Hidden-material commitment of schema 4: HMAC-SHA256 keyed by a 32-byte per-input salt, over the exact bytes. */
export const HIDDEN_SCHEME = "hmac-sha256-salted@1";
export const HIDDEN_SALT_BYTES = 32;
export function hiddenCommitment(salt: Buffer, content: Buffer) { return createHmac("sha256", salt).update(content).digest("hex"); }
export const DEPENDENCY_POLICY = {
  id: "committed-files-only@1",
  summary: "Evaluation uses only the committed materials, the submitted artifact and the committed evaluator. Nothing is installed or downloaded during evaluation, and sandboxed runs have no network.",
} as const;
/** Bounds of the separate Node process that runs adapters which never execute submitted content. */
export const PURE_BOUNDARY = { boundary: "bounded-node-process", heapMiB: 192, timeoutMs: 10_000 } as const;

export interface VerificationCommitment {
  evaluator: EvaluatorIdentity;
  environment: {
    pure: typeof PURE_BOUNDARY;
    sandbox: null | { runtime: "docker"; image: string; network: "none"; limits: typeof SANDBOX_LIMITS };
    /** Schema 5: the pinned image of every environment that committed commands run in. */
    checks?: { runtime: "docker"; images: Record<string, string>; network: "none"; limits: typeof CHECK_LIMITS };
  };
  dependencyPolicy: typeof DEPENDENCY_POLICY;
  criteria: { id: string; method: string; configDigest: string; materials: string[]; hidden: string[] }[];
  /** Schema 3: plain digest and size. Schema 4: the salted commitment only (see HIDDEN_SCHEME). */
  hiddenMaterials: ({ name: string; sha256: string; sizeBytes: number } | { name: string; commitment: string })[];
  /** Schema 4 with hidden material. */
  hiddenScheme?: typeof HIDDEN_SCHEME;
}

type Criterion = Pick<NonNullable<AgreementDraft["criteria"]>[number], "id" | "config" | "deliverable"> & { method: string };
/** A committed input: public and schema-3 hidden inputs carry digest and size; schema-4 hidden inputs carry only their commitment. */
type Input = Pick<InputDescriptor, "name"> & Partial<Pick<InputDescriptor, "sha256" | "sizeBytes">> & { visibility?: "public" | "hidden"; commitment?: string };

const conflict = (message: string) => new PilotError(409, message, undefined, undefined, "verification-commitment");

/**
 * Builds the commitment and checks the agreement's use of hidden material. `contents` returns the text of a committed
 * input, for adapters that check their evaluation material before commitment.
 */
export function buildCommitment(criteria: Criterion[], inputs: Input[], sandbox: SandboxProfile | null, contents: (name: string) => string | undefined,
  deliverables: { name: string; format: DeliverableFormat }[], images: Record<string, string> = {}): VerificationCommitment {
  const hiddenNames = new Set(inputs.filter(input => input.visibility === "hidden").map(input => input.name));
  const usedHidden = new Set<string>();
  const committedCriteria = criteria.map(criterion => {
    const definition = adapter(criterion.method);
    const config = definition.config(criterion.config);
    const materials = definition.inputNames?.(config) ?? [];
    const evaluation = new Set(definition.evaluationInputs?.(config) ?? []);
    const hidden = materials.filter(name => hiddenNames.has(name));
    for (const name of hidden) {
      if (!evaluation.has(name)) throw conflict(`Criterion ${criterion.id} uses ${name} as working material, which participants need. Only evaluation material (tests, expected outputs) may be hidden.`);
      if (criterion.method === "node-test@1" && !name.endsWith(".mjs")) throw conflict(`Hidden test file ${name} must be an ES module (.mjs).`);
      usedHidden.add(name);
    }
    if (definition.checkMaterial) {
      const texts = new Map<string, string>();
      for (const name of materials) {
        const text = contents(name);
        if (text !== undefined) { try { texts.set(name, artifactText(Buffer.from(text, "utf8"))); } catch { throw conflict(`Committed input ${name} is not valid UTF-8 text.`); } }
      }
      const format = deliverables.find(item => item.name === criterion.deliverable)?.format;
      if (!format) throw conflict(`Criterion ${criterion.id} names an unknown deliverable.`);
      try { definition.checkMaterial(config, texts, format as ArtifactFormat); } catch (error) { throw conflict(`Criterion ${criterion.id}: ${(error as Error).message}`); }
    }
    return { id: criterion.id, method: criterion.method, configDigest: configDigest(criterion.config), materials: [...materials].sort(), hidden: hidden.sort() };
  });
  const unused = [...hiddenNames].filter(name => !usedHidden.has(name));
  if (unused.length) throw conflict(`Hidden input ${unused[0]} is not used by any criterion. Remove it or make it public.`);
  const executes = criteria.some(criterion => adapter(criterion.method).capabilities.executesSubmission && !adapter(criterion.method).check);
  if (executes && !sandbox) throw conflict("A criterion runs submitted code, but this deployment has no digest-pinned sandbox image to commit. An operator must configure VECTOR_VERIFICATION_SANDBOX and VECTOR_SANDBOX_IMAGE.");
  return {
    evaluator: committedEvaluator(),
    environment: { pure: PURE_BOUNDARY, sandbox: executes && sandbox ? { runtime: sandbox.runtime, image: sandbox.image, network: "none", limits: SANDBOX_LIMITS } : null,
      ...(Object.keys(images).length ? { checks: { runtime: "docker", images, network: "none", limits: CHECK_LIMITS } } : {}) },
    dependencyPolicy: DEPENDENCY_POLICY,
    criteria: committedCriteria,
    hiddenMaterials: inputs.filter(input => input.visibility === "hidden")
      .map(({ name, sha256, sizeBytes, commitment }) => commitment ? { name, commitment } : { name, sha256: sha256!, sizeBytes: sizeBytes! })
      .sort((left, right) => left.name < right.name ? -1 : 1),
    ...(inputs.some(input => input.visibility === "hidden" && input.commitment) ? { hiddenScheme: HIDDEN_SCHEME } : {}),
  };
}

/** The commitment of a parsed manifest, or null when it predates schema 3. */
export function commitmentOf(manifest: { schemaVersion?: number; verification?: VerificationCommitment }): VerificationCommitment | null {
  return manifest.schemaVersion !== undefined && manifest.schemaVersion >= 3 && manifest.verification ? manifest.verification : null;
}

export type CommitmentProblem = { code: "evaluator-mismatch" | "environment-mismatch" | "evaluator-material"; message: string };

/**
 * Checks that this worker can evaluate under the commitment: same evaluator digest, same criteria configuration,
 * and the committed sandbox image when one is needed. Returns null when it can.
 */
export function checkCommitment(commitment: VerificationCommitment | null, criteria: { id: string; method: string; config?: unknown }[],
  live: EvaluatorIdentity, sandbox: SandboxProfile | null): CommitmentProblem | null {
  if (!commitment) return null;
  if (commitment.evaluator.id !== live.id || commitment.evaluator.digest !== live.digest) {
    return { code: "evaluator-mismatch", message: `This worker runs evaluator ${live.id} ${live.version} (${live.digest.slice(0, 12)}…), but the agreement committed ${commitment.evaluator.version} (${commitment.evaluator.digest.slice(0, 12)}…). An operator must run the committed evaluator, then retry verification.` };
  }
  for (const criterion of criteria) {
    const committed = commitment.criteria.find(item => item.id === criterion.id);
    if (!committed || committed.method !== criterion.method || committed.configDigest !== configDigest(criterion.config)) {
      return { code: "evaluator-material", message: `The configuration of criterion ${criterion.id} does not match its committed digest.` };
    }
  }
  if (commitment.environment.sandbox && (!sandbox || sandbox.runtime !== commitment.environment.sandbox.runtime)) {
    return { code: "environment-mismatch", message: `The agreement commits the ${commitment.environment.sandbox.runtime} sandbox image ${commitment.environment.sandbox.image}, but this worker has no ${commitment.environment.sandbox.runtime} sandbox enabled. An operator must enable it, then retry verification.` };
  }
  if (commitment.environment.checks && (!sandbox || sandbox.runtime !== commitment.environment.checks.runtime)) {
    return { code: "environment-mismatch", message: `The agreement commits checks that run in the ${commitment.environment.checks.runtime} sandbox, but this worker has none enabled. An operator must enable it, then retry verification.` };
  }
  return null;
}

/** Criteria whose evaluation used hidden material: their participant-visible evidence is reduced to counts. */
export function restrictedCriteria(commitment: VerificationCommitment | null) {
  return new Set((commitment?.criteria ?? []).filter(item => item.hidden.length).map(item => item.id));
}

const COUNT_FIELDS = ["tests", "passed", "failed", "cancelled", "skipped", "mismatches"];
/**
 * The participant-visible form of a result that used hidden material: status, cause, metric and counts only.
 * output-match@1's `compared` step count is left out: it grows with the hidden expected file, so it described the hidden
 * material rather than the submission. Receipts sealed before 2026-12-23 include it; replay passes `keepCompared` to
 * reproduce them exactly.
 */
export function sealedResult(result: CriterionResult, { keepCompared = false } = {}): CriterionResult {
  const fields = keepCompared ? [...COUNT_FIELDS, "compared"] : COUNT_FIELDS;
  const counts = Object.fromEntries(fields.filter(key => typeof result.details?.[key] === "number").map(key => [key, result.details![key]]));
  const summary = result.status === "passed" ? "Passed the hidden evaluation material."
    : result.status === "failed" ? `Did not pass the hidden evaluation material${typeof counts.failed === "number" ? ` (${counts.failed} of ${counts.tests ?? "?"} test(s) failed)` : typeof counts.mismatches === "number" ? ` (${counts.mismatches} difference(s))` : ""}.`
      : result.summary;
  const { details: _details, summary: _summary, ...rest } = result;
  return { ...rest, summary, ...(Object.keys(counts).length ? { details: counts } : {}) };
}

