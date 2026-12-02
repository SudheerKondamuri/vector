import { canonicalJson, parseStrictJson, sha256 } from "../vector/canonical.ts";
import { ARTIFACT_FORMATS, type ArtifactFormat } from "./types.ts";

export function decodeArtifact(value: unknown) {
  if (typeof value !== "string" || value.length === 0 || value.length > 1398104 || value.length % 4) throw new Error("Invalid artifact size or encoding.");
  const data = Buffer.from(value, "base64");
  if (data.length > 1048576 || data.toString("base64") !== value) throw new Error("Invalid artifact size or encoding.");
  return data;
}

export function artifactText(content: Buffer) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(content);
  if (!text.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text)) throw new Error("The file is not safe UTF-8 text.");
  return text;
}

function csvResult(text: string) {
  let fields = 1;
  let width = 0;
  let rows = 0;
  let mode: "start" | "bare" | "quoted" | "closed" = "start";
  function finishRow() {
    if (width && width !== fields) throw new Error("CSV rows have different widths.");
    width = fields;
    fields = 1;
    rows++;
  }
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (mode === "quoted") {
      if (character === '"' && text[index + 1] === '"') index++;
      else if (character === '"') mode = "closed";
      continue;
    }
    if (character === ",") { fields++; mode = "start"; }
    else if (character === "\n" || (character === "\r" && text[index + 1] === "\n")) {
      if (character === "\r") index++;
      finishRow(); mode = "start";
    } else if (character === '"' && mode === "start") mode = "quoted";
    else if (character === '"' || character === "\r" || mode === "closed") throw new Error("CSV quoting is malformed.");
    else mode = "bare";
  }
  if (mode === "quoted") throw new Error("CSV has an unclosed quoted field.");
  if (!text.endsWith("\n")) finishRow();
  if (!rows) throw new Error("CSV has no rows.");
  return rows;
}

export function automatedCriterion(method: string, format: ArtifactFormat, content: Buffer) {
  if (method !== "artifact-format@1" && method !== "json-array-length@1") throw new Error("Unsupported automated adapter.");
  const fail = (summary: string) => ({ status: "failed", summary } as const);
  const pass = (summary: string) => ({ status: "passed", summary } as const);
  try {
    const text = artifactText(content);
    if (method === "json-array-length@1") {
      const array = parseStrictJson(text);
      if (format !== "json" || !Array.isArray(array)) return fail("The artifact must be a top-level JSON array.");
      return { ...pass("Measured the number of elements in a strict JSON array."), metric: array.length };
    }
    if (format === "json") parseStrictJson(text);
    if (format === "csv") csvResult(text);
    if (format === "unified-diff" && !/^--- [^\r\n]+\r?\n\+\+\+ [^\r\n]+\r?\n@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(text)) return fail("The file has no recognizable unified diff hunk.");
    return pass(`Passed the declared ${format} format check. Contents were treated as inert text.`);
  } catch {
    return fail(`The bytes do not satisfy the declared ${format} structure.`);
  }
}

export interface EvaluationInput {
  criteria: { id: string; method: string; deliverable: string }[];
  artifacts: { name: string; format: ArtifactFormat; sha256: string; base64: string }[];
}

export function evaluateCriteria({ criteria, artifacts }: EvaluationInput) {
  if (!Array.isArray(criteria) || criteria.length > 20 || !Array.isArray(artifacts) || artifacts.length > 20) throw new Error("Invalid evidence input.");
  const files = new Map(artifacts.map(item => {
    const bytes = decodeArtifact(item.base64);
    if (!ARTIFACT_FORMATS.includes(item.format) || sha256(bytes) !== item.sha256) throw new Error("Artifact integrity check failed.");
    return [item.name, { ...item, bytes }];
  }));
  return criteria.map(criterion => {
    const file = files.get(criterion.deliverable);
    if (!file) throw new Error("Declared evidence artifact is missing.");
    const result = criterion.method === "sponsor-review@1"
      ? { status: "pending-human-review", summary: "This criterion requires an accountable human assessment." }
      : automatedCriterion(criterion.method, file.format, file.bytes);
    return { criterion: criterion.id, method: criterion.method, artifactHash: file.sha256, ...result };
  });
}

export function replayCompetitiveEvidence(bundle: Record<string, unknown>, expected: string) {
  const receipts = bundle.receipts as Record<string, unknown>[];
  const { evidenceHash, ...receipt } = receipts?.[0] ?? {};
  if (!/^[a-f0-9]{64}$/.test(expected) || evidenceHash !== expected || sha256(canonicalJson(receipt)) !== expected
    || receipt.status !== "evaluated" || receipt.manifestHash !== bundle.manifestHash || sha256(canonicalJson(bundle.manifest)) !== bundle.manifestHash) {
    throw new Error("The evidence or manifest does not match the trusted digest.");
  }
  const manifest = bundle.manifest as { criteria: EvaluationInput["criteria"] };
  const artifacts = bundle.artifacts as EvaluationInput["artifacts"];
  const descriptors = artifacts.map(({ name, format, sha256 }) => ({ name, format, sha256 }));
  if (sha256(canonicalJson(descriptors)) !== receipt.bundleHash) throw new Error("The submitted bundle does not match the evidence.");
  const results = evaluateCriteria({ criteria: manifest.criteria, artifacts });
  if (canonicalJson(results) !== canonicalJson(receipt.results)) throw new Error("The replay did not reproduce the recorded results.");
  return { evidenceHash: expected, manifestHash: bundle.manifestHash, results };
}
