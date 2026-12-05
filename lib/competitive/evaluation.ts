import { canonicalJson, sha256 } from "../platform/canonical.ts";
import { artifactText, runPureAdapter } from "../verification/adapters.ts";
import { decodeArtifact, evaluatePure, evaluateSubmission, needsSandbox, type CriterionResult, type EvaluationInput, type SandboxRunner } from "../verification/engine.ts";
import type { SandboxProfile } from "../verification/profile.ts";
import type { ArtifactFormat } from "./types.ts";

export { artifactText, decodeArtifact };
export type { EvaluationInput, CriterionResult };

/** Compatibility wrapper used for input validation and legacy tests. */
export function automatedCriterion(method: string, format: ArtifactFormat, content: Buffer) {
  if (method !== "artifact-format@1" && method !== "json-array-length@1") throw new Error("Unsupported automated adapter.");
  return runPureAdapter(method, format, content, undefined);
}

export function evaluateCriteria(input: EvaluationInput) { return evaluatePure(input); }

type Bundle = { manifestHash?: unknown; manifest?: { criteria: EvaluationInput["criteria"] }; artifacts?: EvaluationInput["artifacts"]; inputs?: EvaluationInput["inputs"]; receipts?: Record<string, unknown>[] };

/**
 * Independently replays an evidence receipt. The caller supplies the trusted receipt digest. Pure criteria
 * are always recomputed. Execution criteria are recomputed only when a sandbox runner is supplied; otherwise
 * the replay reports them as not replayed rather than trusting the recorded result.
 */
export async function replayCompetitiveEvidence(raw: Record<string, unknown>, expected: string, sandbox?: { profile: SandboxProfile; runner: SandboxRunner }) {
  const bundle = raw as Bundle;
  const receipt = bundle.receipts?.find(item => item.evidenceHash === expected);
  const { evidenceHash, ...body } = receipt ?? {};
  if (!/^[a-f0-9]{64}$/.test(expected) || evidenceHash !== expected || sha256(canonicalJson(body)) !== expected
    || body.status !== "evaluated" || body.manifestHash !== bundle.manifestHash || sha256(canonicalJson(bundle.manifest)) !== bundle.manifestHash) {
    throw new Error("The evidence or manifest does not match the trusted digest.");
  }
  const artifacts = bundle.artifacts ?? [];
  const descriptors = artifacts.map(({ name, format, sha256 }) => ({ name, format, sha256 }));
  if (sha256(canonicalJson(descriptors)) !== body.bundleHash) throw new Error("The submitted bundle does not match the evidence.");
  const recordedInputs = (body.inputs ?? []) as { name: string; sha256: string }[];
  for (const input of recordedInputs) {
    if (!bundle.inputs?.some(item => item.name === input.name && item.sha256 === input.sha256)) throw new Error(`Committed input ${input.name} is missing or altered.`);
  }
  const input: EvaluationInput = { criteria: bundle.manifest!.criteria, artifacts, inputs: bundle.inputs };
  const pure = evaluatePure(input);
  const recorded = body.results as CriterionResult[];
  let results = pure;
  let notReplayed: string[] = [];
  if (sandbox) results = (await evaluateSubmission(input, pure, sandbox.profile, sandbox.runner)).results;
  else notReplayed = input.criteria.filter(criterion => needsSandbox(criterion.method)).map(criterion => criterion.id);
  const comparable = (list: CriterionResult[]) => list.filter(item => !notReplayed.includes(item.criterion));
  if (canonicalJson(comparable(results)) !== canonicalJson(comparable(recorded))) throw new Error("The replay did not reproduce the recorded results.");
  return { evidenceHash: expected, manifestHash: bundle.manifestHash, results: recorded, reproduced: comparable(results).map(item => item.criterion), notReplayed };
}
