/**
 * Worker-side runner for adapters that execute submitted code. Only the verifier worker imports this module;
 * the web process never executes submissions.
 *
 * Isolation: a container started from an image pinned by digest, with --pull=never, no network, all Linux
 * capabilities dropped, no-new-privileges, an unprivileged user, a read-only root filesystem, small tmpfs
 * mounts, memory/CPU/PID/file-descriptor limits and a hard wall-clock limit enforced from outside. Inside,
 * the harness runs tests under the Node permission model. A failure of this machinery is reported as an
 * infrastructure error, never as a failed criterion.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { AdapterResult, NodeTestConfig } from "./adapters.ts";
import { SANDBOX_LIMITS, type SandboxProfile } from "./profile.ts";

export type SandboxOutcome =
  | { kind: "result"; result: AdapterResult; logs: string[] }
  | { kind: "infrastructure"; code: "sandbox-unavailable" | "sandbox-failed" | "sandbox-timeout" | "invalid-sandbox-output"; message: string };

export const ISOLATION_FLAGS = ["--pull=never", "--network=none", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=64",
  "--memory=384m", "--memory-swap=384m", "--cpus=1", "--read-only", "--user=65534:65534", "--ulimit=nofile=128:128",
  "--tmpfs=/work:rw,nosuid,nodev,size=32m,mode=1777", "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=8m"] as const;

const harness = fileURLToPath(new URL("./sandbox-harness.mjs", import.meta.url));
const runner = fileURLToPath(new URL("./sandbox-runner.mjs", import.meta.url));
const reporter = fileURLToPath(new URL("./sandbox-reporter.mjs", import.meta.url));
const dockerEnv = () => ({ NODE_ENV: "production", ...Object.fromEntries(["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "XDG_RUNTIME_DIR"]
  .filter(key => process.env[key]).map(key => [key, process.env[key]!])) }) as NodeJS.ProcessEnv;

function docker(args: string[], input: string | null, timeoutMs: number) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>(resolve => {
    const child = spawn("docker", args, { env: dockerEnv(), stdio: ["pipe", "pipe", "pipe"] }) as unknown as ChildProcessWithoutNullStreams;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (chunk: Buffer) => { if (stdout.length < 256 * 1024) stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { if (stderr.length < 16 * 1024) stderr += chunk.toString("utf8"); });
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    child.on("error", (error: Error) => { clearTimeout(timer); resolve({ code: null, stdout, stderr: String(error.message), timedOut }); });
    child.on("close", (code: number | null) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? undefined);
  });
}

/** Confirms that the pinned image exists locally and the daemon answers. */
export async function sandboxPreflight(profile: SandboxProfile) {
  const result = await docker(["image", "inspect", "--format", "{{.Id}}", profile.image], null, 10_000);
  return result.code === 0 ? null : "The pinned sandbox image is not available to the verifier worker.";
}

const clean = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ");

/** Host paths of the trusted entry files mounted into the container: from the measured evaluator snapshot when given. */
export type SandboxEntry = { harness: string; runner: string; reporter: string };

export async function runNodeTests(profile: SandboxProfile | null, files: Map<string, string>, config: NodeTestConfig, hidden?: Map<string, string>,
  entry: SandboxEntry = { harness, runner, reporter }): Promise<SandboxOutcome> {
  if (!profile) return { kind: "infrastructure", code: "sandbox-unavailable", message: "This deployment has no execution sandbox configured. An operator must configure VECTOR_VERIFICATION_SANDBOX and VECTOR_SANDBOX_IMAGE, then retry verification." };
  const preflight = await sandboxPreflight(profile);
  if (preflight) return { kind: "infrastructure", code: "sandbox-unavailable", message: `${preflight} An operator must load ${profile.image.split("@")[0]} at the pinned digest, then retry verification.` };
  const name = `vector-verify-${randomUUID()}`;
  const payload = JSON.stringify({ files: Object.fromEntries(files), tests: config.tests, timeoutMs: config.timeoutSeconds * 1000, ...(config.loopback ? { loopback: true } : {}),
    ...(hidden?.size ? { hidden: Object.fromEntries(hidden) } : {}) });
  const args = ["run", "--rm", "-i", `--name=${name}`, ...ISOLATION_FLAGS, "--env=TZ=UTC", "--workdir=/work", "--entrypoint=node",
    `--mount=type=bind,source=${entry.harness},target=/vector/harness.mjs,readonly`, `--mount=type=bind,source=${entry.runner},target=/vector/runner.mjs,readonly`,
    `--mount=type=bind,source=${entry.reporter},target=/vector/reporter.mjs,readonly`,
    profile.image, "/vector/harness.mjs"];
  const run = await docker(args, payload, config.timeoutSeconds * 1000 + 30_000);
  if (run.timedOut) {
    await docker(["rm", "-f", name], null, 15_000);
    return { kind: "infrastructure", code: "sandbox-timeout", message: "The sandbox did not return within its outer time limit. The container was removed. Retry verification; if it repeats, check worker host load." };
  }
  let report: { outcome: string; code: number | null; signal: string | null; tests: number | null; pass: number | null; fail: number | null;
    cancelled: number | null; skipped: number | null; failures: string[]; tail: string; truncated: boolean; message?: string;
    loaded?: boolean; missing?: string[]; foreign?: number | null };
  try { report = JSON.parse(run.stdout.trim().split("\n").at(-1) ?? ""); }
  catch {
    return { kind: "infrastructure", code: run.code === 125 || run.code === null ? "sandbox-failed" : "invalid-sandbox-output",
      message: `The sandbox exited with code ${run.code} without a harness report: ${clean(run.stderr).slice(0, 300) || "no diagnostic output"}` };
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
