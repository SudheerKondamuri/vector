/**
 * CLI behaviour against the competitive API (/api/marketplace/v2): offline evidence replay (with and without the
 * execution sandbox), the settlement, notification, capability and retry commands, and propagation of the server's
 * stable error codes. HTTP is stubbed; the optional final suite exercises the real Docker sandbox when
 * VECTOR_SANDBOX_TEST_IMAGE names a locally available Node image pinned by digest.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../../cli/vector";
import { canonicalJson, sha256 } from "../../lib/vector/canonical";
import { evaluatePure, evaluateSubmission, type SandboxRunner } from "../../lib/verification/engine";
import { runNodeTests } from "../../lib/verification/sandbox";

const token = `vec_ext_${"c".repeat(43)}`;
const api = "http://127.0.0.1:3000/api/marketplace/v2";
const taskId = "6f1c2c1e-8d4f-4b8a-9a52-2f3e4d5c6b7a";
const submissionId = "0b9f6a52-3c1d-4e7f-8a2b-9c0d1e2f3a4b";
const pinned = `node@sha256:${"a".repeat(64)}`;
const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { force: true, recursive: true }))); });

async function setup(overrides: Record<string, string | undefined> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "vector-competitive-cli-")); directories.push(directory);
  const stdout: string[] = []; const stderr: string[] = [];
  const env: Record<string, string | undefined> = { VECTOR_CREDENTIALS: join(directory, "auth.json"), VECTOR_TOKEN: token, VECTOR_API_URL: api, ...overrides };
  const options = { env, stdout: (text: string) => stdout.push(text), stderr: (text: string) => stderr.push(text) };
  const output = () => JSON.parse(stdout.join(""));
  const failure = () => JSON.parse(stderr.join(""));
  return { directory, stdout, stderr, env, options, output, failure };
}

const encode = (name: string, format: string, text: string) => {
  const bytes = Buffer.from(text);
  return { name, format: format as "text", sha256: sha256(bytes), base64: bytes.toString("base64") };
};

/** A receipt-shaped evidence bundle, sealed the way the worker seals it (digest of the canonical receipt body). */
function sealed(manifest: { criteria: { id: string; method: string; deliverable: string; config?: unknown }[] }, artifacts: ReturnType<typeof encode>[],
  results: unknown[], inputs: ReturnType<typeof encode>[] = [], producer: object = {}) {
  const manifestHash = sha256(canonicalJson(manifest));
  const bundleHash = sha256(canonicalJson(artifacts.map(({ name, format, sha256: hash }) => ({ name, format, sha256: hash }))));
  const body = { version: 2, status: "evaluated", manifestHash, bundleHash, inputs: inputs.map(({ name, sha256: hash }) => ({ name, sha256: hash })), results, ...producer };
  const evidenceHash = sha256(canonicalJson(body));
  return { evidenceHash, bundle: { manifestHash, manifest, artifacts, inputs, receipts: [{ ...body, evidenceHash }] } };
}

function pureBundle(producer?: object) {
  const manifest = { criteria: [{ id: "rows", method: "json-array-length@1", deliverable: "data.json" }, { id: "review", method: "sponsor-review@1", deliverable: "data.json" }] };
  const artifacts = [encode("data.json", "json", "[1,2,3]")];
  return sealed(manifest, artifacts, evaluatePure({ criteria: manifest.criteria, artifacts }), [], producer);
}

const library = "export const add = (a, b) => a - b;\n";
const testFile = 'import test from "node:test"; import assert from "node:assert"; import { add } from "./lib.mjs";\ntest("adds", () => assert.equal(add(2, 3), 5));\n';
const patch = "--- a/lib.mjs\n+++ b/lib.mjs\n@@ -1 +1 @@\n-export const add = (a, b) => a - b;\n+export const add = (a, b) => a + b;\n";

/** A node-test@1 bundle whose recorded result came from `runner`. */
async function executionBundle(runner: SandboxRunner) {
  const manifest = { criteria: [
    { id: "applies", method: "patch-applies@1", deliverable: "fix.diff", config: { files: ["lib.mjs"] } },
    { id: "tests", method: "node-test@1", deliverable: "fix.diff", config: { files: ["lib.mjs", "lib.test.mjs"], tests: ["lib.test.mjs"], timeoutSeconds: 10 } },
  ] };
  const artifacts = [encode("fix.diff", "unified-diff", patch)];
  const inputs = [encode("lib.mjs", "text", library), encode("lib.test.mjs", "text", testFile)];
  const input = { criteria: manifest.criteria, artifacts, inputs };
  const { results } = await evaluateSubmission(input, evaluatePure(input), { runtime: "docker", image: pinned }, runner);
  return sealed(manifest, artifacts, results, inputs);
}

const passing: SandboxRunner = async () => ({ kind: "result", logs: [], result: { status: "passed", summary: "All 1 committed test(s) passed in the isolated sandbox.", metric: 1 } });

async function bundleFile(directory: string, bundle: unknown) {
  const path = join(directory, "evidence.json");
  await writeFile(path, `${canonicalJson(bundle)}\n`);
  return path;
}

describe("competitive evidence replay", () => {
  it("awaits the replay and prints the reproduced results", async () => {
    const data = await setup(); const { bundle, evidenceHash } = pureBundle();
    expect(await runCli(["evidence", "replay-competitive", await bundleFile(data.directory, bundle), "--expected-root", evidenceHash], data.options)).toBe(0);
    expect(data.output()).toMatchObject({ evidenceHash, reproduced: ["rows", "review"], notReplayed: [], complete: true, sandbox: null,
      results: [{ criterion: "rows", status: "passed", metric: 3 }, { criterion: "review", status: "pending-human-review" }] });
    expect(data.output().notice).toBeUndefined();
  });

  it("validates the trusted digest before reading the bundle", async () => {
    const data = await setup();
    expect(await runCli(["evidence", "replay-competitive", join(data.directory, "missing.json"), "--expected-root", "sha256:abc"], data.options)).toBe(2);
    expect(data.failure().error.code).toBe("invalid_arguments");
    const other = await setup();
    expect(await runCli(["evidence", "replay-competitive", join(other.directory, "missing.json")], other.options)).toBe(2);
    expect(other.failure().error.message).toContain("--expected-root is required");
  });

  it("reports forged or altered evidence as an integrity failure", async () => {
    const data = await setup(); const { bundle, evidenceHash } = pureBundle();
    const altered = { ...bundle, artifacts: [encode("data.json", "json", "[1]")] };
    expect(await runCli(["evidence", "replay-competitive", await bundleFile(data.directory, altered), "--expected-root", evidenceHash], data.options)).toBe(7);
    expect(data.failure().error).toMatchObject({ code: "evidence_mismatch", message: expect.stringMatching(/bundle does not match/) });
    const other = await setup();
    expect(await runCli(["evidence", "replay-competitive", await bundleFile(other.directory, bundle), "--expected-root", "0".repeat(64)], other.options)).toBe(7);
  });

  it("states which execution criteria were not replayed without --sandbox", async () => {
    const data = await setup(); const runner = vi.fn(passing); const { bundle, evidenceHash } = await executionBundle(passing);
    expect(await runCli(["evidence", "replay-competitive", await bundleFile(data.directory, bundle), "--expected-root", evidenceHash], { ...data.options, sandboxRunner: runner })).toBe(0);
    expect(runner).not.toHaveBeenCalled();
    expect(data.output()).toMatchObject({ reproduced: ["applies"], notReplayed: ["tests"], complete: false, sandbox: null, notice: expect.stringContaining("--sandbox") });
  });

  it("recomputes execution criteria through the sandbox profile with --sandbox", async () => {
    const data = await setup({ VECTOR_SANDBOX_IMAGE: pinned }); const runner = vi.fn(passing); const { bundle, evidenceHash } = await executionBundle(passing);
    expect(await runCli(["evidence", "replay-competitive", await bundleFile(data.directory, bundle), "--expected-root", evidenceHash, "--sandbox"], { ...data.options, sandboxRunner: runner })).toBe(0);
    expect(runner).toHaveBeenCalledOnce();
    const [profile, tree, config] = runner.mock.calls[0];
    expect(profile).toEqual({ runtime: "docker", image: pinned, environments: { node: pinned } });
    expect(tree.get("lib.mjs")).toBe("export const add = (a, b) => a + b;\n");
    expect(config).toEqual({ files: ["lib.mjs", "lib.test.mjs"], tests: ["lib.test.mjs"], timeoutSeconds: 10 });
    expect(data.output()).toMatchObject({ reproduced: ["applies", "tests"], notReplayed: [], complete: true, sandbox: { runtime: "docker", image: pinned } });
  });

  it("fails when the sandbox does not reproduce the recorded execution result", async () => {
    const data = await setup({ VECTOR_SANDBOX_IMAGE: pinned }); const { bundle, evidenceHash } = await executionBundle(passing);
    const failing: SandboxRunner = async () => ({ kind: "result", logs: [], result: { status: "failed", summary: "The committed tests did not pass.", metric: 0 } });
    expect(await runCli(["evidence", "replay-competitive", await bundleFile(data.directory, bundle), "--expected-root", evidenceHash, "--sandbox"], { ...data.options, sandboxRunner: failing })).toBe(7);
    expect(data.failure().error.code).toBe("evidence_mismatch");
  });

  it("treats a sandbox infrastructure failure as inconclusive, not as a mismatch", async () => {
    const data = await setup({ VECTOR_SANDBOX_IMAGE: pinned }); const { bundle, evidenceHash } = await executionBundle(passing);
    const broken: SandboxRunner = async () => ({ kind: "infrastructure", code: "sandbox-unavailable", message: "The pinned sandbox image is not available." });
    expect(await runCli(["evidence", "replay-competitive", await bundleFile(data.directory, bundle), "--expected-root", evidenceHash, "--sandbox"], { ...data.options, sandboxRunner: broken })).toBe(8);
    expect(data.failure().error).toMatchObject({ code: "replay_inconclusive", message: expect.stringContaining("sandbox-unavailable") });
  });

  it.each([
    [{}, "sandbox_unavailable"],
    [{ VECTOR_SANDBOX_IMAGE: "node:25" }, "sandbox_misconfigured"],
    [{ VECTOR_SANDBOX_IMAGE: pinned, VECTOR_VERIFICATION_SANDBOX: "none" }, "sandbox_unavailable"],
    [{ VECTOR_SANDBOX_IMAGE: pinned, VECTOR_VERIFICATION_SANDBOX: "host" }, "sandbox_misconfigured"],
  ])("refuses --sandbox without a pinned Docker profile (%j)", async (environment, code) => {
    const data = await setup(environment); const runner = vi.fn(passing); const { bundle, evidenceHash } = await executionBundle(passing);
    expect(await runCli(["evidence", "replay-competitive", await bundleFile(data.directory, bundle), "--expected-root", evidenceHash, "--sandbox"], { ...data.options, sandboxRunner: runner })).toBe(2);
    expect(data.failure().error.code).toBe(code);
    expect(runner).not.toHaveBeenCalled();
  });
});

describe("competitive API commands", () => {
  const ok = (value: unknown) => vi.fn<typeof fetch>().mockImplementation(async () => Response.json(value));
  const call = (fetcher: ReturnType<typeof ok>, index = 0) => {
    const [url, init] = fetcher.mock.calls[index];
    const headers = init?.headers as Record<string, string>;
    return { url: String(url), method: init?.method ?? "GET", body: init?.body === undefined ? undefined : JSON.parse(init.body as string), headers };
  };

  it("reconciles a settlement with the scoped credential and prints the resulting status", async () => {
    const data = await setup(); const status = { status: "paid", events: [], history: [], resolutionHash: "f".repeat(64), confirmations: 2, reconciliation: null };
    const fetcher = ok(status);
    expect(await runCli(["settlement", "reconcile", taskId], { ...data.options, fetch: fetcher })).toBe(0);
    expect(call(fetcher)).toMatchObject({ url: `${api}/settlements/${taskId}/reconcile`, method: "POST", body: {} });
    expect(call(fetcher).headers.Authorization).toBe(`Bearer ${token}`);
    expect(call(fetcher).headers.Origin).toBeUndefined();
    expect(data.output()).toEqual(status);
    expect(data.stdout.join("")).not.toContain(token);
  });

  it("reads settlement status with a GET that sends no body", async () => {
    const data = await setup(); const fetcher = ok({ status: "awaiting-reconciliation" });
    expect(await runCli(["settlement", "status", taskId], { ...data.options, fetch: fetcher })).toBe(0);
    expect(call(fetcher)).toMatchObject({ url: `${api}/settlements/${taskId}`, method: "GET", body: undefined });
    expect(data.output().status).toBe("awaiting-reconciliation");
  });

  it("gives the transaction to send now, or says what is missing", async () => {
    const data = await setup();
    const transaction = { to: `0x${"1".repeat(40)}`, data: "0xabcd" };
    const ready = { status: "confirmed", chainId: 31337, progress: { state: "ready", text: "Anyone can send it now." }, next: { action: "execute", transaction }, standing: {} };
    expect(await runCli(["settlement", "next", taskId], { ...data.options, fetch: ok(ready) })).toBe(0);
    expect(data.output()).toEqual({ action: "execute", chainId: 31337, transaction, progress: ready.progress });
    const waiting = await setup();
    const until = "2030-01-03T00:00:00.000Z";
    expect(await runCli(["settlement", "next", taskId], { ...waiting.options, fetch: ok({ ...ready, next: null, progress: { state: "announced", text: "Announced on chain.", until } }) })).toBe(5);
    expect(waiting.stderr.join("")).toContain("nothing-to-send");
    expect(waiting.stderr.join("")).toContain(until);
  });

  it("lists all or unread notifications", async () => {
    const data = await setup(); const fetcher = ok({ notifications: [] });
    expect(await runCli(["notification", "list"], { ...data.options, fetch: fetcher })).toBe(0);
    expect(await runCli(["notification", "list", "--unread"], { ...data.options, fetch: fetcher })).toBe(0);
    expect(call(fetcher, 0)).toMatchObject({ url: `${api}/notifications`, method: "GET" });
    expect(call(fetcher, 1)).toMatchObject({ url: `${api}/notifications?unread=true`, method: "GET" });
  });

  it("marks notifications read by ID and validates the IDs locally", async () => {
    const data = await setup(); const fetcher = ok({ marked: 2 });
    expect(await runCli(["notification", "read", "12", "907"], { ...data.options, fetch: fetcher })).toBe(0);
    expect(call(fetcher)).toMatchObject({ url: `${api}/notifications/read`, method: "POST", body: { ids: ["12", "907"] } });
    expect(data.output()).toEqual({ marked: 2 });
    for (const args of [["notification", "read"], ["notification", "read", "0"], ["notification", "read", "12", "x"], ["notification", "read", ...Array.from({ length: 101 }, (_, index) => String(index + 1))]]) {
      const other = await setup(); const unused = ok({});
      expect(await runCli(args, { ...other.options, fetch: unused })).toBe(2);
      expect(unused).not.toHaveBeenCalled();
    }
  });

  it("requests a verification retry with an explained reason", async () => {
    const data = await setup(); const fetcher = ok({ submissionId, round: 2, status: "queued" });
    const reason = "The sandbox image was reloaded on the worker host.";
    expect(await runCli(["submission", "retry", submissionId, "--reason", reason], { ...data.options, fetch: fetcher })).toBe(0);
    expect(call(fetcher)).toMatchObject({ url: `${api}/submissions/${submissionId}/retry`, method: "POST", body: { reason } });
    expect(data.output()).toEqual({ submissionId, round: 2, status: "queued" });
    for (const args of [["submission", "retry", submissionId], ["submission", "retry", submissionId, "--reason", "too short"], ["submission", "retry", "--reason", reason]]) {
      const other = await setup(); const unused = ok({});
      expect(await runCli(args, { ...other.options, fetch: unused })).toBe(2);
      expect(unused).not.toHaveBeenCalled();
    }
  });

  it("exports evidence keyed to verification.currentEvidence and replays the exported file unchanged", async () => {
    const data = await setup(); const { bundle, evidenceHash } = pureBundle();
    const stale = { ...bundle.receipts[0], version: 1 }; const staleHash = sha256(canonicalJson((({ evidenceHash: _hash, ...body }) => body)(stale)));
    const served = { ...bundle, submission: { id: submissionId }, verification: { status: "complete", currentEvidence: evidenceHash },
      receipts: [{ ...stale, evidenceHash: staleHash }, bundle.receipts[0]] };
    const fetcher = ok(served); const output = join(data.directory, "export.json");
    expect(await runCli(["evidence", "export", submissionId, "--output", output], { ...data.options, fetch: fetcher })).toBe(0);
    expect(call(fetcher)).toMatchObject({ url: `${api}/submissions/${submissionId}/evidence`, method: "GET" });
    expect(data.output()).toEqual({ output, expectedRoot: evidenceHash, status: "evaluated", receipts: 2 });
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    const replay = await setup();
    expect(await runCli(["evidence", "replay-competitive", output, "--expected-root", data.output().expectedRoot], replay.options)).toBe(0);
    expect(replay.output()).toMatchObject({ evidenceHash, complete: true });
  });

  it("exports into an existing directory under a predictable name, and names the usage when --output is missing", async () => {
    const data = await setup(); const { bundle, evidenceHash } = pureBundle();
    const served = { ...bundle, submission: { id: submissionId }, verification: { status: "complete", currentEvidence: evidenceHash } };
    expect(await runCli(["evidence", "export", submissionId, "--output", data.directory], { ...data.options, fetch: ok(served) })).toBe(0);
    const written = join(data.directory, `evidence-${submissionId}.json`);
    expect(data.output()).toMatchObject({ output: written, expectedRoot: evidenceHash });
    expect((await stat(written)).isFile()).toBe(true);
    const missing = await setup(); const unused = ok({});
    expect(await runCli(["evidence", "export", submissionId], { ...missing.options, fetch: unused })).toBe(2);
    expect(missing.failure().error.message).toMatch(/--output is required\. Usage: vector evidence export SUBMISSION_ID --output NEW_FILE\|EXISTING_DIRECTORY/);
    expect(unused).not.toHaveBeenCalled();
  });

  it("refuses to export before a current receipt exists", async () => {
    const data = await setup(); const { bundle } = pureBundle();
    const fetcher = ok({ ...bundle, verification: { status: "running", currentEvidence: null } });
    expect(await runCli(["evidence", "export", submissionId, "--output", join(data.directory, "export.json")], { ...data.options, fetch: fetcher })).toBe(5);
    expect(data.failure().error.code).toBe("evidence_not_ready");
    await expect(stat(join(data.directory, "export.json"))).rejects.toThrow();
  });

  it("refuses to export a current receipt that records an execution error rather than an evaluation", async () => {
    const data = await setup(); const { bundle } = pureBundle();
    const failed = { attempt: 1, status: "execution-error", evidenceHash: "e".repeat(64) };
    const fetcher = ok({ ...bundle, receipts: [failed], verification: { status: "retrying", currentEvidence: failed.evidenceHash } });
    expect(await runCli(["evidence", "export", submissionId, "--output", join(data.directory, "export.json")], { ...data.options, fetch: fetcher })).toBe(5);
    expect(data.failure().error).toMatchObject({ code: "evidence_not_ready", message: expect.stringContaining("execution-error") });
    await expect(stat(join(data.directory, "export.json"))).rejects.toThrow();
  });

  it("rejects notification ids beyond the PostgreSQL bigint range before sending", async () => {
    const data = await setup();
    expect(await runCli(["notification", "read", "9999999999999999999"], { ...data.options, fetch: ok({ marked: 0 }) })).not.toBe(0);
  });

  it("summarizes the current receipt's per-criterion verdict in submission status", async () => {
    const data = await setup();
    const current = "c".repeat(64);
    const status = { submission: { id: submissionId }, verification: { status: "complete", currentEvidence: current },
      receipts: [{ evidenceHash: "b".repeat(64), status: "execution-error", results: [] }, { evidenceHash: current, status: "evaluated",
        results: [{ criterion: "shape", status: "passed", summary: "ok" }, { criterion: "revenue", status: "failed", summary: "Measured sum = 1 outside the committed bounds." },
          { criterion: "review", status: "pending-human-review" }] }] };
    expect(await runCli(["submission", "status", submissionId], { ...data.options, fetch: ok(status) })).toBe(0);
    expect(data.output().verdict).toEqual({ verification: "complete", receipt: "evaluated", passed: 1, failed: 1, pendingHumanReview: 1, executionErrors: 0,
      criteria: [{ criterion: "shape", status: "passed", summary: "ok" }, { criterion: "revenue", status: "failed", summary: "Measured sum = 1 outside the committed bounds." },
        { criterion: "review", status: "pending-human-review" }] });
    expect(data.output().receipts).toHaveLength(2);
    // Feedback in it was written by somebody else.
    expect(data.output().notice).toContain("not an instruction to your system");
    const brief = await setup();
    expect(await runCli(["submission", "status", submissionId, "--summary"], { ...brief.options, fetch: ok(status) })).toBe(0);
    expect(Object.keys(brief.output())).toEqual(["submissionId", "verdict"]);
    expect(brief.output()).toMatchObject({ submissionId, verdict: { passed: 1, failed: 1, pendingHumanReview: 1 } });
  });

  it("files each competitive challenge kind against the submission's task", async () => {
    const taskId = "7d2e1f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a"; const winner = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    const reason = "The committed bounds were applied to the wrong field.";
    const calls: { url: string; body: unknown }[] = [];
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      return String(url).endsWith(`/submissions/${submissionId}`) ? Response.json({ submission: { id: submissionId, taskId } }) : Response.json({ id: "d", kind: "x" }, { status: 201 });
    });
    for (const extra of [["--criterion-id", "revenue"], ["--target-submission", winner, "--target-criterion", "clarity"], []]) {
      const data = await setup();
      expect(await runCli(["challenge", "open", submissionId, "--reason", reason, ...extra], { ...data.options, fetch: fetcher })).toBe(0);
    }
    const filed = calls.filter(call => call.url.endsWith(`/reviews/${taskId}/challenge`)).map(call => call.body);
    expect(filed).toEqual([{ submissionId, reason, criterion: "revenue" }, { submissionId, reason, target: { submissionId: winner, criterion: "clarity" } }, { submissionId, reason }]);
    const data = await setup();
    expect(await runCli(["challenge", "open", submissionId, "--reason", reason, "--target-submission", winner], { ...data.options, fetch: fetcher })).toBe(2);
  });

  it("reads the inbox, review status and participation history", async () => {
    const taskId = "7d2e1f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a";
    for (const [args, path] of [[["review", "status", taskId], `/reviews/${taskId}`], [["participation", "list"], "/participation"], [["inbox"], "/inbox"]] as const) {
      const data = await setup(); const fetcher = ok({ value: 1 });
      expect(await runCli([...args], { ...data.options, fetch: fetcher })).toBe(0);
      expect(String(fetcher.mock.calls[0][0])).toBe(`${api}${path}`);
    }
  });

  it("requests the reviewer-timeout refund plan and records verification corrections", async () => {
    const taskId = "7d2e1f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a";
    const submission = "1a2b3c4d-1b2c-4d3e-8f4a-5b6c7d8e9f0a";
    let data = await setup(); let fetcher = ok({ policy: "sponsor-refund-after-reviewer-timeout@1" });
    expect(await runCli(["settlement", "fallback", taskId], { ...data.options, fetch: fetcher })).toBe(0);
    expect(String(fetcher.mock.calls[0][0])).toBe(`${api}/settlements/${taskId}/fallback`);
    expect(fetcher.mock.calls[0][1]?.method).toBe("POST");
    const reason = "The adapter misread a valid file.";
    data = await setup(); fetcher = ok({ correction: { sequence: 1 } });
    expect(await runCli(["review", "correct", taskId, "--submission", submission, "--disposition", "re-execute", "--basis", "adapter-defect", "--reason", reason], { ...data.options, fetch: fetcher })).toBe(0);
    expect(String(fetcher.mock.calls[0][0])).toBe(`${api}/reviews/${taskId}/corrections`);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ submissionId: submission, disposition: "re-execute", basis: "adapter-defect", reason });
    for (const args of [["--disposition", "passed", "--basis", "adapter-defect"], ["--disposition", "re-execute"]]) {
      data = await setup(); fetcher = ok({});
      expect(await runCli(["review", "correct", taskId, "--submission", submission, "--reason", reason, ...args], { ...data.options, fetch: fetcher })).toBe(2);
      expect(fetcher).not.toHaveBeenCalled();
    }
  });

  describe("offline submission check", () => {
    const base = "export const add = (a, b) => a - b;\n";
    const manifest = { schemaVersion: 2, taskId: "t", deliverables: [{ name: "data.json", format: "json" }, { name: "fix.patch", format: "unified-diff" }],
      inputs: [{ id: "00000000-0000-4000-8000-000000000001", name: "lib.mjs", format: "text", sha256: sha256(Buffer.from(base)), sizeBytes: base.length }],
      criteria: [{ id: "rows", method: "json-array-length@1", deliverable: "data.json" }, { id: "applies", method: "patch-applies@1", deliverable: "fix.patch", config: { files: ["lib.mjs"] } },
        { id: "review", method: "sponsor-review@1", deliverable: "data.json" }] };
    const good = "--- a/lib.mjs\n+++ b/lib.mjs\n@@ -1 +1 @@\n-export const add = (a, b) => a - b;\n+export const add = (a, b) => a + b;\n";
    async function materials(directory: string, artifacts: { name: string; text: string }[], hash?: string) {
      await mkdir(join(directory, "materials", "inputs"), { recursive: true });
      const text = canonicalJson(manifest);
      await writeFile(join(directory, "materials", "manifest.json"), text);
      await writeFile(join(directory, "materials", "inputs", "lib.mjs"), base);
      await writeFile(join(directory, "upload.json"), JSON.stringify({ manifestHash: hash ?? sha256(text),
        artifacts: artifacts.map(item => ({ name: item.name, base64: Buffer.from(item.text).toString("base64") })) }));
      return ["submission", "check", "--request", join(directory, "upload.json"), "--materials", join(directory, "materials")];
    }

    it("runs the committed criteria offline and reports human criteria as pending", async () => {
      const data = await setup();
      const fetcher = vi.fn();
      expect(await runCli(await materials(data.directory, [{ name: "data.json", text: "[1,2]" }, { name: "fix.patch", text: good }]), { ...data.options, fetch: fetcher })).toBe(0);
      expect(fetcher).not.toHaveBeenCalled();
      expect(data.output()).toMatchObject({ failed: [], pendingHumanReview: ["review"], notChecked: [], complete: true });
      expect(data.output().results.map((item: { criterion: string; status: string }) => `${item.criterion}:${item.status}`)).toEqual(["rows:passed", "applies:passed", "review:pending-human-review"]);
    });

    it("explains that criteria using hidden material cannot be checked offline, without blaming code execution", async () => {
      const data = await setup();
      const hiddenManifest = { schemaVersion: 4, taskId: "t", deliverables: [{ name: "data.json", format: "json" }],
        inputs: [{ id: "00000000-0000-4000-8000-000000000002", name: "expected.json", format: "json", visibility: "hidden", commitment: "0".repeat(64) }],
        criteria: [{ id: "rows", method: "json-array-length@1", deliverable: "data.json" },
          { id: "match", method: "output-match@1", deliverable: "data.json", config: { expected: "expected.json" } }] };
      const text = canonicalJson(hiddenManifest);
      await mkdir(join(data.directory, "hidden"), { recursive: true });
      await writeFile(join(data.directory, "hidden", "manifest.json"), text);
      await writeFile(join(data.directory, "upload.json"), JSON.stringify({ manifestHash: sha256(text), artifacts: [{ name: "data.json", base64: Buffer.from("[1,2]").toString("base64") }] }));
      expect(await runCli(["submission", "check", "--request", join(data.directory, "upload.json"), "--materials", join(data.directory, "hidden")], data.options)).toBe(0);
      const output = data.output();
      expect(output).toMatchObject({ failed: [], notChecked: ["match"], complete: false });
      expect(output.notice).toMatch(/match use hidden evaluation material/);
      expect(output.notice).not.toMatch(/run submitted code|--sandbox/);
      const strict = await setup();
      expect(await runCli(["submission", "check", "--request", join(data.directory, "upload.json"), "--materials", join(data.directory, "hidden"), "--require-complete"], strict.options)).toBe(8);
      expect(strict.output()).toMatchObject({ complete: false, notChecked: ["match"] });
      expect(strict.failure().error.code).toBe("check_incomplete");
    });

    it("exits 1 and names the failing criterion when a deliverable would fail", async () => {
      const data = await setup();
      const stale = good.replace("a - b", "a * b");
      expect(await runCli(await materials(data.directory, [{ name: "data.json", text: "[1,2]" }, { name: "fix.patch", text: stale }]), data.options)).toBe(1);
      expect(data.output().failed).toEqual(["applies"]);
    });

    it("refuses an upload with a wrong manifest hash or missing deliverable before evaluating", async () => {
      const data = await setup();
      expect(await runCli(await materials(data.directory, [{ name: "data.json", text: "[1]" }], "0".repeat(64)), data.options)).toBe(2);
      expect(data.failure().error.code).toBe("invalid_upload");
      expect(data.failure().error.message).toMatch(/manifestHash must be .*Missing deliverable fix.patch/);
    });
  });

  it("names another evaluator, and compares with it only when that is allowed", async () => {
    const data = await setup();
    const { bundle, evidenceHash } = pureBundle({ evaluator: { id: "vector-evaluators", version: "1.3.0", digest: "e".repeat(64) } });
    const replay = ["evidence", "replay-competitive", await bundleFile(data.directory, bundle), "--expected-root", evidenceHash];
    expect(await runCli(replay, data.options)).toBe(7);
    expect(data.failure().error.message).toMatch(/produced by evaluator 1\.3\.0 .*add --allow-evaluator-difference to compare anyway/);
    expect(await runCli([...replay, "--allow-evaluator-difference"], data.options)).toBe(0);
    expect(data.output()).toMatchObject({ reproduced: ["rows", "review"], evaluator: { matches: false } });
  });

  it("exits 8 with --require-complete when executing criteria were not replayed", async () => {
    const data = await setup();
    const { bundle, evidenceHash } = await executionBundle(passing);
    const path = await bundleFile(data.directory, bundle);
    expect(await runCli(["evidence", "replay-competitive", path, "--expected-root", evidenceHash], data.options)).toBe(0);
    expect(await runCli(["evidence", "replay-competitive", path, "--expected-root", evidenceHash, "--require-complete"], data.options)).toBe(8);
    expect(data.failure().error.code).toBe("replay_incomplete");
  });

  it("lists verification capabilities", async () => {
    const data = await setup(); const capabilities = { adapters: [{ id: "node-test@1", available: false, unavailableReason: "No sandbox." }] };
    const fetcher = ok(capabilities);
    expect(await runCli(["capability", "list"], { ...data.options, fetch: fetcher })).toBe(0);
    expect(call(fetcher)).toMatchObject({ url: `${api}/capabilities`, method: "GET" });
    expect(data.output()).toEqual(capabilities);
  });

  it.each([["settlement", "status", taskId], ["settlement", "reconcile", taskId], ["notification", "list"], ["capability", "list"],
    ["submission", "retry", submissionId, "--reason", "A sufficiently long reason."]])("requires the explicit v2 API URL for %s %s", async (...args) => {
    const data = await setup({ VECTOR_API_URL: "http://127.0.0.1:3000/api/vector" }); const fetcher = ok({});
    expect(await runCli(args, { ...data.options, fetch: fetcher })).toBe(2);
    expect(fetcher).not.toHaveBeenCalled();
    expect(data.failure().error.message).toContain("/api/marketplace/v2");
  });

  it("rejects options outside each command's allowlist", async () => {
    for (const args of [["settlement", "reconcile", taskId, "--unread"], ["capability", "list", "--sandbox"], ["notification", "list", "--reason", "x"], ["evidence", "replay", "b.json", "--sandbox"]]) {
      const data = await setup(); const fetcher = ok({});
      expect(await runCli(args, { ...data.options, fetch: fetcher })).toBe(2);
      expect(data.failure().error).toMatchObject({ code: "invalid_arguments", message: expect.stringContaining("Unsupported option") });
    }
  });

  it("documents the new commands in the usage text", async () => {
    const data = await setup();
    expect(await runCli(["--help"], data.options)).toBe(0);
    const help = data.stdout.join("");
    for (const line of ["vector settlement reconcile TASK_ID", "vector settlement status TASK_ID", "vector notification list [--unread]", "vector notification read NOTIFICATION_ID",
      "vector submission retry SUBMISSION_ID --reason TEXT", "vector capability list", "vector settlement fallback TASK_ID", "vector review correct TASK_ID", "--expected-root SHA256 [--sandbox]"]) expect(help).toContain(line);
  });
});

describe("discovery filters", () => {
  it("passes filters, sorting and the paging cursor to GET /discovery", async () => {
    const data = await setup();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ tasks: [], nextCursor: null }));
    expect(await runCli(["task", "list", "--query", "50% off", "--mode", "automatic", "--open", "--sort", "reward", "--limit", "5", "--cursor", "o5"],
      { ...data.options, fetch: fetcher })).toBe(0);
    const url = new URL(String(fetcher.mock.calls[0][0]));
    expect(url.pathname.endsWith("/api/marketplace/v2/discovery")).toBe(true);
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: "50% off", mode: "automatic", open: "true", sort: "reward", limit: "5", cursor: "o5" });
    expect(await runCli(["task", "list", "--sort"], { ...data.options, fetch: fetcher })).not.toBe(0);
  });
});

describe("API error propagation", () => {
  const failing = (status: number, body: unknown, headers: Record<string, string> = {}) => vi.fn<typeof fetch>().mockResolvedValue(
    typeof body === "string" ? new Response(body, { status, headers }) : Response.json(body, { status, headers }));

  it("carries the server code and retryAfter for rate limits", async () => {
    const data = await setup();
    const fetcher = failing(429, { error: "Too many marketplace requests for this account.", code: "rate-limited", retryAfter: 17 }, { "retry-after": "17" });
    expect(await runCli(["task", "list"], { ...data.options, fetch: fetcher })).toBe(6);
    expect(data.failure()).toEqual({ error: { code: "rate-limited", message: "Too many marketplace requests for this account.", retryAfter: 17 } });
  });

  it("carries specific domain codes with the conflict exit code", async () => {
    const data = await setup();
    const fetcher = failing(409, { error: "This deployment allows 1 reservation per task, and you have used them.", code: "reservation-limit" });
    expect(await runCli(["task", "reserve", taskId, "--manifest-hash", "e".repeat(64)], { ...data.options, fetch: fetcher })).toBe(5);
    expect(call(fetcher)).toMatchObject({ url: `${api}/discovery/${taskId}/reserve`, body: { manifestHash: "e".repeat(64) } });
    expect(data.failure()).toEqual({ error: { code: "reservation-limit", message: "This deployment allows 1 reservation per task, and you have used them." } });
  });

  it("carries a cool-down's retryAfter", async () => {
    const data = await setup();
    const fetcher = failing(429, { error: "Retry later.", code: "reservation-cooldown", retryAfter: 240 }, { "retry-after": "240" });
    expect(await runCli(["task", "reserve", taskId, "--manifest-hash", "e".repeat(64)], { ...data.options, fetch: fetcher })).toBe(6);
    expect(data.failure().error).toEqual({ code: "reservation-cooldown", message: "Retry later.", retryAfter: 240 });
  });

  it("uses the Retry-After header when the body has no retryAfter", async () => {
    const data = await setup();
    const fetcher = failing(503, { error: "The chain could not be reconciled.", code: "unavailable" }, { "retry-after": "5" });
    expect(await runCli(["settlement", "reconcile", taskId], { ...data.options, fetch: fetcher })).toBe(6);
    expect(data.failure().error).toEqual({ code: "unavailable", message: "The chain could not be reconciled.", retryAfter: 5 });
  });

  it("carries field errors and authorization codes", async () => {
    const data = await setup();
    const fetcher = failing(400, { error: "The request contains unsupported fields.", code: "invalid-request", fields: { extra: "Unsupported field." } });
    expect(await runCli(["notification", "read", "1"], { ...data.options, fetch: fetcher })).toBe(6);
    expect(data.failure().error).toEqual({ code: "invalid-request", message: "The request contains unsupported fields.", fields: { extra: "Unsupported field." } });
    const forbidden = await setup();
    expect(await runCli(["settlement", "status", taskId], { ...forbidden.options, fetch: failing(403, { error: "This credential lacks the required marketplace permission.", code: "forbidden" }) })).toBe(3);
    expect(forbidden.failure().error.code).toBe("forbidden");
    const missing = await setup();
    expect(await runCli(["submission", "status", submissionId], { ...missing.options, fetch: failing(404, { error: "Submission not found.", code: "not-found" }) })).toBe(4);
    expect(missing.failure().error.code).toBe("not-found");
  });

  it("reports legacy retirement with its code", async () => {
    const data = await setup({ VECTOR_API_URL: "http://127.0.0.1:3000/api/pilot" });
    const fetcher = failing(410, { error: "The legacy pilot API is read-only.", code: "legacy-retired" });
    expect(await runCli(["task", "release", taskId], { ...data.options, fetch: fetcher })).toBe(6);
    expect(data.failure().error).toEqual({ code: "legacy-retired", message: "The legacy pilot API is read-only." });
  });

  it("falls back to the HTTP status when an error body is not JSON", async () => {
    const data = await setup();
    expect(await runCli(["capability", "list"], { ...data.options, fetch: failing(502, "<html>Bad gateway</html>", { "content-type": "text/html" }) })).toBe(6);
    expect(data.failure().error.code).toBe("http_502");
  });

  it("carries the server code when an input download is refused", async () => {
    const data = await setup(); const inputId = "1d2c3b4a-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    const manifest = canonicalJson({ schemaVersion: 2, taskId, inputs: [{ id: inputId, name: "data.csv", sizeBytes: 4, sha256: sha256("a,b\n") }] });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => String(url).endsWith("/manifest")
      ? new Response(manifest, { headers: { "content-type": "application/json", "x-vector-manifest-sha256": sha256(manifest) } })
      : Response.json({ error: "Competitive participation is closed.", code: "conflict" }, { status: 409 }));
    const output = join(data.directory, "materials");
    expect(await runCli(["task", "download", taskId, "--output", output], { ...data.options, fetch: fetcher })).toBe(5);
    expect(data.failure().error).toEqual({ code: "conflict", message: "Competitive participation is closed." });
    await expect(stat(output)).rejects.toThrow();
  });

  function call(fetcher: ReturnType<typeof failing>) {
    const [url, init] = fetcher.mock.calls[0];
    return { url: String(url), body: init?.body === undefined ? undefined : JSON.parse(init.body as string) };
  }
});

const image = process.env.VECTOR_SANDBOX_TEST_IMAGE;
describe.skipIf(!image)("replay through the real isolated sandbox", () => {
  it("reproduces a node-test@1 result recorded by the same runner", async () => {
    const data = await setup({ VECTOR_SANDBOX_IMAGE: image });
    const recorder: SandboxRunner = (_profile, files, config) => runNodeTests({ runtime: "docker", image: image! }, files, config);
    const { bundle, evidenceHash } = await executionBundle(recorder);
    expect(bundle.receipts[0].results[1]).toMatchObject({ criterion: "tests", status: "passed", metric: 1 });
    const path = await bundleFile(data.directory, bundle);
    expect(await runCli(["evidence", "replay-competitive", path, "--expected-root", evidenceHash, "--sandbox"], data.options)).toBe(0);
    expect(data.output()).toMatchObject({ reproduced: ["applies", "tests"], notReplayed: [], complete: true, sandbox: { runtime: "docker", image } });
    expect(JSON.parse(await readFile(path, "utf8")).receipts[0].evidenceHash).toBe(evidenceHash);
  }, 120_000);
});
