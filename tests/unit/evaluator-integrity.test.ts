/**
 * Evaluator fingerprint integrity and historical compatibility, without a database:
 * - an attempt runs from a private snapshot of the exact bytes it measured, so changing the source tree between
 *   measuring and running cannot change the code that runs;
 * - a worker refuses to evaluate when the evaluator modules it already loaded no longer match the files on disk;
 * - agreements committed to earlier releases are evaluated only where the lineage records the current code as that
 *   release's code; quarantined criteria are never run or re-judged.
 */
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { evaluateAttempt, type Engine } from "../../lib/competitive/jobs";
import { buildCommitment } from "../../lib/competitive/commitment";
import { changedSinceLoad, committedEvaluator, EVALUATOR_FILES, liveEvaluator, snapshotEvaluator } from "../../lib/verification/evaluator";
import { EVALUATOR_LINEAGE, releaseOf } from "../../lib/verification/evaluator-lineage";
import { evaluatePure, type EvaluationInput } from "../../lib/verification/engine";

const temporary: string[] = [];
const scratch = () => { const path = mkdtempSync(join(tmpdir(), "vector-integrity-")); temporary.push(path); return path; };
afterEach(() => { for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true }); });

/** A copy of the repository's evaluator files that a test may tamper with. */
function evaluatorTree() {
  const root = scratch();
  for (const path of EVALUATOR_FILES) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(path, join(root, path));
  }
  writeFileSync(join(root, "package.json"), '{"type":"module"}\n');
  return root;
}

const encode = (name: string, format: string, text: string) =>
  ({ name, format: format as "json", sha256: createHash("sha256").update(text).digest("hex"), base64: Buffer.from(text).toString("base64") });
const input: EvaluationInput = {
  criteria: [{ id: "shape", method: "artifact-format@1", deliverable: "answer.json" }],
  artifacts: [encode("answer.json", "json", "[1,2]")],
};

describe("evaluator snapshots", () => {
  it("runs the measured bytes even when the source tree changes after measuring", async () => {
    const root = evaluatorTree();
    const snapshot = await snapshotEvaluator(root, scratch());
    try {
      expect(snapshot.identity).toEqual(liveEvaluator(root));
      // Tamper with an evaluator module after the attempt measured it.
      writeFileSync(join(root, "lib/verification/adapters.ts"), '\nthrow new Error("tampered evaluator");\n', { flag: "a" });
      expect(liveEvaluator(root).digest).not.toBe(snapshot.identity.digest);
      const output = JSON.parse(execFileSync(process.execPath, [snapshot.path("worker/competitive-evaluate.ts")], { input: JSON.stringify(input) }).toString("utf8"));
      expect(output).toMatchObject([{ criterion: "shape", status: "passed" }]);
      // The tampered tree itself would fail: the snapshot is what ran.
      expect(() => execFileSync(process.execPath, [join(root, "worker/competitive-evaluate.ts")], { input: JSON.stringify(input), stdio: "pipe" })).toThrow(/tampered evaluator/);
      // Snapshot files are read-only copies of exactly the measured bytes.
      for (const file of snapshot.identity.files) {
        const path = join(snapshot.directory, file.path);
        expect(statSync(path).mode & 0o222).toBe(0);
        expect(createHash("sha256").update(execFileSync("cat", [path])).digest("hex")).toBe(file.sha256);
      }
    } finally { await snapshot.dispose(); }
    expect(existsSync(snapshot.directory)).toBe(false);
  });

  it("detects in-process evaluator modules that changed after the worker loaded them", () => {
    const root = evaluatorTree();
    const loaded = liveEvaluator(root);
    expect(changedSinceLoad(loaded, liveEvaluator(root))).toEqual([]);
    // Per-attempt files (sandbox entry files, the evaluator child) are snapshotted, so they may change between attempts.
    writeFileSync(join(root, "lib/verification/sandbox-harness.mjs"), "// changed\n", { flag: "a" });
    writeFileSync(join(root, "worker/competitive-evaluate.ts"), "// changed\n", { flag: "a" });
    expect(changedSinceLoad(loaded, liveEvaluator(root))).toEqual([]);
    writeFileSync(join(root, "lib/verification/engine.ts"), "// changed\n", { flag: "a" });
    expect(changedSinceLoad(loaded, liveEvaluator(root))).toEqual(["lib/verification/engine.ts"]);
  });

  it("refuses an attempt when the loaded modules no longer match the files it would measure", async () => {
    const root = evaluatorTree();
    const base = scratch();
    const engine: Engine = { pure: async value => evaluatePure(value), sandbox: async () => { throw new Error("not used"); }, profile: () => null,
      snapshot: () => snapshotEvaluator(root, base), loaded: liveEvaluator(root) };
    const fine = await evaluateAttempt({ input } as never, engine);
    expect(fine).toMatchObject({ status: "evaluated", results: [{ criterion: "shape", status: "passed" }] });
    writeFileSync(join(root, "lib/verification/engine.ts"), "// changed\n", { flag: "a" });
    const refused = await evaluateAttempt({ input } as never, engine);
    expect(refused).toMatchObject({ status: "execution-error", code: "evaluator-mismatch", results: [{ status: "execution-error", cause: "environment-defect" }] });
    expect(refused.diagnostic).toMatch(/Restart the worker/);
    // Every attempt's snapshot is removed afterwards.
    expect(execFileSync("ls", [base]).toString("utf8").trim()).toBe("");
  });
});

describe("evaluator lineage", () => {
  it("lists every earlier release once, never the current one", () => {
    const digests = EVALUATOR_LINEAGE.map(release => release.digest);
    expect(new Set(digests).size).toBe(digests.length);
    expect(digests).not.toContain(committedEvaluator().digest);
    expect(releaseOf(null)?.version).toBe("unversioned");
    expect(releaseOf("f".repeat(64))).toBeNull();
  });

  it("quarantines node-test@1 where its results were forgeable and keeps unchanged methods compatible", () => {
    const status = (digest: string | null, method: string, config?: unknown) => releaseOf(digest)!.rule({ method, config }).status;
    expect(status(null, "node-test@1")).toBe("quarantined");
    expect(status(null, "json-schema@1")).toBe("compatible");
    expect(status("867205979afcb0d4fd4fad52f0f1cfa479e97470c692b0ed48c932363c18e928", "node-test@1")).toBe("quarantined");
    expect(status("22bfba03713f09d60c92b4466eeca73ea4fde27927e59b6adeac6987df78942e", "node-test@1")).toBe("quarantined");
    expect(status("047e1a0dab69db9b26e22da0cdbda993146dc7c9e6063afcca9195424b986be0", "node-test@1")).toBe("compatible");
    expect(status("047e1a0dab69db9b26e22da0cdbda993146dc7c9e6063afcca9195424b986be0", "output-match@1", { expected: "e" })).toBe("quarantined");
    const v120 = "452d26f46c7e96dd24b67eb4887bd160c035da7c174ee8092081aca18b12f527";
    expect(status(v120, "output-match@1", { expected: "e", ignoreOrder: true })).toBe("compatible");
    expect(status(v120, "output-match@1", { expected: "e", ignoreOrder: true, absoluteTolerance: 1 })).toBe("quarantined");
    expect(status(v120, "output-match@1", { expected: "e", absoluteTolerance: 1 })).toBe("compatible");
    expect(status(v120, "node-test@1")).toBe("compatible");
  });

  const criteria = [{ id: "shape", method: "artifact-format@1", deliverable: "answer.json" },
    { id: "close", method: "output-match@1", deliverable: "answer.json", config: { expected: "expected.json", ignoreOrder: true, absoluteTolerance: 1 } }];
  const expected = encode("expected.json", "json", "[1,2]");
  const committedTo = (digest: string, version: string) => {
    const commitment = buildCommitment(criteria, [{ name: "expected.json", sha256: expected.sha256, sizeBytes: 5 }], null, () => "[1,2]",
      [{ name: "answer.json", format: "json" }]);
    return { ...commitment, evaluator: { id: "vector-evaluators", version, digest } };
  };
  const evaluation: EvaluationInput = { criteria, artifacts: [encode("answer.json", "json", "[2,0]")], inputs: [expected] };
  const engine = (calls: EvaluationInput[]): Engine => ({ pure: async value => { calls.push(value); return evaluatePure(value); },
    sandbox: async () => { throw new Error("not used"); }, profile: () => null });

  it("evaluates compatible criteria of an earlier release, quarantines the rest and records both evaluators", async () => {
    const calls: EvaluationInput[] = [];
    const outcome = await evaluateAttempt({ input: evaluation, commitment: committedTo("452d26f46c7e96dd24b67eb4887bd160c035da7c174ee8092081aca18b12f527", "1.2.0") } as never, engine(calls));
    // The quarantined criterion never reaches the evaluator.
    expect(calls.map(call => call.criteria.map(item => item.id))).toEqual([["shape"]]);
    expect(outcome.results).toMatchObject([{ criterion: "shape", status: "passed" },
      { criterion: "close", status: "execution-error", code: "evaluator-quarantined", cause: "adapter-defect" }]);
    expect(outcome.results[1].summary).toMatch(/not re-judged by newer code/);
    expect(outcome.environment).toMatchObject({ compatibility: { lineage: "vector-evaluator-lineage@1", committed: { version: "1.2.0" },
      executed: { digest: liveEvaluator().digest }, criteria: { shape: { status: "compatible" }, close: { status: "quarantined" } } } });
  });

  it("evaluates every criterion of an agreement committed to the current evaluator, with the corrected matching", async () => {
    const current = committedEvaluator();
    const outcome = await evaluateAttempt({ input: evaluation, commitment: committedTo(current.digest, current.version) } as never, engine([]));
    expect(outcome).toMatchObject({ status: "evaluated", results: [{ status: "passed" }, { criterion: "close", status: "passed" }] });
    expect(outcome.environment).not.toHaveProperty("compatibility");
  });

  it("refuses an agreement committed to a release the lineage does not know", async () => {
    const outcome = await evaluateAttempt({ input: evaluation, commitment: committedTo("e".repeat(64), "9.9.9") } as never, engine([]));
    expect(outcome).toMatchObject({ status: "execution-error", code: "evaluator-mismatch" });
  });
});
