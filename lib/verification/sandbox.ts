/**
 * Worker-side runner for adapters that execute submitted code. Only the verifier worker imports this module;
 * the web process never executes submissions.
 *
 * Isolation: a sandbox (lib/sandbox) started from an image pinned by digest, without a network, with a read-only image, two small
 * memory-backed directories, an unprivileged user, hard limits and a wall-clock limit enforced from outside. Inside,
 * the harness runs tests under the Node permission model. A failure of this machinery is reported as an
 * infrastructure error, never as a failed criterion.
 */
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

const harness = fileURLToPath(new URL("./sandbox-harness.mjs", import.meta.url));
const runner = fileURLToPath(new URL("./sandbox-runner.mjs", import.meta.url));
const reporter = fileURLToPath(new URL("./sandbox-reporter.mjs", import.meta.url));

const clean = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ");

/** The trusted entry files placed in the sandbox: from the measured evaluator snapshot when given. */
export type SandboxEntry = { harness: string; runner: string; reporter: string };

export async function runNodeTests(profile: SandboxProfile | null, files: Map<string, string>, config: NodeTestConfig, hidden?: Map<string, string>,
  entry: SandboxEntry = { harness, runner, reporter }, open: OpenSandbox = dockerSandbox): Promise<SandboxOutcome> {
  if (!profile) return { kind: "infrastructure", code: "sandbox-unavailable", message: "This deployment has no execution sandbox configured. An operator must configure VECTOR_VERIFICATION_SANDBOX and VECTOR_SANDBOX_IMAGE, then retry verification." };
  const payload = JSON.stringify({ files: Object.fromEntries(files), tests: config.tests, timeoutMs: config.timeoutSeconds * 1000, ...(config.loopback ? { loopback: true } : {}),
    ...(hidden?.size ? { hidden: Object.fromEntries(hidden) } : {}) });
  let run: ExecResult;
  let sandbox: Sandbox | undefined;
  try {
    sandbox = await open({ image: profile.image, limits: LIMITS, seconds: config.timeoutSeconds + 120 });
    for (const [name, path] of [["harness", entry.harness], ["runner", entry.runner], ["reporter", entry.reporter]]) {
      const placed = await sandbox.exec(["sh", "-c", `cat > /vector/${name}.mjs`], { trusted: true, input: Readable.from([await readFile(path)]), signal: AbortSignal.timeout(30_000) });
      if (placed.code !== 0) return { kind: "infrastructure", code: "sandbox-failed", message: `The sandbox could not be prepared: ${clean(placed.stderr.toString("utf8")).slice(0, 300)}` };
    }
    run = await sandbox.exec(["env", "TZ=UTC", "node", "/vector/harness.mjs"], { input: Readable.from([Buffer.from(payload)]), signal: AbortSignal.timeout(config.timeoutSeconds * 1000 + 30_000), limit: 256 * 1024 });
  } catch (error) {
    const code = error instanceof SandboxError ? error.code : "sandbox-failed";
    return { kind: "infrastructure", code, message: code === "sandbox-timeout" ? "The sandbox did not return within its outer time limit, and was removed. Retry verification; if it repeats, check worker host load." : (error as Error).message.slice(0, 400) };
  } finally { await sandbox?.close(); }
  let report: { outcome: string; code: number | null; signal: string | null; tests: number | null; pass: number | null; fail: number | null;
    cancelled: number | null; skipped: number | null; failures: string[]; tail: string; truncated: boolean; message?: string;
    loaded?: boolean; missing?: string[]; foreign?: number | null };
  try { report = JSON.parse(run.stdout.toString("utf8").trim().split("\n").at(-1) ?? ""); }
  catch {
    return { kind: "infrastructure", code: "invalid-sandbox-output",
      message: `The sandbox exited with code ${run.code} without a harness report: ${clean(run.stderr.toString("utf8")).slice(0, 300) || "no diagnostic output"}` };
  }
  if (report.outcome === "harness-error") return { kind: "infrastructure", code: "invalid-sandbox-output", message: `The sandbox harness rejected its input: ${report.message}` };
  const logs = [`sandbox: ${profile.image}`, `exit: ${report.code ?? "none"}${report.signal ? ` signal ${report.signal}` : ""}${report.truncated ? " (output truncated)" : ""}`,
    ...clean(report.tail).split("\n").slice(-40)];
  const details = { tests: report.tests, passed: report.pass, failed: report.fail, cancelled: report.cancelled, skipped: report.skipped, failures: report.failures };
  if (report.outcome === "time-limit") {
    return { kind: "result", logs, result: { status: "failed", cause: "resource-limit", summary: `The committed tests did not finish within the committed ${config.timeoutSeconds} s limit.`, metric: report.pass ?? 0, details } };
  }
  // Killed by the memory limit (V8 heap abort or the container's OOM kill): the submission exceeded a sandbox limit.
  if (report.signal === "SIGKILL" || report.signal === "SIGABRT" || report.code === 134 || report.code === 137) {
    return { kind: "result", logs, result: { status: "failed", cause: "resource-limit", summary: `The test process was stopped by a sandbox resource limit (${report.signal ?? `exit ${report.code}`}): memory ${SANDBOX_LIMITS.memoryMiB} MiB, heap ${SANDBOX_LIMITS.heapMiB} MiB, ${SANDBOX_LIMITS.pids} processes.`, metric: report.pass ?? 0, details } };
  }
  // Every committed test file must have loaded and produced a result; tests declared elsewhere never count.
  const complete = report.loaded === true && (report.missing ?? []).length === 0;
  const passed = complete && report.code === 0 && report.fail === 0 && (report.cancelled ?? 0) === 0 && (report.pass ?? 0) > 0;
  if (passed) return { kind: "result", logs, result: { status: "passed", summary: `All ${report.pass} committed test(s) passed in the isolated sandbox.`, metric: report.pass!, details } };
  const why = report.tests === null ? `the test process ended (exit ${report.code ?? report.signal}) before reporting results`
    : !report.loaded ? "the committed test files did not finish loading"
    : (report.missing ?? []).length ? `no results from committed test file(s) ${report.missing!.join(", ")}`
    : `${report.fail ?? 0} of ${report.tests} committed test(s) failed${report.cancelled ? `, ${report.cancelled} cancelled` : ""}`;
  return { kind: "result", logs, result: { status: "failed", summary: `The committed tests did not pass: ${why}.`, metric: report.pass ?? 0, details } };
}
