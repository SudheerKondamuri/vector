import { describe, expect, it } from "vitest";
import { ADAPTERS, ADAPTER_IDS, capabilityList, csvShape, runPureAdapter } from "../../lib/verification/adapters";
import { ADAPTER_IDS as SHARED_IDS } from "../../lib/verification/methods";
import { checkSchema, validateSchema } from "../../lib/verification/json-schema";
import { parseCsv } from "../../lib/verification/csv";
import { applyPatch, parsePatch } from "../../lib/verification/patch";
import { evaluatePure, preparePatchedTree } from "../../lib/verification/engine";
import { replayCompetitiveEvidence } from "../../lib/competitive/evaluation";
import { canonicalJson, sha256 } from "../../lib/vector/canonical";
import { sandboxProfile } from "../../lib/verification/profile";

const run = (id: string, format: string, content: string, config?: unknown, inputs?: Map<string, string>) =>
  runPureAdapter(id, format as never, Buffer.from(content), config, inputs);

describe("verification adapter registry", () => {
  it("declares a versioned definition with explicit capabilities and limits for every method", () => {
    expect(ADAPTER_IDS).toEqual(SHARED_IDS);
    for (const id of ADAPTER_IDS) {
      const definition = ADAPTERS[id];
      expect(definition.id).toBe(id);
      expect(id).toMatch(/^[a-z-]+@\d+$/);
      expect(definition.capabilities.formats.length).toBeGreaterThan(0);
      expect(definition.limits.maxArtifactBytes).toBeLessThanOrEqual(1024 * 1024);
      expect(Boolean(definition.evaluate)).toBe(id !== "sponsor-review@1" && !definition.capabilities.executesSubmission);
    }
  });

  it("advertises execution adapters as unavailable unless a sandbox is configured", () => {
    expect(capabilityList(false).find(item => item.id === "node-test@1")).toMatchObject({ available: false, unavailableReason: expect.any(String) });
    expect(capabilityList(true).every(item => item.available)).toBe(true);
  });

  it("rejects unknown configuration fields instead of ignoring a committed requirement", () => {
    expect(() => ADAPTERS["json-schema@1"].config({ schema: { type: "object", pattern: "a+" } })).toThrow(/not supported/);
    expect(() => ADAPTERS["csv-schema@1"].config({ columns: [{ name: "a", type: "integer", regex: "x" }] })).toThrow(/Unsupported configuration field/);
    expect(() => ADAPTERS["artifact-format@1"].config({ strict: true })).toThrow(/no configuration/);
    expect(() => ADAPTERS["node-test@1"].config({ files: ["a.mjs"], tests: ["b.test.mjs"] })).toThrow(/listed in files/);
    expect(() => ADAPTERS["patch-applies@1"].config({ files: ["../etc/passwd"] })).toThrow(/committed input/);
  });

  it("requires a sandbox image pinned by digest when execution is enabled", () => {
    expect(sandboxProfile({})).toBeNull();
    expect(() => sandboxProfile({ VECTOR_VERIFICATION_SANDBOX: "docker", VECTOR_SANDBOX_IMAGE: "node:25" })).toThrow(/pinned/);
    expect(() => sandboxProfile({ VECTOR_VERIFICATION_SANDBOX: "host" })).toThrow();
    expect(sandboxProfile({ VECTOR_VERIFICATION_SANDBOX: "docker", VECTOR_SANDBOX_IMAGE: `node@sha256:${"a".repeat(64)}` })).toMatchObject({ runtime: "docker" });
  });
});

describe("json-schema@1", () => {
  const schema = { type: "object", required: ["id", "tags"], additionalProperties: false,
    properties: { id: { type: "integer", minimum: 1 }, tags: { type: "array", items: { type: "string", maxLength: 5 }, uniqueItems: true }, note: { type: ["string", "null"] } } };
  it("passes a conforming document and reports bounded, located violations otherwise", () => {
    expect(run("json-schema@1", "json", '{"id":3,"tags":["a","b"],"note":null}', { schema })).toMatchObject({ status: "passed" });
    const failed = run("json-schema@1", "json", '{"id":0,"tags":["a","a","toolong"],"extra":1}', { schema });
    expect(failed.status).toBe("failed");
    expect((failed.details!.violations as { path: string; keyword: string }[]).map(item => `${item.path}:${item.keyword}`))
      .toEqual(["/id:minimum", "/tags:uniqueItems", "/tags/2:maxLength", "/extra:additionalProperties"]);
  });
  it("rejects duplicate keys and treats integers as numbers", () => {
    expect(run("json-schema@1", "json", '{"id":1,"id":2,"tags":[]}', { schema }).summary).toMatch(/not strict JSON/);
    expect(validateSchema({ type: "number" }, 3)).toEqual([]);
    expect(validateSchema({ type: "integer" }, 3.5)).toHaveLength(1);
  });
  it("bounds schema depth and violation count", () => {
    let deep: Record<string, unknown> = { type: "string" };
    for (let index = 0; index < 40; index++) deep = { type: "array", items: deep };
    expect(() => checkSchema(deep)).toThrow(/nested too deeply/);
    expect(validateSchema({ type: "array", items: { type: "string" } }, Array.from({ length: 100 }, () => 1))).toHaveLength(20);
  });
});

describe("csv-schema@1", () => {
  const config = { columns: [{ name: "id", type: "integer", unique: true }, { name: "score", type: "number", minimum: 0, maximum: 1 },
    { name: "label", type: "string", enum: ["cat", "dog"] }, { name: "seen", type: "date", required: false }], minRows: 2 };
  it("validates header, types, ranges, enumerations, uniqueness and row bounds", () => {
    expect(run("csv-schema@1", "csv", "id,score,label,seen\n1,0.5,cat,2026-01-31\n2,1,dog,\n", config)).toMatchObject({ status: "passed", metric: 2 });
    const failed = run("csv-schema@1", "csv", "id,score,label,seen\n1,1.5,cow,2026-02-30\n1,x,dog,\n", config);
    expect((failed.details!.violations as { row: number; column: string }[]).map(item => `${item.row}:${item.column}`)).toEqual(["3:id", "2:score", "3:score", "2:label", "2:seen"]);
    expect(run("csv-schema@1", "csv", "id,score\n1,0.5\n", config).summary).toMatch(/column label: The required column is missing/);
  });
  it("parses RFC 4180 quoting and rejects ragged rows", () => {
    expect(parseCsv('a,b\r\n"x, ""y""",2\r\n')).toEqual([["a", "b"], ['x, "y"', "2"]]);
    expect(() => parseCsv("a,b\n1,2,3\n")).toThrow(/expected 2/);
    expect(() => parseCsv('a\n"open\n')).toThrow(/unclosed/);
  });
});

describe("numeric-metric@1", () => {
  it("aggregates JSON pointers and CSV columns deterministically, with committed bounds", () => {
    const json = '{"results":[{"ms":120},{"ms":80},{"ms":100}]}';
    expect(run("numeric-metric@1", "json", json, { aggregate: "mean", pointer: "/results", field: "ms", maximum: 150 })).toMatchObject({ status: "passed", metric: 100 });
    expect(run("numeric-metric@1", "json", json, { aggregate: "max", pointer: "/results", field: "ms", maximum: 110 })).toMatchObject({ status: "failed", metric: 120 });
    expect(run("numeric-metric@1", "json", json, { aggregate: "count", pointer: "/results" })).toMatchObject({ metric: 3 });
    expect(run("numeric-metric@1", "json", '{"a/b":{"x":4}}', { aggregate: "value", pointer: "/a~1b", field: "x" })).toMatchObject({ metric: 4 });
    expect(run("numeric-metric@1", "csv", "item,amount\na,2.5\nb,4\n", { aggregate: "sum", field: "amount", minimum: 5 })).toMatchObject({ status: "passed", metric: 6.5 });
    expect(run("numeric-metric@1", "csv", "item,amount\na,2.5\nb,four\n", { aggregate: "sum", field: "amount" }).summary).toMatch(/Row 3/);
    expect(run("numeric-metric@1", "json", '{"results":[]}', { aggregate: "mean", pointer: "/results", field: "ms" }).status).toBe("failed");
  });
});

describe("document-structure@1", () => {
  it("checks exact Markdown headings outside code fences and word bounds", () => {
    const config = { requiredHeadings: ["Summary", "Results"], minWords: 5 };
    expect(run("document-structure@1", "markdown", "# Summary\nOne two three.\n## Results ##\nFour five six.", config)).toMatchObject({ status: "passed", metric: 8 });
    const fenced = run("document-structure@1", "markdown", "# Summary\nwords words words words\n```\n# Results\n```", config);
    expect(fenced).toMatchObject({ status: "failed", summary: expect.stringContaining("Results") });
    expect(run("document-structure@1", "text", "too short", { maxWords: 1 }).summary).toMatch(/maximum is 1/);
  });
});

describe("patch-applies@1 and patched trees", () => {
  const base = new Map([["slug.mjs", "export const slug = s => s;\nexport default slug;\n"], ["slug.test.mjs", "test\n"]]);
  const patch = "--- a/slug.mjs\n+++ b/slug.mjs\n@@ -1,2 +1,2 @@\n-export const slug = s => s;\n+export const slug = s => s.toLowerCase();\n export default slug;\n";
  it("applies exact-context patches to committed inputs and measures changed lines", () => {
    expect(run("patch-applies@1", "unified-diff", patch, { files: ["slug.mjs"] }, base)).toMatchObject({ status: "passed", metric: 2, details: { files: ["slug.mjs"] } });
    const result = applyPatch(base, parsePatch(patch));
    expect(result.files.get("slug.mjs")).toBe("export const slug = s => s.toLowerCase();\nexport default slug;\n");
  });
  it("fails without fuzz, refuses unsafe paths, and protects committed tests", () => {
    expect(run("patch-applies@1", "unified-diff", patch.replace(" export default slug;", " export default other;"), { files: ["slug.mjs"] }, base).summary).toMatch(/does not match/);
    expect(() => parsePatch("--- a/../x\n+++ b/../x\n@@ -1 +1 @@\n-a\n+b\n")).toThrow(/plain committed file/);
    expect(() => parsePatch("--- a/a\n+++ b/b\n@@ -1 +1 @@\n-a\n+b\n")).toThrow(/renames/);
    const tests = "--- a/slug.test.mjs\n+++ b/slug.test.mjs\n@@ -1 +1 @@\n-test\n+// disabled\n";
    expect(() => preparePatchedTree(tests, { files: ["slug.mjs", "slug.test.mjs"], tests: ["slug.test.mjs"], timeoutSeconds: 10 }, base)).toThrow(/may not modify committed test/);
    const created = applyPatch(base, parsePatch("--- /dev/null\n+++ b/new.mjs\n@@ -0,0 +1 @@\n+export {};\n"));
    expect(created.files.get("new.mjs")).toBe("export {};\n");
  });
});

describe("pure evaluation and offline replay", () => {
  const criteria = [{ id: "shape", method: "json-schema@1", deliverable: "data.json", config: { schema: { type: "array", minItems: 2 } } },
    { id: "rows", method: "json-array-length@1", deliverable: "data.json" }, { id: "review", method: "sponsor-review@1", deliverable: "data.json" }];
  const content = Buffer.from("[1,2,3]");
  const artifacts = [{ name: "data.json", format: "json" as const, sha256: sha256(content), base64: content.toString("base64") }];

  it("binds results to the artifact hash and keeps human criteria pending", () => {
    expect(evaluatePure({ criteria, artifacts })).toEqual([
      { criterion: "shape", method: "json-schema@1", artifactHash: sha256(content), status: "passed", summary: "The artifact satisfies the committed JSON Schema." },
      { criterion: "rows", method: "json-array-length@1", artifactHash: sha256(content), status: "passed", summary: "Measured the number of elements in a strict JSON array.", metric: 3 },
      { criterion: "review", method: "sponsor-review@1", artifactHash: sha256(content), status: "pending-human-review", summary: "This criterion requires an accountable human assessment." },
    ]);
    expect(() => evaluatePure({ criteria, artifacts: [{ ...artifacts[0], sha256: "0".repeat(64) }] })).toThrow(/integrity/);
  });

  it("replays a receipt from the bundle alone and detects altered artifacts or results", async () => {
    const manifest = { criteria };
    const manifestHash = sha256(canonicalJson(manifest));
    const bundleHash = sha256(canonicalJson(artifacts.map(({ name, format, sha256: hash }) => ({ name, format, sha256: hash }))));
    const body = { version: 2, status: "evaluated", manifestHash, bundleHash, inputs: [], results: evaluatePure({ criteria, artifacts }) };
    const evidenceHash = sha256(canonicalJson(body));
    const bundle = { manifestHash, manifest, artifacts, receipts: [{ ...body, evidenceHash }] };
    await expect(replayCompetitiveEvidence(bundle, evidenceHash)).resolves.toMatchObject({ reproduced: ["shape", "rows", "review"], notReplayed: [] });
    const altered = Buffer.from("[1]");
    await expect(replayCompetitiveEvidence({ ...bundle, artifacts: [{ ...artifacts[0], sha256: sha256(altered), base64: altered.toString("base64") }] }, evidenceHash)).rejects.toThrow(/bundle does not match/);
    const forged = { ...body, results: body.results.map(item => ({ ...item, status: "passed" })) };
    const forgedHash = sha256(canonicalJson(forged));
    await expect(replayCompetitiveEvidence({ ...bundle, receipts: [{ ...forged, evidenceHash: forgedHash }] }, forgedHash)).rejects.toThrow(/did not reproduce/);
  });

  it("refuses a bundle that repeats a file name, so a forged input cannot replace a committed one", async () => {
    const committed = Buffer.from("export const slug = s => s;\nexport default slug;\n");
    const forgedBase = Buffer.from("anything else\n");
    const patchText = Buffer.from("--- a/slug.mjs\n+++ b/slug.mjs\n@@ -1,2 +1,2 @@\n-export const slug = s => s;\n+export const slug = s => s.toLowerCase();\n export default slug;\n");
    const file = (name: string, bytes: Buffer, format: "text" | "unified-diff") => ({ name, format, sha256: sha256(bytes), base64: bytes.toString("base64") });
    const patchCriteria = [{ id: "applies", method: "patch-applies@1", deliverable: "fix.patch", config: { files: ["slug.mjs"] } }];
    const patchArtifacts = [file("fix.patch", patchText, "unified-diff")];
    const inputs = [file("slug.mjs", committed, "text")];
    expect(evaluatePure({ criteria: patchCriteria, artifacts: patchArtifacts, inputs })[0].status).toBe("passed");
    expect(() => evaluatePure({ criteria: patchCriteria, artifacts: patchArtifacts, inputs: [...inputs, file("slug.mjs", forgedBase, "text")] })).toThrow(/duplicate name/);
    expect(() => evaluatePure({ criteria: patchCriteria, artifacts: [...patchArtifacts, ...patchArtifacts], inputs })).toThrow(/duplicate name/);
    const manifest = { criteria: patchCriteria };
    const manifestHash = sha256(canonicalJson(manifest));
    const bundleHash = sha256(canonicalJson(patchArtifacts.map(({ name, format, sha256: hash }) => ({ name, format, sha256: hash }))));
    const body = { version: 2, status: "evaluated", manifestHash, bundleHash, inputs: [{ name: "slug.mjs", sha256: sha256(committed) }],
      results: evaluatePure({ criteria: patchCriteria, artifacts: patchArtifacts, inputs }) };
    const evidenceHash = sha256(canonicalJson(body));
    const bundle = { manifestHash, manifest, artifacts: patchArtifacts, inputs, receipts: [{ ...body, evidenceHash }] };
    await expect(replayCompetitiveEvidence(bundle, evidenceHash)).resolves.toMatchObject({ reproduced: ["applies"] });
    await expect(replayCompetitiveEvidence({ ...bundle, inputs: [...inputs, file("slug.mjs", forgedBase, "text")] }, evidenceHash)).rejects.toThrow(/duplicate name/);
  });
});

describe("artifact-format@1 CSV check stays as first released", () => {
  it("has no row cap, so large files keep the verdict recorded by earlier receipts", () => {
    const large = Buffer.from("1\n".repeat(200_001));
    expect(runPureAdapter("artifact-format@1", "csv", large, undefined).status).toBe("passed");
    expect(() => parseCsv(large.toString())).toThrow(/exceeds/);
  });

  it("agrees with the strict parser on structure, apart from the empty file and the row cap", () => {
    const alphabet = ["a", ",", '"', "\n", "\r", " "];
    let seed = 11;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const verdict = (run: () => unknown) => { try { run(); return true; } catch { return false; } };
    for (let index = 0; index < 20_000; index++) {
      let text = "";
      for (let length = Math.floor(next() * 8); length > 0; length--) text += alphabet[Math.floor(next() * alphabet.length)];
      if (text === "") continue;
      expect(verdict(() => csvShape(text)), JSON.stringify(text)).toBe(verdict(() => parseCsv(text)));
    }
    expect(verdict(() => csvShape(""))).toBe(true);
  });
});
