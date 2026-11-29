import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { canonicalJson, commitment, parseStrictJson, sha256 } from "../../lib/vector/canonical";
import { buildEvidenceBundle, compareEvidence, replayEvidenceBundle, validateEvidenceBundle, type EvidenceBundle } from "../../lib/vector/evidence";
import { referenceMetadata, RUNNER_LIMITS, runBoundedProcess, runVerification, type VectorRunResult } from "../../lib/vector/runner";
import { getReferenceBundle } from "../../lib/pilot-verifier/reference";

function manifest() {
  const metadata = referenceMetadata("development-reference");
  return { schemaVersion: 1, taskId: "evidence-test", inputs: { sourceSha256: metadata.sourceSha256, sourcePath: metadata.sourcePath, baseCommit: metadata.baseCommit }, adapter: { id: metadata.id, sourceDigest: metadata.sourceDigest, dependencyDigest: metadata.dependencyDigest, imageDigest: metadata.imageDigest }, acceptance: { minImprovementPct: 10 }, environment: { architecture: metadata.architecture, compiler: metadata.compiler, seed: 0, locale: "C", timezone: "UTC" }, limits: RUNNER_LIMITS };
}

describe("canonical manifest commitments", () => {
  it("uses RFC8785 byte encoding, Unicode UTF16 sort order, and ECMAScript numbers", () => {
    expect(canonicalJson({ z: -0, a: [1e30, 0.000001, "€\n"] })).toBe('{"a":[1e+30,0.000001,"€\\n"],"z":0}');
    expect(commitment({ b: 2, a: 1 })).toBe(commitment({ a: 1, b: 2 }));
    expect(canonicalJson({ "דּ": 1, "😀": 2 })).toBe('{"😀":2,"דּ":1}');
  });
  it.each(['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"nested":{"k":true,"k":false}}', '{"x":1e999}', '{"x":"\\ud800"}', '[1,]', '{"a":1} null'])("rejects ambiguous or unsupported JSON %s", (input) => {
    expect(() => parseStrictJson(input)).toThrow();
  });
  it("preserves __proto__ as data without invoking setters", () => {
    const value = parseStrictJson('{"__proto__":{"polluted":true},"x":1}');
    expect(canonicalJson(value)).toBe('{"__proto__":{"polluted":true},"x":1}');
    expect(Object.prototype).not.toHaveProperty("polluted");
  });
  it.each([NaN, Infinity, undefined, BigInt(1), new Date(), [undefined], [, 1], { key: undefined }])("rejects non-JSON values", (value) => {
    expect(() => canonicalJson(value)).toThrow();
  });
});

describe("portable committed evidence", () => {
  let original: VectorRunResult; let bundle: EvidenceBundle;
  beforeAll(async () => {
    const input = manifest(); const patch = getReferenceBundle().patch;
    original = await runVerification({ manifest: input, patch, mode: "development-reference" });
    bundle = buildEvidenceBundle({ manifest: input, patch, evidence: original });
  }, 40_000);

  it("records a completed reference run and exports actual checks, source, locked dependencies, and raw logs", () => {
    expect(original.outcome).toBe("passed");
    expect(original.runner.isolation).toContain("no OS");
    const verified = validateEvidenceBundle(bundle, bundle.root);
    expect(verified.result.checks.length).toBeGreaterThan(30);
    expect(verified.result.metrics).toHaveLength(15);
    expect(verified.materials["package-lock.json"]).toContain('"integrity"');
    expect(verified.materials["verifier/reference.Dockerfile"]).toContain("@sha256:");
    expect(bundle.files["logs/0000.txt"]).toContain("baselineSourceSha256");
  });
  it("independently replays the exported bytes without original task/submission database state", async () => {
    const replayed = await replayEvidenceBundle(JSON.parse(JSON.stringify(bundle)), { expectedRoot: bundle.root, mode: "development-reference" });
    expect(replayed.outcome).toBe("passed");
    expect(compareEvidence(original, replayed)).toEqual({ diagnosis: "matching", matches: true, differences: [] });
  }, 40_000);
  it("requires a trusted external root and rejects a self-consistent rewritten bundle", () => {
    expect(() => validateEvidenceBundle(bundle, "")).toThrow(/trusted external/);
    const altered = structuredClone(bundle);
    altered.files["artifact.patch"] += "\n";
    altered.index["artifact.patch"] = `sha256:${sha256(altered.files["artifact.patch"])}`;
    altered.root = commitment({ schemaVersion: 1, index: altered.index });
    expect(() => validateEvidenceBundle(altered, bundle.root)).toThrow(/trusted submission/);
  });
  it("detects missing material and mutated logs before executing anything", () => {
    const missing = structuredClone(bundle); delete missing.files["replay/package-lock.json"];
    expect(() => validateEvidenceBundle(missing, bundle.root)).toThrow(/Missing committed/);
    const changed = structuredClone(bundle); changed.files["logs/0000.txt"] += "faked result";
    expect(() => validateEvidenceBundle(changed, bundle.root)).toThrow(/differs from its commitment/);
  });
  it("only ignores predeclared run metadata, preserving check and metric disagreements", () => {
    const repeat = structuredClone(original); repeat.generatedAt = "2040-01-01T00:00:00Z"; repeat.resources.elapsedMs += 500;
    expect(compareEvidence(original, repeat).diagnosis).toBe("matching");
    repeat.metrics[0].candidate++;
    expect(compareEvidence(original, repeat).diagnosis).toBe("check-disagreement");
    repeat.environment.compiler = "different";
    expect(compareEvidence(original, repeat).diagnosis).toBe("environment-mismatch");
    repeat.manifestHash = `sha256:${"0".repeat(64)}`;
    expect(compareEvidence(original, repeat).diagnosis).toBe("input-policy-mismatch");
  });
  it("classifies unavailable execution environments as inconclusive rather than failed software", async () => {
    const input = manifest(); input.adapter.imageDigest = `sha256:${"0".repeat(64)}`;
    const result = await runVerification({ manifest: input, patch: getReferenceBundle().patch, mode: "development-reference" });
    expect(result.outcome).toBe("inconclusive");
    expect(result.reason).toMatch(/Environment mismatch/);
    expect(result.metrics).toEqual([]);
  });
  it("records a normal completed behavioral failure as failed", async () => {
    const patch = getReferenceBundle().patch.replace("+                total += i;", "+                total += 1;");
    const result = await runVerification({ manifest: manifest(), patch, mode: "development-reference" });
    expect(result.outcome).toBe("failed");
    expect(result.checks.some((check) => !check.passed && check.name.startsWith("Behavior"))).toBe(true);
  }, 40_000);
});

describe("host runner resource enforcement", () => {
  it("kills output abuse and preserves only a bounded raw prefix for diagnosis", async () => {
    const error = await runBoundedProcess(process.execPath, ["-e", "process.stdout.write('x'.repeat(262144));setInterval(()=>{},1000)"], process.cwd(), "").catch((value: unknown) => value) as Error & { stdout: string; outputBytes: number };
    expect(error.message).toMatch(/output limit/);
    expect(Buffer.byteLength(error.stdout)).toBeLessThanOrEqual(RUNNER_LIMITS.outputBytes);
    expect(error.outputBytes).toBeGreaterThan(RUNNER_LIMITS.outputBytes);
  });
  it.skipIf(process.platform !== "linux")("times out and kills descendant processes in the same run", async () => {
    const source = "const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(child.pid);setInterval(()=>{},1000)";
    const error = await runBoundedProcess(process.execPath, ["-e", source], process.cwd(), "", 1000).catch((value: unknown) => value) as Error & { stdout: string };
    expect(error.message).toMatch(/timeout/);
    const pid = Number(error.stdout.trim()); expect(pid).toBeGreaterThan(0);
    try { expect(readFileSync(`/proc/${pid}/stat`, "utf8").split(" ")[2]).toBe("Z"); }
    catch (failure) { if ((failure as NodeJS.ErrnoException).code !== "ENOENT") throw failure; }
  });
});
