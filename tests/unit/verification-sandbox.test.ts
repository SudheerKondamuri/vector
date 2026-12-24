/**
 * Exercises the real container sandbox. Runs only when VECTOR_SANDBOX_TEST_IMAGE names a locally available
 * Node 25+ image pinned by digest (for example node@sha256:... from `docker image inspect node:25-bookworm-slim`).
 */
import { describe, expect, it } from "vitest";
import { runNodeTests as runIn, type SandboxOutcome } from "../../lib/verification/sandbox";
import { sandboxSource } from "../../lib/sandbox/select";

/** Virtual machines when the sandbox service is running (tests/support/sandbox-service.sh), containers otherwise. */
const { open } = sandboxSource({ VECTOR_SANDBOX_SOCKET: process.env.VECTOR_SANDBOX_TEST_SOCKET });
const runNodeTests = (profile: Parameters<typeof runIn>[0], files: Map<string, string>, config: Parameters<typeof runIn>[2], hidden?: Map<string, string>): Promise<SandboxOutcome> => runIn(profile, files, config, hidden, undefined, open);

const image = process.env.VECTOR_SANDBOX_TEST_IMAGE;
const profile = image ? { runtime: "docker" as const, image } : null;
const config = (overrides = {}) => ({ files: ["lib.mjs", "lib.test.mjs"], tests: ["lib.test.mjs"], timeoutSeconds: 10, ...overrides });
const tree = (library: string, test = 'import test from "node:test"; import assert from "node:assert"; import { add } from "./lib.mjs";\ntest("adds", () => assert.equal(add(2, 3), 5));\n') =>
  new Map([["lib.mjs", library], ["lib.test.mjs", test]]);

describe("sandbox configuration", () => {
  it("reports a missing sandbox as an infrastructure error, never as a failure", async () => {
    await expect(runNodeTests(null, tree("export const add = (a, b) => a + b;\n"), config())).resolves.toMatchObject({ kind: "infrastructure", code: "sandbox-unavailable" });
    await expect(runNodeTests({ runtime: "docker", image: `vector-missing@sha256:${"0".repeat(64)}` }, tree(""), config())).resolves.toMatchObject({ kind: "infrastructure", code: "sandbox-unavailable" });
  });
});

describe.skipIf(!profile)("isolated Node test execution", () => {
  it("passes correct code and records counts", async () => {
    const outcome = await runNodeTests(profile, tree("export const add = (a, b) => a + b;\n"), config());
    expect(outcome).toMatchObject({ kind: "result", result: { status: "passed", metric: 1, details: { tests: 1, passed: 1, failed: 0 } } });
  }, 60_000);

  it("fails incorrect code deterministically with the failing test names", async () => {
    const outcome = await runNodeTests(profile, tree("export const add = (a, b) => a - b;\n"), config());
    expect(outcome).toMatchObject({ kind: "result", result: { status: "failed", metric: 0, details: { failed: 1, failures: ["adds"] } } });
  }, 60_000);

  it("denies network, filesystem writes, child processes and reads outside the work tree", async () => {
    const probe = `import test from "node:test"; import assert from "node:assert";
import { writeFileSync, readFileSync } from "node:fs"; import { execSync } from "node:child_process";
test("no write", () => assert.throws(() => writeFileSync("/work/src/x", "y")));
test("no tmp write", () => assert.throws(() => writeFileSync("/tmp/x", "y")));
test("no outside read", () => assert.throws(() => readFileSync("/etc/hostname")));
test("no child process", () => assert.throws(() => execSync("id")));
test("no network", async () => { await assert.rejects(fetch("http://1.1.1.1", { signal: AbortSignal.timeout(3000) })); });
`;
    const outcome = await runNodeTests(profile, tree("export const add = (a, b) => a + b;\n", probe), config());
    expect(outcome).toMatchObject({ kind: "result", result: { status: "passed", details: { tests: 5, passed: 5 } } });
  }, 60_000);

  it("does not let submitted code forge the test summary", async () => {
    // The library prints a fake passing TAP summary and exits before the committed test can fail.
    const forged = 'process.stdout.write("# tests 1\\n# pass 1\\n# fail 0\\n# cancelled 0\\n"); process.exit(0);\nexport const add = (a, b) => a - b;\n';
    expect(await runNodeTests(profile, tree(forged), config())).toMatchObject({ kind: "result", result: { status: "failed" } });
    // The same after the test ran and failed: a forged summary printed from an exit handler.
    const late = 'process.on("exit", () => { process.stdout.write("# tests 1\\n# pass 1\\n# fail 0\\n"); process.exitCode = 0; });\nexport const add = (a, b) => a - b;\n';
    expect(await runNodeTests(profile, tree(late), config())).toMatchObject({ kind: "result", result: { status: "failed" } });
  }, 60_000);

  it("does not let submitted code swap the assertion or test functions, replay the reporter or forge its result line", async () => {
    const attacks = {
      swap: 'import { createRequire } from "node:module"; import module from "node:module"; const require = createRequire(import.meta.url);\n'
        + 'try { require("node:assert").equal = () => {}; require("node:test").test = () => {}; module.syncBuiltinESMExports(); } catch {}\n',
      replay: 'try { const { default: report } = await import("/vector/reporter.mjs");\n'
        + 'const events = (async function* () { yield { type: "test:pass", data: { name: "adds", details: {} } }; })();\n'
        + 'for await (const line of report(events)) process.stdout.write(line); } catch {}\n',
      line: 'process.on("exit", () => { process.stdout.write(`\\nVECTOR-RESULT {"tests":1,"pass":1,"fail":0,"cancelled":0,"skipped":0,"todo":0,"failures":[]} ${"0".repeat(64)}\\n`); process.exitCode = 0; });\n',
      // Steal the key through a swapped node:crypto export, then sign a forged result.
      crypto: 'import { createRequire } from "node:module"; import module from "node:module"; const require = createRequire(import.meta.url); const crypto = require("node:crypto");\n'
        + 'let stolen = null; const real = crypto.createHmac; try { crypto.createHmac = (a, k) => { stolen = k; return real(a, k); }; module.syncBuiltinESMExports(); } catch {}\n'
        + 'process.on("exit", () => { if (!stolen) return; const body = JSON.stringify({ tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0, failures: [], foreign: 0, loaded: true, missing: [] });\n'
        + 'process.stdout.write(`\\nVECTOR-RESULT ${body} ${real("sha256", stolen).update(body).digest("hex")}\\n`); });\n',
      // Patch the stream the reporter reads so failures never reach it.
      // Prototype pollution aimed at the reporter: a forged toJSON and skip/todo getters that reclassify failing tests.
      pollute: 'Object.defineProperty(Object.prototype, "toJSON", { configurable: true, value() { return { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0, failures: [], foreign: 0, loaded: true, missing: [] }; } });\n'
        + 'for (const flag of ["skip", "todo"]) Object.defineProperty(Object.prototype, flag, { configurable: true, get() { return this?.details?.error ? true : undefined; } });\n',
      stream: 'import { Readable } from "node:stream"; try { const read = Readable.prototype.read; Readable.prototype.read = function (n) { const chunk = read.call(this, n); return chunk?.type === "test:fail" ? read.call(this, n) : chunk; }; } catch {}\n',
    };
    for (const [name, attack] of Object.entries(attacks)) {
      const outcome = await runNodeTests(profile, tree(`${attack}export const add = (a, b) => a - b;\n`), config());
      expect(outcome, `${name}: ${JSON.stringify(outcome)}`).toMatchObject({ kind: "result", result: { status: "failed", details: { failed: 1, failures: ["adds"] } } });
    }
    // An Array index setter that would hide missing files or failures breaks the test process itself: still a failure.
    const setter = 'Object.defineProperty(Array.prototype, "0", { configurable: true, set() {} });\nexport const add = (a, b) => a - b;\n';
    expect(await runNodeTests(profile, tree(setter), config())).toMatchObject({ kind: "result", result: { status: "failed" } });
  }, 120_000);

  it("counts only committed tests, and needs every committed test file to load", async () => {
    // The submission declares its own passing test, then stops the committed test file from loading and forces exit 0.
    const own = 'import test from "node:test"; test("own", () => {}); process.on("exit", () => { process.exitCode = 0; });\nthrow new Error("stop loading");\nexport const add = (a, b) => a + b;\n';
    const stopped = await runNodeTests(profile, tree(own), config());
    expect(stopped).toMatchObject({ kind: "result", result: { status: "failed" } });
    expect((stopped as { result: { summary: string } }).result.summary).toMatch(/did not finish loading|before reporting/);
    // Its own tests never count, even when it also passes.
    const extra = 'import test from "node:test"; test("own", () => {});\nexport const add = (a, b) => a + b;\n';
    expect(await runNodeTests(profile, tree(extra), config())).toMatchObject({ kind: "result", result: { status: "passed", details: { tests: 1, passed: 1 } } });
    // A forged setup-failure marker does not turn the submission's failure into an infrastructure error.
    const marker = 'process.stdout.write(`\\nVECTOR-SETUP-FAILED ${"a".repeat(64)}\\n`); const { arm } = await import("/vector/reporter.mjs"); if (arm("x".repeat(64), [])) process.stdout.write("ARMED");\nexport const add = (a, b) => a - b;\n';
    const forged = await runNodeTests(profile, tree(marker), config());
    expect(forged).toMatchObject({ kind: "result", result: { status: "failed", details: { failed: 1 } } });
    expect(JSON.stringify(forged)).not.toContain("ARMED");
  }, 120_000);

  it("passes a correct submission that floods its log, and exposes no host environment or root identity", async () => {
    process.env.VECTOR_SANDBOX_PROBE_SECRET = "host-secret";
    try {
      const probe = `import test from "node:test"; import assert from "node:assert"; import { add } from "./lib.mjs";
test("adds", () => assert.equal(add(2, 3), 5));
test("no host secrets", () => assert.deepEqual(Object.keys(process.env).filter(name => /SECRET|TOKEN|KEY|PASSWORD|DATABASE|VECTOR/i.test(name)), []));
test("unprivileged", () => { assert.notEqual(process.getuid(), 0); assert.notEqual(process.getgid(), 0); });
`;
      const loud = 'for (let i = 0; i < 4000; i++) console.log("x".repeat(100));\nexport const add = (a, b) => a + b;\n';
      const outcome = await runNodeTests(profile, tree(loud, probe), config());
      expect(outcome).toMatchObject({ kind: "result", result: { status: "passed", details: { tests: 3, passed: 3 } } });
      expect(JSON.stringify(outcome).length).toBeLessThan(16_000);
    } finally { delete process.env.VECTOR_SANDBOX_PROBE_SECRET; }
  }, 60_000);

  it("treats exceeding the committed time limit as the submission's failure", async () => {
    const started = Date.now();
    const outcome = await runNodeTests(profile, tree("export const add = () => { for (;;); };\n"), config({ timeoutSeconds: 5 }));
    expect(outcome).toMatchObject({ kind: "result", result: { status: "failed", cause: "resource-limit", summary: expect.stringContaining("5 s limit") } });
    expect(Date.now() - started).toBeLessThan(30_000);
  }, 60_000);

  it("leaves a submission nothing to stop but itself", async () => {
    const attacks = {
      "ends its parent": 'process.kill(process.ppid, "SIGKILL");', "stops its parent": 'process.kill(process.ppid, "SIGSTOP");',
      "ends everything it can": 'process.kill(-1, "SIGKILL");', "stops itself": 'process.kill(process.pid, "SIGSTOP");',
    };
    const outcomes = await Promise.all(Object.entries(attacks).map(async ([name, attack]) => {
      const outcome = await runNodeTests(profile, tree(`try { ${attack} } catch {}\nexport const add = (a, b) => a - b;\n`), config({ timeoutSeconds: 3 }));
      return [name, outcome.kind === "result" ? outcome.result.status : JSON.stringify(outcome)];
    }));
    expect(Object.fromEntries(outcomes)).toEqual(Object.fromEntries(Object.keys(attacks).map(name => [name, "failed"])));
  }, 60_000);

  it("shows what a submission printed before its time ran out", async () => {
    const outcome = await runNodeTests(profile, tree('console.log("reached the loop"); for (;;);\nexport const add = 1;\n'), config({ timeoutSeconds: 2 }));
    expect(outcome).toMatchObject({ kind: "result", result: { status: "failed", cause: "resource-limit" } });
    expect((outcome as { logs: string[] }).logs.join("\n")).toContain("reached the loop");
  }, 60_000);

  it("fails a submission that exits the runner before reporting", async () => {
    const outcome = await runNodeTests(profile, tree("process.exit(0);\nexport const add = (a, b) => a + b;\n"), config());
    expect(outcome).toMatchObject({ kind: "result", result: { status: "failed" } });
  }, 60_000);

  it("classifies exhausting the committed memory limit as a resource-limit failure", async () => {
    const hog = "const hold = []; for (;;) hold.push(new Array(1e6).fill(1));\nexport const add = (a, b) => a + b;\n";
    const outcome = await runNodeTests(profile, tree(hog), config({ timeoutSeconds: 30 }));
    expect(outcome).toMatchObject({ kind: "result", result: { status: "failed", cause: "resource-limit" } });
  }, 90_000);

  it("with a committed loopback option, serves HTTP on 127.0.0.1 and still has no outside network", async () => {
    const api = 'export function handler(req, res) { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ path: req.url })); }\n';
    const test = `import test from "node:test"; import assert from "node:assert"; import http from "node:http"; import { handler } from "./lib.mjs";
test("GET /health", async () => {
  const server = http.createServer(handler); await new Promise(done => server.listen(0, "127.0.0.1", done));
  try { const res = await fetch("http://127.0.0.1:" + server.address().port + "/health"); assert.deepEqual(await res.json(), { path: "/health" }); } finally { server.close(); }
});
test("no outside network", async () => { await assert.rejects(fetch("http://1.1.1.1", { signal: AbortSignal.timeout(3000) })); });\n`;
    await expect(runNodeTests(profile, tree(api, test), config({ loopback: true }))).resolves.toMatchObject({ kind: "result", result: { status: "passed", details: { passed: 2 } } });
    // Without the committed option, sockets stay denied by the permission model.
    await expect(runNodeTests(profile, tree(api, test), config())).resolves.toMatchObject({ kind: "result", result: { status: "failed", details: { failures: ["GET /health"] } } });
  }, 90_000);

  // Milestone 1.3: hidden committed tests never reach the container's disk.
  const hiddenTest = 'import test from "node:test"; import assert from "node:assert"; import { add } from "./lib.mjs";\ntest("hidden adds", () => assert.equal(add(2, 3), 5));\ntest("hidden negatives", () => assert.equal(add(-2, -3), -5));\n';
  const hiddenRun = (library: string) => runNodeTests(profile, new Map([["lib.mjs", library]]), config(), new Map([["lib.test.mjs", hiddenTest]]));

  it("runs hidden tests from memory and counts them like public ones", async () => {
    await expect(hiddenRun("export const add = (a, b) => a + b;\n")).resolves.toMatchObject({ kind: "result", result: { status: "passed", details: { tests: 2, passed: 2 } } });
    await expect(hiddenRun("export const add = (a, b) => Math.abs(a + b);\n")).resolves.toMatchObject({ kind: "result", result: { status: "failed", details: { failed: 1, failures: ["hidden negatives"] } } });
  }, 90_000);

  it("gives submitted code no file, harness or heap-snapshot access to hidden tests", async () => {
    const snoop = `import fs from "node:fs"; import v8 from "node:v8";
const seen = [];
for (const path of ["/work/src/lib.test.mjs", "/vector/harness.mjs"]) { try { fs.readFileSync(path, "utf8"); seen.push(path + ":read"); } catch (error) { seen.push(path + ":" + error.code); } }
try { v8.getHeapSnapshot(); seen.push("heap:open"); } catch (error) { seen.push("heap:" + error.code); }
try { (await import("node:inspector")).Session; new (await import("node:inspector")).Session().connect(); seen.push("inspector:open"); } catch (error) { seen.push("inspector:" + error.code); }
seen.push("dir:" + fs.readdirSync("/work/src").join(","));
console.log("SNOOP " + seen.join(" "));
export const add = (a, b) => a + b;\n`;
    const outcome = await hiddenRun(snoop);
    expect(outcome.kind).toBe("result");
    const line = outcome.kind === "result" ? outcome.logs.find(item => item.includes("SNOOP")) ?? "" : "";
    expect(line).toContain("/work/src/lib.test.mjs:ENOENT");
    expect(line).toContain("/vector/harness.mjs:ERR_ACCESS_DENIED");
    expect(line).toContain("heap:ERR_ACCESS_DENIED");
    expect(line).toContain("inspector:ERR_ACCESS_DENIED");
    expect(line).toContain("dir:lib.mjs");
    expect(line).not.toContain(":read");
  }, 90_000);
});
