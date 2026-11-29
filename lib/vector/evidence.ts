import type { PilotEvidence } from "../pilot-types.ts";
import { canonicalJson, commitment, parseStrictJson, sha256 } from "./canonical.ts";
import { MATERIAL_PATHS, referenceMaterials, runVerification, RUNNER_LIMITS, type RunnerMode, type VectorRunResult } from "./runner.ts";

export type EvidenceBundle = {
  schemaVersion: 1;
  root: string;
  files: Record<string, string>;
  index: Record<string, string>;
};
export type EvidenceDiagnosis = "matching" | "input-policy-mismatch" | "missing-material" | "environment-mismatch" | "check-disagreement" | "inconclusive";
export class EvidenceError extends Error {
  readonly code: string;
  readonly diagnosis: EvidenceDiagnosis;
  constructor(code: string, message: string, diagnosis: EvidenceDiagnosis = "input-policy-mismatch") { super(message); this.code = code; this.diagnosis = diagnosis; }
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new EvidenceError("invalid_evidence", `${label} must be an object`);
  return value as Record<string, unknown>;
}

export function normalizeEvidence(manifest: Record<string, unknown>, evidence: PilotEvidence | VectorRunResult): VectorRunResult {
  if ("schemaVersion" in evidence) return evidence;
  const inconclusive = evidence.outcome === "recorded" || evidence.checks.some((check) => !check.passed && /Bounded reference worker completion|runner.*completion/i.test(check.name));
  return {
    schemaVersion: 1, manifestHash: commitment(manifest), artifactHash: `sha256:${evidence.artifactHash}`,
    inputHash: `sha256:${object(manifest.inputs, "Manifest inputs").sourceSha256}`,
    outcome: inconclusive ? "inconclusive" : evidence.outcome === "passed" ? "passed" : "failed",
    reason: inconclusive ? "Legacy evidence did not establish a completed independent run" : "Imported controlled reference evidence",
    checks: evidence.checks.map((check) => ({ ...check, id: `check-${sha256(check.name).slice(0, 16)}` })),
    metrics: evidence.metrics, logs: evidence.logs,
    environment: { description: evidence.environment, engine: evidence.engine },
    runner: { mode: "development-reference", identity: evidence.source, isolation: "Legacy controlled development process; no OS sandbox" },
    resources: { elapsedMs: evidence.elapsedMs, outputBytes: Buffer.byteLength(evidence.logs.join("\n")), limits: RUNNER_LIMITS }, generatedAt: evidence.generatedAt
  };
}

export function buildEvidenceBundle(options: { manifest: Record<string, unknown>; patch: string; evidence: PilotEvidence | VectorRunResult; reviewHistory?: unknown[] }): EvidenceBundle {
  const result = normalizeEvidence(options.manifest, options.evidence);
  if (result.manifestHash !== commitment(options.manifest) || result.artifactHash !== `sha256:${sha256(options.patch)}`) throw new EvidenceError("commitment_mismatch", "Result is not bound to the supplied manifest and artifact");
  const files: Record<string, string> = {
    "manifest.json": canonicalJson(options.manifest), "artifact.patch": options.patch,
    "result.json": canonicalJson(result), "review-history.json": canonicalJson(options.reviewHistory ?? []),
    "replay-policy.json": canonicalJson({ schemaVersion: 1, hash: "sha256", encoding: "UTF-8", canonicalization: "RFC8785", dependencyPreparation: "Build verifier/reference.Dockerfile from the committed package-lock.json before offline execution. A clean host needs the committed image digest or the exact locked dependency installation.", normalizedFields: ["generatedAt", "resources.elapsedMs", "resources.outputBytes", "runner.identity", "logs[worker-proof].elapsedMs"], expectedRoot: "Required external submission or review commitment; never use this bundle's own root as the trust anchor." })
  };
  for (const [path, content] of Object.entries(referenceMaterials())) files[`replay/${path}`] = content;
  result.logs.forEach((log, index) => { files[`logs/${String(index).padStart(4, "0")}.txt`] = log; });
  const index = Object.fromEntries(Object.entries(files).map(([path, content]) => [path, `sha256:${sha256(content)}`]));
  return { schemaVersion: 1, root: commitment({ schemaVersion: 1, index }), files, index };
}

export function validateEvidenceBundle(value: unknown, expectedRoot: string): { bundle: EvidenceBundle; manifest: Record<string, unknown>; result: VectorRunResult; patch: string; materials: Record<string, string> } {
  if (!/^sha256:[a-f0-9]{64}$/.test(expectedRoot ?? "")) throw new EvidenceError("expected_root_required", "A trusted external sha256 evidence root is required before replay");
  const envelope = object(value, "Bundle");
  const files = object(envelope.files, "Bundle files"); const index = object(envelope.index, "Bundle index");
  if (envelope.schemaVersion !== 1 || Object.keys(envelope).some((key) => !["schemaVersion", "root", "files", "index"].includes(key))) throw new EvidenceError("invalid_evidence", "Unsupported evidence envelope");
  if (envelope.root !== expectedRoot || commitment({ schemaVersion: 1, index }) !== expectedRoot) throw new EvidenceError("root_mismatch", "Evidence root differs from the trusted submission/review commitment");
  if (Object.keys(files).length > 256 || canonicalJson(envelope).length > 8 * 1024 * 1024) throw new EvidenceError("invalid_evidence", "Bundle exceeds its size or file-count bound");
  const missing = Object.keys(index).filter((path) => !Object.hasOwn(files, path));
  if (missing.length) throw new EvidenceError("missing_material", `Missing committed files: ${missing.join(", ")}`, "missing-material");
  for (const [path, content] of Object.entries(files)) {
    if (!/^[A-Za-z0-9_-][A-Za-z0-9_./-]*$/.test(path) || path.split("/").some((part) => !part || part === "." || part === "..")) throw new EvidenceError("invalid_path", "Bundle contains a noncanonical relative file path");
    if (typeof content !== "string" || !Object.hasOwn(index, path) || index[path] !== `sha256:${sha256(content)}`) throw new EvidenceError("file_hash_mismatch", `Evidence file differs from its commitment: ${path}`, path.startsWith("replay/") ? "environment-mismatch" : "input-policy-mismatch");
  }
  for (const path of ["manifest.json", "artifact.patch", "result.json", "review-history.json", "replay-policy.json", ...MATERIAL_PATHS.map((path) => `replay/${path}`)]) {
    if (typeof files[path] !== "string") throw new EvidenceError("missing_material", `Required evidence material missing: ${path}`, "missing-material");
  }
  const manifest = object(parseStrictJson(files["manifest.json"] as string), "Manifest");
  if (canonicalJson(manifest) !== files["manifest.json"]) throw new EvidenceError("invalid_manifest", "Manifest bytes are not canonical JSON");
  const result = parseRunResult(parseStrictJson(files["result.json"] as string));
  const patch = files["artifact.patch"] as string;
  if (result.manifestHash !== commitment(manifest) || result.artifactHash !== `sha256:${sha256(patch)}`) throw new EvidenceError("commitment_mismatch", "Result manifest/artifact commitments do not match exported inputs");
  const materials = Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith("replay/")).map(([path, content]) => [path.slice(7), content as string]));
  const inputs = object(manifest.inputs, "Manifest inputs");
  if (typeof inputs.sourcePath !== "string" || typeof inputs.sourceSha256 !== "string" || sha256(materials[`fixtures/reference/${inputs.sourcePath}`] ?? "") !== inputs.sourceSha256 || result.inputHash !== `sha256:${inputs.sourceSha256}`) throw new EvidenceError("input_mismatch", "Exported snapshot differs from the manifest source commitment");
  if (result.logs.some((log, index) => files[`logs/${String(index).padStart(4, "0")}.txt`] !== log)) throw new EvidenceError("missing_material", "Raw log files do not match the execution result", "missing-material");
  return { bundle: envelope as unknown as EvidenceBundle, manifest, result, patch, materials };
}

export function parseRunResult(value: unknown): VectorRunResult {
  const result = object(value, "Execution result");
  if (result.schemaVersion !== 1 || !["passed", "failed", "inconclusive"].includes(String(result.outcome)) || ![result.manifestHash, result.artifactHash, result.inputHash].every((hash) => typeof hash === "string" && /^sha256:[a-f0-9]{64}$/.test(hash)) || !Array.isArray(result.checks) || !Array.isArray(result.metrics) || !Array.isArray(result.logs) || !result.logs.every((log) => typeof log === "string")) throw new EvidenceError("invalid_result", "Invalid execution result schema");
  const ids = new Set<string>();
  for (const entry of result.checks) {
    const check = object(entry, "Check");
    if (typeof check.id !== "string" || ids.has(check.id) || typeof check.name !== "string" || typeof check.passed !== "boolean" || typeof check.detail !== "string") throw new EvidenceError("invalid_result", "Invalid or duplicate check");
    ids.add(check.id);
  }
  const names = new Set<string>();
  for (const entry of result.metrics) {
    const metric = object(entry, "Metric");
    if (typeof metric.name !== "string" || names.has(metric.name) || ![metric.baseline, metric.candidate, metric.improvementPct].every((number) => typeof number === "number" && Number.isFinite(number))) throw new EvidenceError("invalid_result", "Invalid or duplicate metric");
    names.add(metric.name);
  }
  object(result.environment, "Environment"); object(result.runner, "Runner"); object(result.resources, "Resources");
  return result as VectorRunResult;
}

export async function replayEvidenceBundle(bundle: unknown, options: { expectedRoot: string; mode?: RunnerMode; image?: string }): Promise<VectorRunResult> {
  const verified = validateEvidenceBundle(bundle, options.expectedRoot);
  return runVerification({ manifest: verified.manifest, patch: verified.patch, materials: verified.materials, mode: options.mode, image: options.image });
}

export function compareEvidence(originalInput: unknown, replayedInput: unknown): { diagnosis: EvidenceDiagnosis; matches: boolean; differences: string[] } {
  const original = parseRunResult(originalInput); const replayed = parseRunResult(replayedInput);
  const mismatch = (diagnosis: EvidenceDiagnosis, differences: string[]) => ({ diagnosis, matches: false, differences });
  const inputs = ["manifestHash", "artifactHash", "inputHash"] as const;
  const differingInputs = inputs.filter((key) => original[key] !== replayed[key]);
  if (differingInputs.length) return mismatch("input-policy-mismatch", differingInputs);
  if (/missing material|ENOENT|missing.*input|module/i.test(replayed.reason)) return mismatch("missing-material", [replayed.reason]);
  if (canonicalJson(original.environment) !== canonicalJson(replayed.environment)) return mismatch("environment-mismatch", ["Recorded execution environments differ"]);
  if (original.outcome === "inconclusive" || replayed.outcome === "inconclusive") return mismatch("inconclusive", [original.reason, replayed.reason]);
  const sortChecks = (result: VectorRunResult) => [...result.checks].sort((a, b) => a.id.localeCompare(b.id));
  const sortMetrics = (result: VectorRunResult) => [...result.metrics].sort((a, b) => a.name.localeCompare(b.name));
  const differences: string[] = [];
  if (original.outcome !== replayed.outcome) differences.push("Execution verdict differs");
  if (canonicalJson(sortChecks(original)) !== canonicalJson(sortChecks(replayed))) differences.push("Check identifiers, outcomes or recorded details differ");
  if (canonicalJson(sortMetrics(original)) !== canonicalJson(sortMetrics(replayed))) differences.push("Deterministic metrics differ (exact equality required)");
  const deterministicLogs = (result: VectorRunResult) => result.logs.map((log) => {
    try {
      const value = parseStrictJson(log);
      if (value && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>).protocolVersion === 1) {
        const normalized = { ...value } as Record<string, unknown>; delete normalized.elapsedMs;
        return canonicalJson(normalized);
      }
    } catch { /* Plain-text outputs remain significant, byte for byte. */ }
    return log;
  });
  if (canonicalJson(deterministicLogs(original)) !== canonicalJson(deterministicLogs(replayed))) differences.push("Raw outputs differ outside the declared worker elapsed-time normalization");
  return differences.length ? mismatch("check-disagreement", differences) : { diagnosis: "matching", matches: true, differences: [] };
}
