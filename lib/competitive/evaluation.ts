import { canonicalJson, sha256 } from "../platform/canonical.ts";
import { artifactText, runPureAdapter } from "../verification/adapters.ts";
import { decodeArtifact, evaluatePure, evaluateSubmission, inputsFor, needsSandbox, type CriterionResult, type EvaluationInput, type SandboxRunner } from "../verification/engine.ts";
import { committedEvaluator, type EvaluatorIdentity } from "../verification/evaluator.ts";
import { hiddenCommitment, sealedResult } from "./commitment.ts";
import type { SandboxProfile } from "../verification/profile.ts";
import type { ArtifactFormat } from "./types.ts";
import { isLarge } from "../work/formats.ts";
import { largeResults } from "../work/large-results.ts";
import type { Launcher } from "../verification/launcher.ts";
import { checkNeeds, evaluateCheck, type CheckMaterials, type DeliveredTree } from "../verification/repository.ts";

export { artifactText, decodeArtifact };
export type { EvaluationInput, CriterionResult };

/** Compatibility wrapper used for input validation and legacy tests. */
export function automatedCriterion(method: string, format: ArtifactFormat, content: Buffer) {
  if (method !== "artifact-format@1" && method !== "json-array-length@1") throw new Error("Unsupported automated adapter.");
  return runPureAdapter(method, format, content, undefined);
}

export function evaluateCriteria(input: EvaluationInput) { return evaluatePure(input); }

type Receipt = Record<string, unknown> & { evidenceHash?: string; version?: number; status?: string; manifestHash?: string; bundleHash?: string;
  inputs?: { name: string; sha256?: string; commitment?: string }[]; results?: CriterionResult[]; evaluator?: EvaluatorIdentity; hiddenMaterials?: { name: string }[];
  restricted?: { digest: string; criteria: string[] } | null; attempt?: number };
type Bundle = { manifestHash?: unknown; manifest?: { criteria: EvaluationInput["criteria"]; verification?: { environment?: { checks?: { images: Record<string, string> } } } }; artifacts?: EvaluationInput["artifacts"]; inputs?: EvaluationInput["inputs"];
  receipts?: Receipt[]; hiddenSalts?: { name: string; salt: string }[]; restricted?: (Record<string, unknown> & { attempt?: number; digest?: string; results?: CriterionResult[] })[] };

/** A replay that ran but did not reproduce the recorded results. `mismatched` names each criterion and both results. */
export class ReplayMismatch extends Error {
  readonly mismatched: { criterion: string; recorded: CriterionResult | null; replayed: CriterionResult | null }[];
  constructor(mismatched: ReplayMismatch["mismatched"]) {
    super(`The replay did not reproduce the recorded results for ${mismatched.map(item => item.criterion).join(", ")}.`);
    this.mismatched = mismatched;
  }
}

export interface ReplayOptions {
  sandbox?: { profile: SandboxProfile; runner: SandboxRunner };
  /** Runs the checks of a repository. They need the delivered files, which the bundle names only by digest. */
  checks?: { launcher: Launcher; tree?: DeliveredTree; dependencies: CheckMaterials["dependencies"] };
  /** The replaying evaluator; defaults to this build's committed evaluator package. */
  evaluator?: EvaluatorIdentity;
  /** Replay a receipt of another evaluator version anyway; the result then says the evaluators differ. */
  allowEvaluatorDifference?: boolean;
}

/**
 * Independently replays an evidence receipt. The caller supplies the trusted receipt digest. Pure criteria are
 * recomputed; execution criteria only when a sandbox runner is supplied. Criteria are reported as not replayed,
 * never as reproduced, when they execute code without a sandbox or depend on hidden material the bundle withholds
 * (participants never receive it). Receipt version 3 binds the evaluator: a replay by a different evaluator is
 * refused unless explicitly allowed, and is then labelled. Recorded results of criteria that used hidden material
 * are sealed to counts; the recomputation is sealed the same way, and when the bundle carries the restricted record
 * (sponsor and reviewer exports) its full results are compared too.
 */
export async function replayCompetitiveEvidence(raw: Record<string, unknown>, expected: string, options: ReplayOptions | { profile: SandboxProfile; runner: SandboxRunner } = {}) {
  const settings: ReplayOptions = "runner" in options ? { sandbox: options as { profile: SandboxProfile; runner: SandboxRunner } } : options;
  const bundle = raw as Bundle;
  const receipt = bundle.receipts?.find(item => item.evidenceHash === expected);
  const { evidenceHash, ...body } = receipt ?? {} as Receipt;
  if (!/^[a-f0-9]{64}$/.test(expected) || evidenceHash !== expected || sha256(canonicalJson(body)) !== expected
    || body.status !== "evaluated" || body.manifestHash !== bundle.manifestHash || sha256(canonicalJson(bundle.manifest)) !== bundle.manifestHash) {
    throw new Error("The evidence or manifest does not match the trusted digest.");
  }
  const artifacts = bundle.artifacts ?? [];
  const descriptors = artifacts.map(({ name, format, sha256 }) => ({ name, format, sha256 }));
  if (sha256(canonicalJson(descriptors)) !== body.bundleHash) throw new Error("The submitted bundle does not match the evidence.");
  const replayer = settings.evaluator ?? committedEvaluator();
  // Under a compatibility record (an agreement committed to an earlier release), the code that produced the results
  // is the executing evaluator the receipt names, not the committed one; a replay must use that code.
  const compatibility = (body.environment as { compatibility?: { executed?: { version: string; digest: string } } } | undefined)?.compatibility;
  const producer = compatibility?.executed ?? body.evaluator ?? null;
  const evaluator = producer ? { committed: body.evaluator ?? null, producer, replayer, matches: producer.digest === replayer.digest } : null;
  if (evaluator && !evaluator.matches && !settings.allowEvaluatorDifference) {
    throw new Error(`The receipt was produced by evaluator ${producer!.version} (${producer!.digest.slice(0, 12)}…); this replayer is ${replayer.version} (${replayer.digest.slice(0, 12)}…). Use the matching evaluator, or allow the difference to compare anyway.`);
  }
  const hidden = new Set((body.hiddenMaterials ?? []).map(item => item.name));
  const withheld = new Set<string>();
  for (const input of body.inputs ?? []) {
    const present = bundle.inputs?.find(item => item.name === input.name);
    if (!present && hidden.has(input.name)) { withheld.add(input.name); continue; }
    if (!present) throw new Error(`Committed input ${input.name} is missing or altered.`);
    if (input.commitment) {
      // Schema-4 hidden material: the bundle's salt (sponsor and reviewers only) must open the committed commitment.
      const salt = bundle.hiddenSalts?.find(item => item.name === input.name)?.salt;
      if (!salt || !/^[a-f0-9]{64}$/.test(salt) || hiddenCommitment(Buffer.from(salt, "hex"), Buffer.from(present.base64, "base64")) !== input.commitment) {
        throw new Error(`Committed input ${input.name} is missing or altered.`);
      }
    } else if (present.sha256 !== input.sha256) throw new Error(`Committed input ${input.name} is missing or altered.`);
  }
  const criteria = bundle.manifest!.criteria;
  const needs = (criterion: EvaluationInput["criteria"][number]) => inputsFor([criterion]);
  const canRun = (criterion: EvaluationInput["criteria"][number]) => {
    const check = checkNeeds(criterion);
    if (!check) return !needsSandbox(criterion.method) || settings.sandbox !== undefined;
    return settings.checks !== undefined && (!check.runsSubmission || settings.checks.tree !== undefined) && check.dependencies.every(name => settings.checks!.dependencies.has(name));
  };
  const notReplayed = criteria.filter(criterion => !canRun(criterion) || needs(criterion).some(name => withheld.has(name))).map(item => item.id);
  const replayable = criteria.filter(criterion => !notReplayed.includes(criterion.id));
  const recorded = (body.results ?? []) as CriterionResult[];
  const sealed = new Set(body.restricted?.criteria ?? []);
  const record = bundle.restricted?.find(item => item.attempt === body.attempt && typeof item.digest === "string" && item.digest === body.restricted?.digest);
  if (record) {
    const { digest: _digest, ...content } = record;
    if (sha256(canonicalJson(content)) !== body.restricted!.digest) throw new Error("The restricted record does not match the receipt.");
  }
  let replayed: CriterionResult[] = [];
  // The bundle names change sets and files by digest only. Their criteria are judged by people, so nothing is recomputed.
  const large = artifacts.filter(item => isLarge(item.format));
  const byPeople = largeResults(replayable, large);
  const computed = replayable.filter(criterion => !byPeople.some(result => result.criterion === criterion.id) && !checkNeeds(criterion));
  if (computed.length) {
    const input: EvaluationInput = { criteria: computed, artifacts: artifacts.filter(item => !isLarge(item.format)), inputs: bundle.inputs };
    const pure = evaluatePure(input);
    replayed = settings.sandbox ? (await evaluateSubmission(input, pure, settings.sandbox.profile, settings.sandbox.runner)).results : pure;
  }
  replayed.push(...byPeople);
  for (const criterion of replayable.filter(checkNeeds)) {
    const artifact = artifacts.find(item => item.name === criterion.deliverable)!;
    const { result } = await evaluateCheck(criterion, { artifactHash: artifact.sha256, tree: settings.checks!.tree, ...(isLarge(artifact.format) ? {} : { content: Buffer.from(artifact.base64, "base64") }) },
      { inputs: new Map((bundle.inputs ?? []).map(item => [item.name, Buffer.from(item.base64, "base64")])), dependencies: settings.checks!.dependencies, images: bundle.manifest!.verification?.environment?.checks?.images ?? {} }, settings.checks!.launcher);
    replayed.push(result);
  }
  const mismatched: { criterion: string; recorded: CriterionResult | null; replayed: CriterionResult | null }[] = [];
  for (const criterion of replayable) {
    const before = recorded.find(item => item.criterion === criterion.id) ?? null;
    let after: CriterionResult | null = replayed.find(item => item.criterion === criterion.id) ?? null;
    if (after && before && !("cause" in before)) { const { cause: _cause, ...rest } = after; after = rest; }
    const full = after;
    if (after && sealed.has(criterion.id)) after = sealedResult(after, { keepCompared: typeof before?.details?.compared === "number" });
    if (canonicalJson(after) !== canonicalJson(before)) { mismatched.push({ criterion: criterion.id, recorded: before, replayed: after }); continue; }
    const restrictedResult = record?.results?.find(item => item.criterion === criterion.id);
    if (restrictedResult && canonicalJson(full) !== canonicalJson(restrictedResult)) mismatched.push({ criterion: criterion.id, recorded: restrictedResult, replayed: full });
  }
  if (mismatched.length) throw new ReplayMismatch(mismatched);
  return { evidenceHash: expected, manifestHash: bundle.manifestHash, results: recorded, reproduced: replayable.map(item => item.id), notReplayed,
    ...(withheld.size ? { withheld: [...withheld].sort() } : {}), ...(evaluator ? { evaluator } : {}),
    ...(record ? { restrictedVerified: true } : {}) };
}
