/**
 * Milestones 1.2 to 1.6 without a database: the evaluator identity, output-match@1, failure causes, the schema 3
 * verification commitment, sealed (hidden-material) results, receipt version 3 and replay with withheld material.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ADAPTERS, EvaluatorMaterialError, runPureAdapter } from "../../lib/verification/adapters";
import { causeOfCode, evaluatePure, FAILURE_CAUSES, PARTICIPANT_CAUSES, type EncodedFile } from "../../lib/verification/engine";
import { committedEvaluator, configDigest, liveEvaluator } from "../../lib/verification/evaluator";
import { buildCommitment, checkCommitment, commitmentOf, restrictedCriteria, sealedResult } from "../../lib/competitive/commitment";
import { receiptFor } from "../../lib/competitive/jobs";
import { ReplayMismatch, replayCompetitiveEvidence } from "../../lib/competitive/evaluation";
import { canonicalJson, sha256 } from "../../lib/platform/canonical";

const file = (name: string, format: EncodedFile["format"], text: string, visibility?: "hidden"): EncodedFile =>
  ({ name, format, sha256: sha256(Buffer.from(text)), base64: Buffer.from(text).toString("base64"), ...(visibility ? { visibility } : {}) });
const match = (format: "json" | "csv" | "text", artifact: string, expected: string, config: Record<string, unknown> = {}) =>
  runPureAdapter("output-match@1", format, Buffer.from(artifact), { expected: "expected", ...config }, new Map([["expected", expected]]));

afterEach(() => vi.restoreAllMocks());

describe("evaluator package identity", () => {
  it("seals the digest of the evaluator code on disk (regenerate with scripts/evaluator-digest.mjs --write)", () => {
    const live = liveEvaluator();
    expect(committedEvaluator()).toEqual({ id: live.id, version: live.version, digest: live.digest });
    expect(live.files.map(item => item.path)).toContain("lib/verification/sandbox-runner.mjs");
  });

  it("digests configuration canonically, so key order does not matter and absence is null", () => {
    expect(configDigest({ b: 1, a: [2] })).toBe(configDigest({ a: [2], b: 1 }));
    expect(configDigest(undefined)).toBe(configDigest(null));
    expect(configDigest({ a: 1 })).not.toBe(configDigest({ a: 2 }));
  });
});

describe("output-match@1", () => {
  it("passes equal JSON and reports where values differ without revealing expected values", () => {
    expect(match("json", '{"a":[1,2],"b":"x"}', '{"b":"x","a":[1,2]}')).toMatchObject({ status: "passed", metric: 0 });
    const result = match("json", '{"a":[1,3],"b":"y","c":1}', '{"a":[1,2],"b":"secret"}');
    expect(result).toMatchObject({ status: "failed", metric: 3 });
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(result.details?.locations).toEqual(expect.arrayContaining([{ path: "$", reason: "unexpected field(s): c" }, { path: ".a[1]", reason: "number outside the committed tolerance" }]));
  });

  it("applies the committed absolute and relative tolerances, and nothing more", () => {
    expect(match("json", "[1.004]", "[1]", { absoluteTolerance: 0.005 }).status).toBe("passed");
    expect(match("json", "[1.006]", "[1]", { absoluteTolerance: 0.005 }).status).toBe("failed");
    expect(match("json", "[101]", "[100]", { relativeTolerance: 0.01 }).status).toBe("passed");
    expect(match("json", "[102]", "[100]", { relativeTolerance: 0.01 }).status).toBe("failed");
    expect(match("json", '["1"]', "[1]", { absoluteTolerance: 10 }).status).toBe("failed");
  });

  it("compares as a multiset only when ignoreOrder is committed", () => {
    expect(match("json", "[3,1,2]", "[1,2,3]").status).toBe("failed");
    expect(match("json", "[3,1,2]", "[1,2,3]", { ignoreOrder: true }).status).toBe("passed");
    expect(match("json", "[1,1,2]", "[1,2,2]", { ignoreOrder: true }).status).toBe("failed");
    expect(match("csv", "id,n\n2,b\n1,a\n", "id,n\n1,a\n2,b\n", { ignoreOrder: true }).status).toBe("passed");
    expect(match("csv", "n,id\n2,b\n1,a\n", "id,n\n1,a\n2,b\n", { ignoreOrder: true }).status).toBe("failed");
    expect(match("csv", "id,v\n1,0.5000\n", "id,v\n1,0.5\n").status).toBe("passed");
    // Rows are a multiset, but each row keeps its cells in column order.
    expect(match("csv", "name,age\n30,alice\n", "name,age\nalice,30\n", { ignoreOrder: true }).status).toBe("failed");
    expect(match("csv", "name,age\nbob,40\n", "name,age\nalice,30\nbob,40\n", { ignoreOrder: true }).status).toBe("failed");
  });

  it("finds a one-to-one pairing under a tolerance that greedy pairing misses", () => {
    expect(match("json", "[2,0]", "[1,2]", { ignoreOrder: true, absoluteTolerance: 1 }).status).toBe("passed");
    expect(match("json", "[0,2]", "[1,2]", { ignoreOrder: true, absoluteTolerance: 1 }).status).toBe("passed");
    expect(match("json", "[3,0]", "[1,2]", { ignoreOrder: true, absoluteTolerance: 1 }).status).toBe("passed");
    expect(match("json", "[2,2]", "[1,3]", { ignoreOrder: true, absoluteTolerance: 0.5 }).status).toBe("failed");
    // Overlapping windows: every expected value is within tolerance of two actual values.
    expect(match("json", "[3,1,2,4]", "[1.5,2.5,3.5,0.5]", { ignoreOrder: true, absoluteTolerance: 0.6 }).status).toBe("passed");
    expect(match("json", '[{"v":2},{"v":0}]', '[{"v":1},{"v":2}]', { ignoreOrder: true, absoluteTolerance: 1 }).status).toBe("passed");
    expect(match("csv", "id,v\nb,2\na,0\n", "id,v\na,1\nb,2\n", { ignoreOrder: true, absoluteTolerance: 1 }).status).toBe("passed");
    expect(match("json", "[2,0]", "[1,2]", { ignoreOrder: true, absoluteTolerance: 1 }).details).toMatchObject({ mismatches: 0 });
  });

  it("decides unordered matching exactly as an exhaustive search does, for every order of the items", () => {
    const permutations = <T>(items: T[]): T[][] => items.length <= 1 ? [items]
      : items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(rest => [item, ...rest]));
    const near = (a: number, b: number, tolerance: number) => a === b || Math.abs(a - b) <= tolerance;
    const exhaustive = (actual: number[], expected: number[], tolerance: number) =>
      permutations(actual).some(order => order.every((value, index) => near(value, expected[index], tolerance)));
    let seed = 7;
    const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let round = 0; round < 300; round++) {
      const size = 1 + Math.floor(random() * 5);
      const tolerance = [0, 0.5, 1, 2][Math.floor(random() * 4)];
      const expected = Array.from({ length: size }, () => Math.floor(random() * 6));
      const actual = Array.from({ length: size }, () => Math.floor(random() * 6));
      const truth = exhaustive(actual, expected, tolerance);
      for (const order of permutations(actual).slice(0, 24)) {
        const result = match("json", JSON.stringify(order), JSON.stringify(expected), { ignoreOrder: true, absoluteTolerance: tolerance });
        expect(result.status, `${JSON.stringify(order)} vs ${JSON.stringify(expected)} ±${tolerance}`).toBe(truth ? "passed" : "failed");
      }
    }
  });

  it("respects duplicates: each actual item pairs with at most one expected item", () => {
    expect(match("json", "[1,1,2]", "[1,2,2]", { ignoreOrder: true }).status).toBe("failed");
    expect(match("json", "[1,1,2]", "[1,2,2]", { ignoreOrder: true, absoluteTolerance: 0.5 }).status).toBe("failed");
    expect(match("json", "[1,1,2]", "[1,2,2]", { ignoreOrder: true, absoluteTolerance: 1 }).status).toBe("passed");
    expect(match("json", "[2,1,1]", "[1,1,2]", { ignoreOrder: true }).status).toBe("passed");
    expect(match("json", "[5,5]", "[5,5]", { ignoreOrder: true, relativeTolerance: 0.1 }).status).toBe("passed");
  });

  it("keeps tolerance matching within the committed work budget, even for an adversarial order", () => {
    // 1,000 items with overlapping tolerance windows: the worst case (1,000,000 probes) is within the 2,000,000 budget.
    const expected = Array.from({ length: 1000 }, (_, index) => index);
    const actual = [...expected].reverse().map(value => value + 0.5);
    const config = { ignoreOrder: true, absoluteTolerance: 1 };
    const started = performance.now();
    const result = match("json", JSON.stringify(actual), JSON.stringify(expected), config);
    expect(result.status).toBe("passed");
    expect(result.details?.compared).toBeLessThanOrEqual(1_000_001);
    expect(performance.now() - started).toBeLessThan(4000);
    const check = ADAPTERS["output-match@1"].checkMaterial!;
    expect(() => check(ADAPTERS["output-match@1"].config({ expected: "e", ...config }), new Map([["e", JSON.stringify(expected)]]), "json")).not.toThrow();
    const tooMany = JSON.stringify(Array.from({ length: 1500 }, (_, index) => index));
    expect(() => check(ADAPTERS["output-match@1"].config({ expected: "e", ...config }), new Map([["e", tooMany]]), "json")).toThrow(/comparison steps/);
  });

  it("matches a few hundred unordered items in any order without exhausting the budget", () => {
    const items = Array.from({ length: 300 }, (_, index) => index);
    expect(match("json", JSON.stringify([...items].reverse()), JSON.stringify(items), { ignoreOrder: true }).status).toBe("passed");
    const nested = Array.from({ length: 40 }, (_, group) => Array.from({ length: 40 }, (_, index) => group * 40 + index));
    const shuffled = [...nested].reverse().map(group => [...group].reverse());
    expect(match("json", JSON.stringify(shuffled), JSON.stringify(nested), { ignoreOrder: true }).status).toBe("passed");
  });

  it("compares text line by line, trimming whitespace unless told not to", () => {
    expect(match("text", "  a\nb  \n\n", "a\nb").status).toBe("passed");
    expect(match("text", "  a\nb\n", "a\nb", { trimWhitespace: false }).status).toBe("failed");
  });

  it("resists adversarial artifacts: inherited keys, malformed input and oversized comparisons", () => {
    expect(match("json", "{}", '{"constructor":1}').status).toBe("failed");
    expect(match("json", '{"constructor":1}', "{}").status).toBe("failed");
    expect(match("json", "{not json", "{}")).toMatchObject({ status: "failed", metric: 1 });
    // Beyond the work budget the committed material is at fault: unresolved, never the participant's failure.
    const many = Array.from({ length: 6000 }, (_, index) => index);
    expect(() => match("json", JSON.stringify([...many].reverse()), JSON.stringify(many), { ignoreOrder: true })).toThrow(EvaluatorMaterialError);
  });

  it("checks committed expected output against the deliverable's own format and the work budget", () => {
    const check = (format: "json" | "csv" | "text", text: string, extra: Record<string, unknown> = {}) => () =>
      ADAPTERS["output-match@1"].checkMaterial!(ADAPTERS["output-match@1"].config({ expected: "e", ...extra }), new Map([["e", text]]), format);
    expect(check("json", "[1,2,]")).toThrow(/not valid json/);
    expect(check("text", "[1,2,]")).not.toThrow();
    expect(check("json", "[1,2]")).not.toThrow();
    expect(check("json", JSON.stringify(Array.from({ length: 1000 }, (_, index) => index)), { ignoreOrder: true })).not.toThrow();
    expect(check("json", JSON.stringify(Array.from({ length: 2000 }, (_, index) => index)), { ignoreOrder: true })).toThrow(/comparison steps/);
    expect(check("json", JSON.stringify(Array.from({ length: 2000 }, (_, index) => index)))).not.toThrow();
    const rows = ["id,v", ...Array.from({ length: 2000 }, (_, index) => `${index},x`)].join("\n");
    expect(check("csv", rows)).not.toThrow();
    expect(check("csv", rows, { ignoreOrder: true })).toThrow(/comparison steps/);
  });

  it("validates its configuration strictly", () => {
    const config = ADAPTERS["output-match@1"].config;
    expect(() => config({ expected: "../x" })).toThrow();
    expect(() => config({ expected: "e.json", absoluteTolerance: -1 })).toThrow();
    expect(() => config({ expected: "e.json", ignoreOrder: "yes" })).toThrow();
    expect(() => config({ expected: "e.json", extra: 1 })).toThrow();
    expect(config({ expected: "e.json" })).toEqual({ expected: "e.json", ignoreOrder: false, absoluteTolerance: 0, relativeTolerance: 0, trimWhitespace: true });
  });
});

describe("failure causes", () => {
  const criteria = (config = { expected: "expected.json" }) => [{ id: "match", method: "output-match@1", deliverable: "out.json", config }];

  it("keeps PASS, FAIL and UNRESOLVED distinct and blames the participant only for its own causes", () => {
    const failed = evaluatePure({ criteria: criteria(), artifacts: [file("out.json", "json", "[2]")], inputs: [file("expected.json", "json", "[1]")] });
    expect(failed[0]).toMatchObject({ status: "failed", cause: "participant-invalid" });
    // Defective committed material is the sponsor's problem: unresolved, never failed.
    const material = evaluatePure({ criteria: criteria(), artifacts: [file("out.json", "json", "[1]")], inputs: [file("expected.json", "json", "{oops")] });
    expect(material[0]).toMatchObject({ status: "execution-error", code: "evaluator-material", cause: "evaluator-config-defect" });
  });

  it("records a programming error in an adapter as an adapter defect", () => {
    vi.spyOn(ADAPTERS["json-array-length@1"], "evaluate").mockImplementation(() => { throw new TypeError("x is undefined"); });
    const [result] = evaluatePure({ criteria: [{ id: "len", method: "json-array-length@1", deliverable: "out.json" }], artifacts: [file("out.json", "json", "[1]")] });
    expect(result).toMatchObject({ status: "execution-error", code: "adapter-defect", cause: "adapter-defect" });
  });

  it("maps every infrastructure code to a cause that is not the participant's", () => {
    for (const code of ["sandbox-unavailable", "sandbox-failed", "sandbox-timeout", "verifier-timeout", "sandbox-misconfigured", "evaluator-mismatch", "environment-mismatch", "input-integrity"]) {
      expect(PARTICIPANT_CAUSES).not.toContain(causeOfCode(code));
    }
    expect(causeOfCode("sandbox-timeout")).toBe("resource-exhaustion");
    expect(causeOfCode("evaluator-mismatch")).toBe("environment-defect");
    expect(causeOfCode("something-new")).toBe("unknown");
    expect(FAILURE_CAUSES).toEqual(expect.arrayContaining(["replay-mismatch", "nondeterminism", "missing-artifact"]));
  });
});

const deliverables = [{ name: "change.diff", format: "unified-diff" as const }, { name: "out.json", format: "json" as const }];

describe("schema 3 verification commitment", () => {
  const test = { id: "tests", method: "node-test@1", deliverable: "change.diff", config: { files: ["add.mjs", "add.test.mjs"], tests: ["add.test.mjs"] } };
  const compare = { id: "match", method: "output-match@1", deliverable: "out.json", config: { expected: "expected.json" } };
  const input = (name: string, visibility: "public" | "hidden" = "public") => ({ name, sha256: sha256(name), sizeBytes: 10, visibility });
  const sandbox = { runtime: "docker" as const, image: `node@sha256:${"a".repeat(64)}` };
  const texts = (name: string) => ({ "expected.json": "[1]", "add.mjs": "export const add = () => 0;", "add.test.mjs": "import './add.mjs';" } as Record<string, string>)[name];
  const refuse = (run: () => unknown, pattern: RegExp) => expect(run).toThrow(pattern);

  it("binds the evaluator, environment, configuration digests and hidden material", () => {
    const commitment = buildCommitment([test, compare], [input("add.mjs"), input("add.test.mjs", "hidden"), input("expected.json", "hidden")], sandbox, texts, deliverables);
    expect(commitment.evaluator).toEqual(committedEvaluator());
    expect(commitment.environment.sandbox).toMatchObject({ image: sandbox.image, network: "none", limits: { memoryMiB: 384 } });
    expect(commitment.criteria).toEqual([
      { id: "tests", method: "node-test@1", configDigest: configDigest(test.config), materials: ["add.mjs", "add.test.mjs"], hidden: ["add.test.mjs"] },
      { id: "match", method: "output-match@1", configDigest: configDigest(compare.config), materials: ["expected.json"], hidden: ["expected.json"] },
    ]);
    expect(commitment.hiddenMaterials.map(item => item.name)).toEqual(["add.test.mjs", "expected.json"]);
    expect(restrictedCriteria(commitment)).toEqual(new Set(["tests", "match"]));
    expect(commitmentOf({ schemaVersion: 2 })).toBeNull();
    expect(commitmentOf({ schemaVersion: 3, verification: commitment })).toBe(commitment);
  });

  it("refuses hidden working material, unused or non-module hidden files, bad expected output and a missing sandbox", () => {
    refuse(() => buildCommitment([test], [input("add.mjs", "hidden"), input("add.test.mjs")], sandbox, texts, deliverables), /working material/);
    refuse(() => buildCommitment([compare], [input("expected.json"), input("notes.txt", "hidden")], sandbox, texts, deliverables), /not used by any criterion/);
    const cjs = { ...test, config: { files: ["add.mjs", "add.test.js"], tests: ["add.test.js"] } };
    refuse(() => buildCommitment([cjs], [input("add.mjs"), input("add.test.js", "hidden")], sandbox, texts, deliverables), /\.mjs/);
    refuse(() => buildCommitment([compare], [input("expected.json")], null, () => "\u0000", deliverables), /not valid UTF-8|not valid JSON/);
    refuse(() => buildCommitment([test], [input("add.mjs"), input("add.test.mjs")], null, texts, deliverables), /no digest-pinned sandbox/);
  });

  it("lets a worker evaluate only with the committed evaluator, configuration and sandbox runtime", () => {
    const commitment = buildCommitment([test], [input("add.mjs"), input("add.test.mjs")], sandbox, texts, deliverables);
    const live = committedEvaluator();
    expect(checkCommitment(commitment, [test], live, sandbox)).toBeNull();
    expect(checkCommitment(null, [test], { ...live, digest: "0".repeat(64) }, null)).toBeNull();
    expect(checkCommitment(commitment, [test], { ...live, digest: "0".repeat(64) }, sandbox)?.code).toBe("evaluator-mismatch");
    expect(checkCommitment(commitment, [{ ...test, config: { ...test.config, timeoutSeconds: 99 } }], live, sandbox)?.code).toBe("evaluator-material");
    expect(checkCommitment(commitment, [test], live, null)?.code).toBe("environment-mismatch");
  });
});

describe("sealed results, receipt version 3 and replay", () => {
  const criteria = [{ id: "shape", method: "json-schema@1", deliverable: "out.json", config: { schema: { type: "array" } } },
    { id: "match", method: "output-match@1", deliverable: "out.json", config: { expected: "expected.json" } }];
  const expected = file("expected.json", "json", "[1,2,3]", "hidden");
  const commitment = buildCommitment(criteria, [{ name: "expected.json", sha256: expected.sha256, sizeBytes: 7, visibility: "hidden" }], null, () => "[1,2,3]", deliverables);
  const manifest = { schemaVersion: 3, criteria, inputs: [{ name: "expected.json", sha256: expected.sha256, visibility: "hidden" }], verification: commitment };
  const manifestHash = sha256(canonicalJson(manifest));

  function exported(artifact: string) {
    const artifacts = [file("out.json", "json", artifact)];
    const bundleHash = sha256(canonicalJson(artifacts.map(({ name, format, sha256: digest }) => ({ name, format, sha256: digest }))));
    const results = evaluatePure({ criteria, artifacts, inputs: [expected] });
    const context = { taskId: "t", ownerId: "o", operatorId: "p", reviewers: [], manifestHash, bundleHash, input: { criteria, artifacts, inputs: [expected] },
      inputDigests: [{ name: "expected.json", sha256: expected.sha256 }], commitment };
    const outcome = { status: "evaluated" as const, results, logs: ["match: compared"], code: null, diagnostic: null, environment: { runtime: "test" } };
    const { receipt, restricted } = receiptFor({ submissionId: "s", attempt: 1, round: 1 }, context, outcome);
    const body = JSON.parse(receipt.toString("utf8"));
    const evidenceHash = sha256(receipt);
    const record = restricted ? { digest: sha256(restricted), ...JSON.parse(restricted.toString("utf8")) } : null;
    return { body, evidenceHash, artifacts, record, participant: { manifestHash, manifest, artifacts, inputs: [], receipts: [{ ...body, evidenceHash }] } };
  }

  it("reduces criteria that used hidden material to counts in the receipt and binds the full record by digest", () => {
    const { body, record } = exported("[1,2,4]");
    expect(body).toMatchObject({ version: 3, evaluator: committedEvaluator(), dependencyPolicy: "committed-files-only@1", restricted: { digest: expect.any(String), criteria: ["match"] } });
    const sealed = body.results.find((item: { criterion: string }) => item.criterion === "match");
    expect(sealed).toEqual({ criterion: "match", method: "output-match@1", artifactHash: expect.any(String), status: "failed", metric: 1, cause: "participant-invalid",
      summary: "Did not pass the hidden evaluation material (1 difference(s)).", details: { mismatches: 1 } });
    expect(body.logs).toEqual([]);
    expect(record.results[0].details.locations).toEqual([{ path: "[2]", reason: "number outside the committed tolerance" }]);
    expect(record.logs).toEqual(["match: compared"]);
    expect(sealedResult({ criterion: "x", method: "m", status: "passed", summary: "detail", details: { names: ["secret"], tests: 2 } })).toEqual({ criterion: "x", method: "m", status: "passed", summary: "Passed the hidden evaluation material.", details: { tests: 2 } });
  });

  it("never shows the step count, which grows with the hidden file, yet replays receipts sealed with it", async () => {
    const { body, record, participant } = exported("[1,2,4]");
    expect(record.results[0].details.compared).toBeGreaterThan(3);
    expect(JSON.stringify(body.results)).not.toContain("compared");
    // A receipt sealed before the change carried the count; the sponsor's replay still reproduces it exactly.
    const legacy = { ...body, results: body.results.map((item: { criterion: string; details?: object }) => item.criterion === "match"
      ? { ...item, details: { compared: record.results[0].details.compared, mismatches: 1 } } : item) };
    const legacyHash = sha256(Buffer.from(canonicalJson(legacy)));
    const bundle = { ...participant, receipts: [{ ...legacy, evidenceHash: legacyHash }], inputs: [expected], restricted: [record] };
    await expect(replayCompetitiveEvidence(bundle, legacyHash)).resolves.toMatchObject({ reproduced: ["shape", "match"], notReplayed: [] });
  });

  it("replays what a participant may hold and reports withheld criteria as not replayed", async () => {
    const { participant, evidenceHash } = exported("[1,2,3]");
    const replay = await replayCompetitiveEvidence(participant, evidenceHash);
    expect(replay).toMatchObject({ reproduced: ["shape"], notReplayed: ["match"], withheld: ["expected.json"], evaluator: { matches: true } });
  });

  it("replays everything from a sponsor bundle, including the restricted record, and detects tampering", async () => {
    const { participant, evidenceHash, record } = exported("[1,2,4]");
    const full = { ...participant, inputs: [expected], restricted: [record] };
    await expect(replayCompetitiveEvidence(full, evidenceHash)).resolves.toMatchObject({ reproduced: ["shape", "match"], notReplayed: [], restrictedVerified: true });
    await expect(replayCompetitiveEvidence({ ...full, inputs: [file("expected.json", "json", "[1,2,4]", "hidden")] }, evidenceHash)).rejects.toThrow(/missing or altered/);
    const forged = { ...record, results: [{ ...record.results[0], status: "passed" }] };
    await expect(replayCompetitiveEvidence({ ...full, restricted: [forged] }, evidenceHash)).rejects.toThrow(/restricted record does not match/);
  });

  it("refuses a different evaluator unless allowed, and then labels the comparison", async () => {
    const { participant, evidenceHash } = exported("[1,2,3]");
    const other = { ...committedEvaluator(), version: "9.9.9", digest: "f".repeat(64) };
    await expect(replayCompetitiveEvidence(participant, evidenceHash, { evaluator: other })).rejects.toThrow(/Use the matching evaluator/);
    await expect(replayCompetitiveEvidence(participant, evidenceHash, { evaluator: other, allowEvaluatorDifference: true })).resolves.toMatchObject({ evaluator: { matches: false } });
  });

  it("names each mismatched criterion when a replay does not reproduce the record", async () => {
    const { body, artifacts } = exported("[1,2,3]");
    const forgedBody = { ...body, results: body.results.map((item: { criterion: string }) => item.criterion === "shape" ? { ...item, status: "failed" } : item) };
    const forgedHash = sha256(canonicalJson(forgedBody));
    const error = await replayCompetitiveEvidence({ manifestHash, manifest, artifacts, inputs: [], receipts: [{ ...forgedBody, evidenceHash: forgedHash }] }, forgedHash).catch(caught => caught);
    expect(error).toBeInstanceOf(ReplayMismatch);
    expect(error.mismatched.map((item: { criterion: string }) => item.criterion)).toEqual(["shape"]);
  });
});
