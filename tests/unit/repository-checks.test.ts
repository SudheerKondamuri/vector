/** Checks that run a repository's own commands: how results are decided, and what the real sandbox lets a submission do. */
import { describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import { Readable } from "node:stream";
import { ADAPTERS } from "../../lib/verification/adapters";
import { launcherOver, type Launcher, type RunPlan, type RunReport } from "../../lib/verification/launcher";
import { checkEnvironments, sandboxProfile } from "../../lib/verification/profile";
import { sandboxSource } from "../../lib/sandbox/select";
import { createdPaths, evaluateCheck, protectedChanges, type CheckMaterials, type CheckSubject } from "../../lib/verification/repository";
import { sha256 } from "../../lib/platform/canonical";
import { treeDigest } from "../../lib/work/snapshot";
import { orderedTree, writeArchive } from "../../lib/work/tar";

const archive = (files: Record<string, string>) => {
  const tree = orderedTree(Object.entries(files).map(([path, content]) => ({ path, mode: "644" as const, sizeBytes: Buffer.byteLength(content), sha256: sha256(content) })));
  return { tree, open: async () => Readable.from(writeArchive(tree, async function* (file) { yield Buffer.from(files[file.path]); })) };
};
const subject = (files: Record<string, string>, changed: string[] = Object.keys(files)): CheckSubject => {
  const { tree, open } = archive(files);
  return { artifactHash: "a".repeat(64), tree: { digest: treeDigest(tree), sizeBytes: 1000, changed, created: createdPaths([], changed), growth: 1, open } };
};
const image = (name: string) => `${name}@sha256:${"0".repeat(64)}`;
const materials = (inputs: Record<string, string> = {}, images: Record<string, string> = { node: image("node") }): CheckMaterials => ({ inputs: new Map(Object.entries(inputs).map(([name, text]) => [name, Buffer.from(text)])), dependencies: new Map(), images });
const criterion = (method: string, config: object) => ({ id: "c", method, deliverable: "changes", config });
const step = (exit: number, stdout = "", truncated = false) => ({ exit, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0), truncated });
/** A launcher that answers from a list and keeps the plans it was given. */
const answering = (...reports: RunReport[]) => { const plans: RunPlan[] = []; const launcher: Launcher = async plan => { plans.push(plan); return reports[plans.length - 1]; }; return { launcher, plans }; };
const ran = (steps: ReturnType<typeof step>[], ended: "completed" | "time-limit" | "memory-limit" = "completed"): RunReport => ({ kind: "ran", ended, steps });

describe("configuration of checks", () => {
  it("names the files and folders a delivery creates", () => {
    expect(createdPaths(["src/a.js", "vendor/x/y.js"], ["src/b.js", "vendor/z/w/q.js", "new"])).toEqual(["src/b.js", "vendor/z", "vendor/z/w", "vendor/z/w/q.js", "new"]);
    // A file that becomes a folder is new as a folder.
    expect(createdPaths(["a"], ["a/b"])).toEqual(["a", "a/b"]);
  });

  it("accepts what can be committed and explains what cannot", () => {
    const config = (method: keyof typeof ADAPTERS, raw: unknown) => ADAPTERS[method].config(raw);
    expect(config("repository-tests@1", { environment: "node", commands: [" npm test "], protected: ["test/", "test"] })).toEqual({ environment: "node", commands: ["npm test"], timeoutSeconds: 300, protected: ["test"] });
    for (const [raw, message] of [[{ commands: ["x"] }, /environment/], [{ environment: "node", commands: [] }, /commands/], [{ environment: "node", commands: ["x"], timeoutSeconds: 5 }, /at least 10/], [{ environment: "node", commands: ["x"], timeoutSeconds: 9999 }, /timeoutSeconds/],
      [{ environment: "node", commands: ["x"], protected: ["../x"] }, /protected/], [{ environment: "node", commands: ["x"], tests: [{ input: "a.ts", path: ".git/hooks/x" }] }, /tests.path/], [{ environment: "node", commands: ["x"], tests: [{ input: "a", path: "t" }, { input: "b", path: "t" }] }, /repeat/],
      [{ environment: "node", commands: ["x"], network: true }, /Unsupported/]] as const) expect(() => config("repository-tests@1", raw)).toThrow(message);
    expect(() => config("program-output@1", { environment: "node", cases: [{ command: "x" }] })).toThrow(/expected/);
    expect(() => config("program-output@1", { environment: "node", cases: [{ command: "x", expected: "e" }], format: "xml" })).toThrow(/format/);
    expect(() => config("score@1", { environment: "node", scorer: { command: "x", files: ["output"], example: "e" } })).toThrow(/output/);
    expect(() => config("score@1", { environment: "node", scorer: { command: "x", files: ["s"] } })).toThrow(/example/);
    expect(() => config("score@1", { environment: "node", scorer: { command: "x", files: ["s"], example: "e" }, minimum: 2, maximum: 1 })).toThrow(/minimum/);
    // Expected outputs are read when the agreement is committed, so a broken one never reaches a participant.
    const output = config("program-output@1", { environment: "node", cases: [{ command: "x", expected: "e.json" }], format: "json" });
    expect(() => ADAPTERS["program-output@1"].checkMaterial!(output, new Map([["e.json", "{"]]), "json")).toThrow(/not valid json/);
  });

  it("offers only images pinned by digest", () => {
    expect(checkEnvironments(`python-3.12=${image("python")}, go=${image("golang")}`)).toEqual({ "python-3.12": image("python"), go: image("golang") });
    for (const value of ["python=python:3.12", "Python=x", `a=${image("x")},a=${image("y")}`]) expect(() => checkEnvironments(value)).toThrow(/VECTOR_CHECK_ENVIRONMENTS/);
    expect(sandboxProfile({ VECTOR_VERIFICATION_SANDBOX: "docker", VECTOR_SANDBOX_IMAGE: image("node") })?.environments).toEqual({ node: image("node") });
  });
});

describe("results of checks", () => {
  const tests = criterion("repository-tests@1", { environment: "node", commands: ["build", "test"], protected: ["test"], timeoutSeconds: 60 });

  it("passes only when every command succeeds, and names the one that did not", async () => {
    const good = answering(ran([step(0), step(0)]));
    expect((await evaluateCheck(tests, subject({ "a.js": "1" }), materials(), good.launcher)).result).toMatchObject({ status: "passed", metric: 2, details: { commands: [{ command: "build", exit: 0 }, { command: "test", exit: 0 }] } });
    expect(good.plans[0]).toMatchObject({ timeoutMs: 60_000, stopOnFailure: true, image: image("node") });
    const bad = await evaluateCheck(tests, subject({ "a.js": "1" }), materials(), answering(ran([step(0), step(3, "1 failing")])).launcher);
    expect(bad.result).toMatchObject({ status: "failed", cause: "participant-invalid", summary: "\"test\" exited with 3.", metric: 1, details: { commands: [{ command: "build", exit: 0 }, { command: "test", exit: 3 }] } });
    expect(bad.logs).toContain("c: 1 failing");
  });

  it("keeps the output that explains a failure when there is too much of it", async () => {
    const noise = Array.from({ length: 500 }, (_, index) => `line ${index}`).join("\n");
    const many = criterion("repository-tests@1", { environment: "node", commands: ["a", "b", "c", "d"] });
    const { logs } = await evaluateCheck(many, subject({ "a.js": "1" }), materials(), answering(ran([step(0, noise), step(0, noise), step(0, noise), step(1, `${noise}\nthe reason`)])).launcher);
    expect(logs.length).toBeLessThan(100);
    expect(logs.at(-2)).toBe("c: the reason");
    expect(logs.filter(line => line === "c: line 499")).toHaveLength(4);
  });

  it("blames a delivery for lack of space only when the delivery added to the files", async () => {
    const check = criterion("repository-tests@1", { environment: "node", commands: ["x"] });
    const full = (growth: number, archive = 0) => { const delivery = subject({ "a.js": "1" }); return evaluateCheck(check, { ...delivery, tree: { ...delivery.tree!, growth } }, materials(), answering({ kind: "no-space", archive }).launcher); };
    expect((await full(10)).result).toMatchObject({ status: "failed", summary: expect.stringContaining("do not fit") });
    expect((await full(0)).result).toMatchObject({ status: "execution-error", summary: expect.stringContaining("not at fault") });
  });

  it("separates committed limits from failures of the sandbox", async () => {
    const result = async (report: RunReport) => (await evaluateCheck(tests, subject({ "a.js": "1" }), materials(), answering(report).launcher)).result;
    expect(await result(ran([step(0)], "time-limit"))).toMatchObject({ status: "failed", cause: "resource-limit", summary: "\"test\" did not finish within the committed 60 seconds." });
    expect(await result(ran([], "memory-limit"))).toMatchObject({ status: "failed", cause: "resource-limit" });
    expect(await result({ kind: "infrastructure", code: "sandbox-failed", message: "gone" })).toMatchObject({ status: "execution-error", cause: "infrastructure" });
    expect((await evaluateCheck(tests, subject({ "a.js": "1" }), materials({}, {}), answering().launcher)).result).toMatchObject({ status: "execution-error", code: "sandbox-unavailable" });
  });

  it("does not run a delivery that touches a protected path", async () => {
    const { launcher, plans } = answering();
    const { result } = await evaluateCheck(tests, subject({ "test/a.test.js": "1" }), materials(), launcher);
    expect(result).toMatchObject({ status: "failed", details: { protected: ["test/a.test.js"] } });
    expect(plans).toEqual([]);
    expect(protectedChanges(["testing/a", "test", "test/x"], ["test"])).toEqual(["test", "test/x"]);
  });

  it("compares printed output outside the sandbox, with the committed tolerances", async () => {
    const config = { environment: "node", build: "make", cases: [{ command: "run 1", expected: "one.json" }, { command: "run 2", stdin: "two.in", expected: "two.json" }], format: "json", absoluteTolerance: 0.1 };
    const inputs = { "one.json": "[1]", "two.json": "{\"total\":5}", "two.in": "2 3" };
    const evaluate = async (steps: ReturnType<typeof step>[], ended?: "time-limit") => { const run = answering(ran(steps, ended)); return { ...(await evaluateCheck(criterion("program-output@1", config), subject({ "a.js": "1" }), materials(inputs), run.launcher)).result, plan: run.plans[0] }; };
    const passed = await evaluate([step(0), step(0, "[1.05]\n"), step(0, "{\"total\":5}")]);
    expect(passed).toMatchObject({ status: "passed", metric: 2 });
    // The expected outputs are nowhere in what the sandbox received.
    expect(JSON.stringify(passed.plan.steps)).not.toContain("total");
    expect(passed.plan.steps[2].stdin?.toString()).toBe("2 3");
    expect(passed.plan.archives).toHaveLength(1);
    expect(await evaluate([step(0), step(0, "[2]"), step(4)])).toMatchObject({ status: "failed", metric: 0, details: { cases: [{ matched: false, reason: "[0]: number outside the committed tolerance" }, { matched: false, reason: "exited with 4" }] } });
    expect(await evaluate([step(2)])).toMatchObject({ status: "failed", summary: "The build exited with 2." });
    expect(await evaluate([step(0), step(0, "[1]")], "time-limit")).toMatchObject({ status: "failed", cause: "resource-limit", metric: 1 });
    expect(await evaluate([step(0), step(0, "[1]", true), step(0, "nonsense")])).toMatchObject({ status: "failed", metric: 0 });
  });

  it("scores output in a sandbox of its own, and tells a broken scorer from output that breaks it", async () => {
    const config = { environment: "node", run: { command: "solve" }, scorer: { command: "score", files: ["score.js"], example: "good" }, minimum: 10 };
    const evaluate = async (...reports: RunReport[]) => { const run = answering(...reports); return { ...(await evaluateCheck(criterion("score@1", config), subject({ "secret.js": "1" }), materials({ "score.js": "x", good: "example" }), run.launcher)).result, plans: run.plans }; };
    const good = await evaluate(ran([step(0, "answer")]), ran([step(0, "checked\n12.5\n")]));
    expect(good).toMatchObject({ status: "passed", metric: 12.5 });
    const names: string[] = [];
    for await (const chunk of await good.plans[1].archives[0].open()) names.push(Buffer.from(chunk as Uint8Array).subarray(0, 100).toString("latin1").split("\0")[0]);
    expect(names).toEqual(expect.arrayContaining(["output", "score.js"]));
    expect(names.join()).not.toContain("secret");
    expect(await evaluate(ran([step(0, "a")]), ran([step(0, "9")]))).toMatchObject({ status: "failed", metric: 9 });
    expect(await evaluate(ran([step(0, "a")]), ran([step(1, "not a permutation")]))).toMatchObject({ status: "failed", summary: "The scorer rejected the output: not a permutation" });
    expect(await evaluate(ran([step(5)]))).toMatchObject({ status: "failed", summary: expect.stringContaining("nothing to score") });
    for (const report of [ran([step(2)]), ran([step(0, "NaN")]), ran([step(0, "")]), ran([], "time-limit"), ran([], "memory-limit")]) {
      const limit = report.kind === "ran" && report.ended !== "completed";
      expect(await evaluate(ran([step(0, "a")]), report, ran([step(0, "4")]))).toMatchObject({ status: "failed", cause: limit ? "resource-limit" : "participant-invalid", summary: expect.stringContaining("works on the task's example") });
      // Rejecting the example is as much a defect as breaking on it.
      for (const example of [report, ran([step(1)])]) expect(await evaluate(ran([step(0, "a")]), report, example)).toMatchObject({ status: "execution-error", cause: "evaluator-config-defect" });
    }
    expect(await evaluate(ran([step(0, "a")]), ran([step(2)]), { kind: "infrastructure", code: "sandbox-failed", message: "gone" })).toMatchObject({ status: "execution-error", code: "sandbox-failed" });
    const direct = answering(ran([step(0, "3")]));
    const { run: _run, minimum: _minimum, ...scorerOnly } = config;
    expect((await evaluateCheck(criterion("score@1", scorerOnly), { artifactHash: "b", content: Buffer.from("[1]") }, materials({ "score.js": "x", good: "example" }), direct.launcher)).result).toMatchObject({ status: "passed", metric: 3 });
    expect(direct.plans).toHaveLength(1);
  });
});

const sandbox = process.env.VECTOR_SANDBOX_TEST_IMAGE;
describe.skipIf(!sandbox)("checks in the real sandbox", () => {
  /** Virtual machines when the sandbox service is running (tests/support/sandbox-service.sh), containers otherwise. */
  const launcher = launcherOver(sandboxSource({ VECTOR_SANDBOX_SOCKET: process.env.VECTOR_SANDBOX_TEST_SOCKET }).open);
  const environments: Record<string, string> = { node: sandbox ?? "", ...checkEnvironments(process.env.VECTOR_CHECK_TEST_ENVIRONMENTS) };
  const evaluate = (files: Record<string, string>, config: object, inputs: Record<string, string> = {}, method = "repository-tests@1", extra: Partial<CheckMaterials> = {}) =>
    evaluateCheck(criterion(method, { environment: "node", timeoutSeconds: 120, ...config }), subject(files), { ...materials(inputs, environments), ...extra }, launcher);
  const project = (body: string) => ({ "package.json": "{\"type\":\"module\"}", "src/deep/add.js": body, "test/add.test.js": "import test from 'node:test'; import assert from 'node:assert'; import { add } from '../src/deep/add.js'; test('adds', () => assert.equal(add(1, 2), 3));" });

  it("runs a project with folders, and a test file added after the delivery", async () => {
    const good = await evaluate(project("export const add = (a, b) => a + b;"), { commands: ["node --test"] });
    expect(good.result, good.logs.join("\n")).toMatchObject({ status: "passed" });
    const bad = await evaluate(project("export const add = () => 3;"), { commands: ["node --test"], tests: [{ input: "more.js", path: "test/more.test.js" }] },
      { "more.js": "import test from 'node:test'; import assert from 'node:assert'; import { add } from '../src/deep/add.js'; test('adds more', () => assert.equal(add(4, 5), 9));" });
    expect(bad.result).toMatchObject({ status: "failed", cause: "participant-invalid" });
    expect(bad.logs.join("\n")).toContain("adds more");
  }, 120_000);

  it("unpacks committed dependencies, and refuses files that do not match their digest", async () => {
    const parts: Buffer[] = [];
    for await (const part of await archive({ "node_modules/left/package.json": "{\"main\":\"i.js\"}", "node_modules/left/i.js": "module.exports = 7" }).open()) parts.push(part as Buffer);
    const packed = gzipSync(Buffer.concat(parts));
    const run = (digest: string) => evaluate({ "main.cjs": "process.exit(require('left') === 7 ? 0 : 1)" }, { commands: ["node main.cjs"], dependencies: ["deps.tar.gz"] }, {}, undefined, { dependencies: new Map([["deps.tar.gz", { sha256: digest, open: async () => Readable.from([packed]) }]]) });
    expect((await run(sha256(packed))).result).toMatchObject({ status: "passed" });
    expect((await run("0".repeat(64))).result).toMatchObject({ status: "execution-error", code: "input-integrity" });
    const files = subject({ "a.js": "1" });
    files.tree!.digest = "0".repeat(64);
    expect((await evaluateCheck(criterion("repository-tests@1", { environment: "node", commands: ["true"] }), files, materials({}, environments), launcher)).result).toMatchObject({ status: "execution-error", code: "input-integrity" });
  }, 120_000);

  it("keeps a hostile submission inside its limits", async () => {
    // It ends with a failure so that every line it printed is kept.
    const hostile = `process.exitCode = 3; const fs = require('fs'), os = require('os');
      const tries = { root: () => fs.writeFileSync('/etc/x', 'x'), docker: () => fs.statSync('/var/run/docker.sock'), user: () => { if (process.getuid() !== 65534) throw 0; process.setuid(0); } };
      for (const [name, attempt] of Object.entries(tries)) { try { attempt(); console.log('ESCAPED', name); } catch { console.log('held', name); } }
      console.log('interfaces', Object.keys(os.networkInterfaces()).join());
      console.log('secrets', Object.keys(process.env).filter(key => /VECTOR|DATABASE|KEY|TOKEN|SECRET/.test(key)).join() || 'none');
      require('net').connect(443, '1.1.1.1').on('connect', () => console.log('ESCAPED network')).on('error', () => console.log('held network'));`;
    const { result, logs } = await evaluate({ "x.cjs": hostile }, { commands: ["node x.cjs"] });
    expect(result.summary, logs.join("\n")).toContain("exited with 3");
    const said = logs.join("\n");
    expect(said).not.toContain("ESCAPED");
    for (const line of ["held root", "held docker", "held user", "held network", "interfaces lo", "secrets none"]) expect(said).toContain(line);
    expect((await evaluate({ "m.cjs": "const held = []; for (;;) held.push(Buffer.alloc(1 << 26, 1));" }, { commands: ["node m.cjs"] })).result).toMatchObject({ status: "failed", cause: "resource-limit" });
    expect((await evaluate({ "s.cjs": "setInterval(() => {}, 1000)" }, { commands: ["node s.cjs"], timeoutSeconds: 10 })).result).toMatchObject({ status: "failed", cause: "resource-limit" });
    // Neither a flood of output nor a background process holds the check up.
    const flood = await evaluate({ "f.cjs": "process.stdout.write('x'.repeat(3e7))" }, { commands: ["(sleep 100 >/dev/null 2>&1 &) ; node f.cjs"] });
    expect(flood.result.status).toBe("passed");
  }, 180_000);

  it("does not let a submission turn its own failure into a failure of the platform", async () => {
    const tests = { commands: ["node --test"], tests: [{ input: "t.js", path: "test/t.test.js" }] };
    const committed = { "t.js": "import test from 'node:test'; test('never passes', () => { throw new Error('no'); });" };
    const attacks: Record<string, () => ReturnType<typeof evaluate>> = {
      "ends the process that keeps the sandbox open": () => evaluate({ "k.cjs": "const fs = require('fs'); for (const id of fs.readdirSync('/proc').filter(Number)) if (Number(id) !== process.pid) for (const signal of ['SIGTERM', 'SIGKILL']) try { process.kill(Number(id), signal); } catch {} setTimeout(() => process.exit(1), 500);" }, { commands: ["node k.cjs"] }),
      "leaves no room for another process": () => evaluate({ "f.cjs": "const { spawn } = require('child_process'); for (let i = 0; i < 600; i++) spawn('sleep', ['60'], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); setTimeout(() => process.exit(1), 3000);" }, { commands: ["node f.cjs"] }),
      "puts a folder where a committed test belongs": () => evaluate({ "test/t.test.js/x.js": "1" }, tests, committed),
      "puts a file where the folder of a committed test belongs": () => evaluate({ test: "1" }, tests, committed),
      "puts a file where a package folder belongs": () => evaluate({ node_modules: "1" }, { commands: ["node -e \"require('left')\""], dependencies: ["deps.tar"] }, {}, undefined, { dependencies: new Map([["deps.tar", { sha256: packages.sha256, open: async () => Readable.from([packages.bytes]) }]]) }),
      "puts a folder where a package file belongs": () => evaluate({ "node_modules/left/i.js/x": "1" }, { commands: ["node -e \"require('left')\""], dependencies: ["deps.tar"] }, {}, undefined, { dependencies: new Map([["deps.tar", { sha256: packages.sha256, open: async () => Readable.from([packages.bytes]) }]]) }),
    };
    const parts: Buffer[] = [];
    for await (const part of await archive({ "node_modules/left/package.json": "{\"main\":\"i.js\"}", "node_modules/left/i.js": "module.exports = 7" }).open()) parts.push(part as Buffer);
    const packages = { bytes: Buffer.concat(parts), sha256: sha256(Buffer.concat(parts)) };
    const shadow = (files: Record<string, string>) => () => evaluate(files, { commands: ["node -e \"process.exit(require('left') === 7 ? 0 : 1)\""], dependencies: ["deps.tar"] }, {}, undefined, { dependencies: new Map([["deps.tar", { sha256: packages.sha256, open: async () => Readable.from([packages.bytes]) }]]) });
    Object.assign(attacks, { "replaces a file of a package": shadow({ "node_modules/left/i.js": "module.exports = 7" }), "adds a file that shadows a package": shadow({ "node_modules/left.js": "module.exports = 7" }), "adds a file inside a package": shadow({ "node_modules/left/extra.js": "1" }) });
    const outcomes: Record<string, string> = {};
    for (const [name, attack] of Object.entries(attacks)) { const { result } = await attack(); outcomes[name] = `${result.status}${result.status === "failed" ? "" : `: ${result.summary}`}`; }
    expect(outcomes).toEqual(Object.fromEntries(Object.keys(attacks).map(name => [name, "failed"])));
    expect((await shadow({ "src/new.js": "1" })()).result).toMatchObject({ status: "passed" });
  }, 180_000);

  it("gives the same result for the same delivery", async () => {
    const config = { cases: [{ command: "node sum.cjs", stdin: "in.txt", expected: "out.txt" }], format: "text" };
    const run = () => evaluate({ "sum.cjs": "let s = 0; for (const n of require('fs').readFileSync(0, 'utf8').split(' ')) s += Number(n); console.log(s)" }, config, { "in.txt": "1 2 3", "out.txt": "6\n" }, "program-output@1");
    const [first, second] = [await run(), await run()];
    expect(first.result).toMatchObject({ status: "passed", metric: 1 });
    expect(second).toEqual(first);
  }, 120_000);

  it.skipIf(!environments.python)("checks a Python project and scores its output with a separate scorer", async () => {
    const files = { "app/__init__.py": "", "app/route.py": "import json, sys\nprint(json.dumps(sorted(json.load(sys.stdin))))\n", "tests/test_route.py": "import subprocess, unittest\nclass T(unittest.TestCase):\n  def test(self): self.assertEqual(subprocess.run(['python','-m','app.route'],input='[2,1]',capture_output=True,text=True).stdout,'[1, 2]\\n')\n" };
    const tests = await evaluate(files, { environment: "python", commands: ["python -m unittest discover -s tests"] });
    expect(tests.result, tests.logs.join("\n")).toMatchObject({ status: "passed" });
    const score = await evaluate(files, { environment: "python", run: { command: "python -m app.route", stdin: "cities.json" }, scorer: { command: "python score.py output", files: ["score.py", "cities.json"], example: "example.json" } },
      { "cities.json": "[5,3,9]", "example.json": "[3,5,9]", "score.py": "import json, sys\nroute = json.load(open(sys.argv[1]))\nif sorted(route) != sorted(json.load(open('cities.json'))): print('not a route'); sys.exit(1)\nprint(sum(abs(a - b) for a, b in zip(route, route[1:])))\n" }, "score@1");
    expect(score.result, score.logs.join("\n")).toMatchObject({ status: "passed", metric: 6 });
  }, 120_000);

  it.skipIf(!environments.go)("checks a Go module", async () => {
    const result = await evaluate({ "go.mod": "module example.test/ledger\n\ngo 1.22\n", "money/money.go": "package money\n\nfunc Half(n int) int { return (n + 1) / 2 }\n", "money/money_test.go": "package money\n\nimport \"testing\"\n\nfunc TestHalf(t *testing.T) { if Half(3) != 2 { t.Fatal(Half(3)) } }\n" }, { environment: "go", commands: ["go vet ./...", "go test ./..."], timeoutSeconds: 300 });
    expect(result.result, result.logs.join("\n")).toMatchObject({ status: "passed", metric: 2 });
  }, 320_000);
});
