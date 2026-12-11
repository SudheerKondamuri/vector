/**
 * Deterministic evaluation of a submission against committed criteria. The same functions run in the
 * worker (pure adapters inside a bounded child process, execution adapters through the sandbox) and in
 * independent replay from an evidence bundle.
 */
import { createHash } from "node:crypto";
import { adapter, ARTIFACT_FORMATS, artifactText, EvaluatorMaterialError, runPureAdapter, type ArtifactFormat, type CriterionStatus, type NodeTestConfig } from "./adapters.ts";
import { applyPatch, parsePatch } from "./patch.ts";
import type { SandboxProfile } from "./profile.ts";

export interface CommittedCriterion { id: string; method: string; deliverable: string; config?: unknown }
export interface EncodedFile { name: string; format: ArtifactFormat; sha256: string; base64: string; visibility?: "public" | "hidden" }

/**
 * Why a criterion did not pass. PASS, FAIL and UNRESOLVED stay distinct: a `failed` status carries only the
 * participant's own causes (`participant-invalid`, `resource-limit` for a committed limit), while every other cause
 * comes with `execution-error` (unresolved) and is never counted against the submission.
 */
export const FAILURE_CAUSES = ["participant-invalid", "resource-limit", "missing-artifact", "infrastructure", "resource-exhaustion",
  "environment-defect", "adapter-defect", "evaluator-config-defect", "replay-mismatch", "nondeterminism", "unknown"] as const;
export type FailureCause = typeof FAILURE_CAUSES[number];
/** Causes that may accompany a `failed` status. Any other cause leaves the criterion unresolved. */
export const PARTICIPANT_CAUSES: readonly FailureCause[] = ["participant-invalid", "resource-limit", "missing-artifact"];

/** Cause of an infrastructure code reported by the worker, the sandbox or the bounded evaluator process. */
export function causeOfCode(code: string | null | undefined): FailureCause {
  switch (code) {
    case "sandbox-unavailable": case "sandbox-failed": case "invalid-sandbox-output": case "verifier-crashed": case "invalid-verifier-output": case "input-integrity": case "worker-crashed": return "infrastructure";
    case "sandbox-timeout": case "verifier-timeout": return "resource-exhaustion";
    case "sandbox-misconfigured": case "evaluator-mismatch": case "environment-mismatch": return "environment-defect";
    case "adapter-defect": case "evaluator-quarantined": return "adapter-defect";
    case "evaluator-material": return "evaluator-config-defect";
    default: return "unknown";
  }
}
export interface EvaluationInput { criteria: CommittedCriterion[]; artifacts: EncodedFile[]; inputs?: EncodedFile[] }
export interface CriterionResult {
  criterion: string; method: string; artifactHash?: string; status: CriterionStatus; summary?: string;
  metric?: number; details?: Record<string, unknown>; code?: string; cause?: FailureCause;
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

export function decodeArtifact(value: unknown, limit = 1048576) {
  if (typeof value !== "string" || value.length === 0 || value.length > Math.ceil(limit / 3) * 4 + 4 || value.length % 4) throw new Error("Invalid artifact size or encoding.");
  const data = Buffer.from(value, "base64");
  if (data.length > limit || data.toString("base64") !== value) throw new Error("Invalid artifact size or encoding.");
  return data;
}

function decodeFiles(files: EncodedFile[] | undefined, kind: string) {
  if (files !== undefined && (!Array.isArray(files) || files.length > 20)) throw new Error(`Invalid ${kind} list.`);
  // A repeated name would let a later entry silently replace a hash-checked one in the map below.
  if (new Set((files ?? []).map(item => item.name)).size !== (files ?? []).length) throw new Error(`${kind} integrity check failed: duplicate name.`);
  return new Map((files ?? []).map(item => {
    const bytes = decodeArtifact(item.base64);
    if (!ARTIFACT_FORMATS.includes(item.format) || sha256(bytes) !== item.sha256) throw new Error(`${kind} integrity check failed.`);
    return [item.name, { ...item, bytes }];
  }));
}

/** Committed inputs a criterion depends on, as text. Missing or non-text inputs are an integrity failure of the bundle. */
function criterionInputs(criterion: CommittedCriterion, inputs: ReturnType<typeof decodeFiles>) {
  const definition = adapter(criterion.method);
  const names = definition.inputNames?.(definition.config(criterion.config)) ?? [];
  return new Map(names.map(name => {
    const file = inputs.get(name);
    if (!file) throw new Error(`Committed input ${name} is missing from the evaluation bundle.`);
    return [name, artifactText(file.bytes)];
  }));
}

export function needsSandbox(method: string) { return adapter(method).capabilities.executesSubmission; }

/**
 * Evaluates every non-executing criterion. Execution criteria are returned as "not-evaluated" placeholders
 * that `evaluateSubmission` fills in. Throws only for a corrupt bundle (an infrastructure problem).
 */
export function evaluatePure({ criteria, artifacts, inputs }: EvaluationInput): CriterionResult[] {
  if (!Array.isArray(criteria) || !criteria.length || criteria.length > 20) throw new Error("Invalid evidence input.");
  const files = decodeFiles(artifacts, "Artifact");
  const committed = decodeFiles(inputs, "Input");
  return criteria.map(criterion => {
    const file = files.get(criterion.deliverable);
    if (!file) throw new Error("Declared evidence artifact is missing.");
    const base = { criterion: criterion.id, method: criterion.method, artifactHash: file.sha256 };
    if (criterion.method === "sponsor-review@1") return { ...base, status: "pending-human-review", summary: "This criterion requires an accountable human assessment." };
    if (needsSandbox(criterion.method)) return { ...base, status: "not-evaluated" };
    try {
      const result: CriterionResult = { ...base, ...runPureAdapter(criterion.method, file.format, file.bytes, criterion.config, criterionInputs(criterion, committed)) };
      if (result.status === "failed") result.cause = "participant-invalid";
      return result;
    } catch (error) {
      // Defective committed material or a programming error in the adapter: unresolved, never the participant's failure.
      const code = error instanceof EvaluatorMaterialError ? "evaluator-material" : "adapter-defect";
      return { ...base, status: "execution-error", code, cause: causeOfCode(code), summary: (error as Error).message.slice(0, 300) };
    }
  });
}

/** `hidden` holds committed test files that must never be written where submitted code can read them. */
export type SandboxRunner = (profile: SandboxProfile | null, files: Map<string, string>, config: NodeTestConfig, hidden?: Map<string, string>) =>
  Promise<{ kind: "result"; result: { status: "passed" | "failed" | "inconclusive"; summary: string; metric?: number; details?: Record<string, unknown>; cause?: FailureCause }; logs: string[] }
    | { kind: "infrastructure"; code: string; message: string }>;

/** Prepares the patched tree for an execution criterion. A patch problem is the submission's own deterministic failure. */
export function preparePatchedTree(patchText: string, config: NodeTestConfig, base: Map<string, string>) {
  const patches = parsePatch(patchText);
  const touched = patches.filter(patch => config.tests.includes(patch.path));
  if (touched.length) throw new Error(`The patch may not modify committed test file ${touched[0].path}.`);
  return applyPatch(base, patches).files;
}

/** Full evaluation: pure results, then execution criteria through the sandbox runner. */
export async function evaluateSubmission(input: EvaluationInput, pure: CriterionResult[], profile: SandboxProfile | null, runner: SandboxRunner) {
  const logs: string[] = [];
  const files = decodeFiles(input.artifacts, "Artifact");
  const committed = decodeFiles(input.inputs, "Input");
  const results: CriterionResult[] = [];
  for (const [index, criterion] of input.criteria.entries()) {
    const prior = pure[index];
    if (!needsSandbox(criterion.method)) { results.push(prior); continue; }
    const file = files.get(criterion.deliverable)!;
    const base = { criterion: criterion.id, method: criterion.method, artifactHash: file.sha256 };
    const config = adapter(criterion.method).config(criterion.config) as NodeTestConfig;
    let tree: Map<string, string>;
    try {
      tree = preparePatchedTree(artifactText(file.bytes), config, criterionInputs(criterion, committed));
    } catch (error) {
      results.push({ ...base, status: "failed", cause: "participant-invalid", summary: `The patch could not be prepared for testing: ${(error as Error).message.slice(0, 300)}` });
      continue;
    }
    // Hidden committed tests travel separately and never reach the sandbox's disk (see sandbox-harness.mjs).
    const hidden = new Map<string, string>();
    for (const name of config.tests) if (committed.get(name)?.visibility === "hidden") { hidden.set(name, tree.get(name)!); tree.delete(name); }
    const outcome = await runner(profile, tree, config, hidden.size ? hidden : undefined);
    if (outcome.kind === "infrastructure") {
      results.push({ ...base, status: "execution-error", code: outcome.code, cause: causeOfCode(outcome.code), summary: outcome.message });
      logs.push(`${criterion.id}: ${outcome.code}: ${outcome.message}`);
    } else {
      results.push({ ...base, ...(outcome.result.status === "failed" ? { cause: "participant-invalid" as const } : {}), ...outcome.result });
      logs.push(...outcome.logs.map(line => `${criterion.id}: ${line}`));
    }
  }
  return { results, logs };
}

export function inputsFor(criteria: CommittedCriterion[]) {
  return [...new Set(criteria.flatMap(criterion => {
    const definition = adapter(criterion.method);
    return definition.inputNames?.(definition.config(criterion.config)) ?? [];
  }))].sort();
}
