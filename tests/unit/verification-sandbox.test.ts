/**
 * Exercises the real container sandbox. Runs only when VECTOR_SANDBOX_TEST_IMAGE names a locally available
 * Node 25+ image pinned by digest (for example node@sha256:... from `docker image inspect node:25-bookworm-slim`).
 */
import { describe, expect, it } from "vitest";
import { runNodeTests } from "../../lib/verification/sandbox";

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

  it("treats exceeding the committed time limit as the submission's failure", async () => {
    const started = Date.now();
    const outcome = await runNodeTests(profile, tree("export const add = () => { for (;;); };\n"), config({ timeoutSeconds: 5 }));
    expect(outcome).toMatchObject({ kind: "result", result: { status: "failed", summary: expect.stringContaining("5 s limit") } });
    expect(Date.now() - started).toBeLessThan(30_000);
  }, 60_000);

  it("fails a submission that exits the runner before reporting", async () => {
    const outcome = await runNodeTests(profile, tree("process.exit(0);\nexport const add = (a, b) => a + b;\n"), config());
    expect(outcome).toMatchObject({ kind: "result", result: { status: "failed" } });
  }, 60_000);
});
