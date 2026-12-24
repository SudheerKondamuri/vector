/**
 * Worker-side runner for adapters that execute submitted code. Only the verifier worker imports this module;
 * the web process never executes submissions.
 *
 * Isolation: a sandbox (lib/sandbox) started from an image pinned by digest, without a network, with a read-only image, two small
 * memory-backed directories, an unprivileged user, hard limits and a wall-clock limit enforced from outside. Inside,
 * the tests run under the Node permission model. This process holds the key of the result line, so no process inside the
 * sandbox decides about a result, and stopping one is the submission's own failure. A failure of this machinery is reported as an
 * infrastructure error, never as a failed criterion.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { dockerSandbox } from "../sandbox/docker.ts";
import { SandboxError, type ExecResult, type OpenSandbox, type Sandbox } from "../sandbox/protocol.ts";
import type { AdapterResult, NodeTestConfig } from "./adapters.ts";
import { SANDBOX_LIMITS, type SandboxProfile } from "./profile.ts";

export type SandboxOutcome =
  | { kind: "result"; result: AdapterResult; logs: string[] }
  | { kind: "infrastructure"; code: "sandbox-unavailable" | "sandbox-failed" | "sandbox-timeout" | "invalid-sandbox-output"; message: string };

const LIMITS = { memoryMiB: SANDBOX_LIMITS.memoryMiB, cpus: 1, pids: SANDBOX_LIMITS.pids, openFiles: 128, workMiB: 32, tmpMiB: 8, execute: false };

/** Starting the runner is not the submission's time. */
const START_MS = 1000;

const harness = fileURLToPath(new URL("./sandbox-harness.mjs", import.meta.url));
const runner = fileURLToPath(new URL("./sandbox-runner.mjs", import.meta.url));
const reporter = fileURLToPath(new URL("./sandbox-reporter.mjs", import.meta.url));

const clean = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ");

/** The trusted entry files placed in the sandbox: from the measured evaluator snapshot when given. */
export type SandboxEntry = { harness: string; runner: string; reporter: string };

export async function runNodeTests(profile: SandboxProfile | null, files: Map<string, string>, config: NodeTestConfig, hidden?: Map<string, string>,
  entry: SandboxEntry = { harness, runner, reporter }, open: OpenSandbox = dockerSandbox): Promise<SandboxOutcome> {
  if (!profile) return { kind: "infrastructure", code: "sandbox-unavailable", message: "This deployment has no execution sandbox configured. An operator must configure VECTOR_VERIFICATION_SANDBOX and VECTOR_SANDBOX_IMAGE, then retry verification." };
  const names = Object.keys(Object.fromEntries(hidden ?? []));
  if (names.some(name => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.mjs$/.test(name) || files.has(name))) return { kind: "infrastructure", code: "invalid-sandbox-output", message: "A hidden test has a name that cannot be used." };
  const key = randomBytes(32).toString("hex");
  let run: ExecResult;
  let sandbox: Sandbox | undefined;
  try {
    const box = sandbox = await open({ image: profile.image, limits: LIMITS, seconds: config.timeoutSeconds + 180 });
    const prepare = async (args: string[], input: Buffer) => {
      const done = await box.exec(args, { trusted: true, input: Readable.from([input]), signal: AbortSignal.timeout(30_000) });
      if (done.code !== 0) throw new SandboxError("sandbox-failed", `The sandbox could not be prepared: ${clean(done.stderr.toString("utf8")).trim().slice(-300)}`);
    };
    for (const [name, path] of [["harness", entry.harness], ["runner", entry.runner], ["reporter", entry.reporter]]) await prepare(["sh", "-c", `cat > /vector/${name}.mjs`], await readFile(path));
    await prepare(["node", "/vector/harness.mjs"], Buffer.from(JSON.stringify(Object.fromEntries(files))));
    // Hidden committed tests are never written to the sandbox's disk: they go to the runner's memory on its standard input.
    // A committed `loopback` grants socket permission; the sandbox itself still has no network.
    run = await box.exec(["env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin", "TZ=UTC", "LANG=C", "NODE_ENV=test", "node", `--max-old-space-size=${SANDBOX_LIMITS.heapMiB}`,
      "--permission", "--allow-fs-read=/work/src/*", "--allow-fs-read=/vector/runner.mjs", "--allow-fs-read=/vector/reporter.mjs", ...(config.loopback ? ["--allow-net"] : []),
      "--test-reporter=/vector/reporter.mjs", "/vector/runner.mjs"],
    { cwd: "/work/src", input: Readable.from([Buffer.from(JSON.stringify({ key, hidden: Object.fromEntries(hidden ?? []), tests: config.tests }))]),
      timeoutMs: config.timeoutSeconds * 1000 + START_MS, limit: SANDBOX_LIMITS.outputKiB * 1024, last: true });
  } catch (error) {
    const code = error instanceof SandboxError ? error.code : "sandbox-failed";
    return { kind: "infrastructure", code, message: code === "sandbox-timeout" ? "The sandbox did not return within its outer time limit, and was removed. Retry verification; if it repeats, check worker host load." : (error as Error).message.slice(0, 400) };
  } finally { await sandbox?.close(); }

  // Only lines signed with this run's key count. Anything the submission prints, a copied result line included, is text.
  const output = run.stdout.toString("utf8");
  const signed = (body: string, tag: string) => timingSafeEqual(createHmac("sha256", key).update(body).digest(), Buffer.from(tag, "hex"));
  if (!run.timedOut && [...output.matchAll(/^VECTOR-SETUP-FAILED ([0-9a-f]{64})$/gm)].some(([, tag]) => signed("setup-failed", tag))) {
    return { kind: "infrastructure", code: "invalid-sandbox-output", message: "The test runner could not start its trusted reporter." };
  }
  const result = [...output.matchAll(/^VECTOR-RESULT (\{.*\}) ([0-9a-f]{64})$/gm)].filter(([, body, tag]) => signed(body, tag)).map(([, body]) => JSON.parse(body) as Record<string, unknown>).at(-1);
  const count = (name: string) => Number.isSafeInteger(result?.[name]) ? result![name] as number : null;
  const list = (name: string) => Array.isArray(result?.[name]) ? (result![name] as unknown[]).slice(0, 20).map(String) : [];
  const report = { tests: count("tests"), pass: count("pass"), fail: count("fail"), cancelled: count("cancelled"), skipped: count("skipped"), failures: list("failures"),
    loaded: result?.loaded === true, missing: list("missing").map(name => name.replace(/^\/work\/src\//, "")) };
  const printed = clean(`${output}${run.stderr.length ? `\n${run.stderr.toString("utf8")}` : ""}`).slice(-4000).split("\n");
  const logs = [`sandbox: ${profile.image}`, `${run.timedOut ? "stopped at the time limit" : `exit: ${run.code}`}${run.truncated ? " (only the end of the output is kept)" : ""}`, ...printed.slice(-40)];
  const details = { tests: report.tests, passed: report.pass, failed: report.fail, cancelled: report.cancelled, skipped: report.skipped, failures: report.failures };
  if (run.timedOut) {
    return { kind: "result", logs, result: { status: "failed", cause: "resource-limit", summary: `The committed tests did not finish within the committed ${config.timeoutSeconds} s limit.`, metric: report.pass ?? 0, details } };
  }
  // The memory limit: a V8 heap abort, or the process killed by the kernel.
  if (run.outOfMemory || run.code === 134 || run.code === 137) {
    return { kind: "result", logs, result: { status: "failed", cause: "resource-limit", summary: `The test process was stopped by a sandbox resource limit (exit ${run.code}): memory ${SANDBOX_LIMITS.memoryMiB} MiB, heap ${SANDBOX_LIMITS.heapMiB} MiB.`, metric: report.pass ?? 0, details } };
  }
  // Every committed test file must have loaded and produced a result; tests declared elsewhere never count.
  const complete = report.loaded === true && (report.missing ?? []).length === 0;
  const passed = complete && run.code === 0 && report.fail === 0 && (report.cancelled ?? 0) === 0 && (report.pass ?? 0) > 0;
  if (passed) return { kind: "result", logs, result: { status: "passed", summary: `All ${report.pass} committed test(s) passed in the isolated sandbox.`, metric: report.pass!, details } };
  const why = report.tests === null ? `the test process ended (exit ${run.code}) before reporting results`
    : !report.loaded ? "the committed test files did not finish loading"
    : (report.missing ?? []).length ? `no results from committed test file(s) ${report.missing!.join(", ")}`
    : `${report.fail ?? 0} of ${report.tests} committed test(s) failed${report.cancelled ? `, ${report.cancelled} cancelled` : ""}`;
  return { kind: "result", logs, result: { status: "failed", summary: `The committed tests did not pass: ${why}.`, metric: report.pass ?? 0, details } };
}
