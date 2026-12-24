/**
 * A container per sandbox: for hosts without KVM, and for running checks on one's own machine. It has no network, no capabilities, a
 * read-only root and hard limits, but it shares this host's kernel, so a flaw in the kernel could let submitted code out of it.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { aborted, DEFAULT_OUTPUT, SandboxError, type ExecResult, type OpenSandbox, type SandboxLimits } from "./protocol.ts";

/** Submitted code runs as SUBMISSION. The process that keeps the sandbox open has another user, so submitted code cannot end it. */
const [TRUSTED, SUBMISSION] = ["65533:65533", "65534:65534"];
const LABEL = "vector.sandbox=1";

export const containerFlags = (limits: SandboxLimits) => ["--pull=never", "--network=none", "--cap-drop=ALL", "--security-opt=no-new-privileges", `--pids-limit=${limits.pids}`,
  `--memory=${limits.memoryMiB}m`, `--memory-swap=${limits.memoryMiB}m`, `--cpus=${limits.cpus}`, "--read-only", `--user=${TRUSTED}`, "--init", "--log-driver=none",
  `--ulimit=nofile=${limits.openFiles}:${limits.openFiles}`, "--ulimit=core=0:0",
  `--tmpfs=/work:rw,${limits.execute ? "exec" : "noexec"},nosuid,nodev,size=${limits.workMiB}m,mode=1777`, `--tmpfs=/tmp:rw,${limits.execute ? "exec" : "noexec"},nosuid,nodev,size=${limits.tmpMiB}m,mode=1777`,
  "--tmpfs=/vector:rw,noexec,nosuid,nodev,size=4m,mode=755,uid=65533,gid=65533"];

const dockerEnv = () => ({ NODE_ENV: "production", ...Object.fromEntries(["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "XDG_RUNTIME_DIR"]
  .filter(key => process.env[key]).map(key => [key, process.env[key]!])) }) as NodeJS.ProcessEnv;

type Output = Omit<ExecResult, "code" | "outOfMemory"> & { code: number | null };
function docker(args: string[], { input, signal, limit = DEFAULT_OUTPUT }: { input?: Readable; signal?: AbortSignal; limit?: number } = {}) {
  return new Promise<Output>((done, fail) => {
    const child = spawn("docker", args, { env: dockerEnv(), stdio: ["pipe", "pipe", "pipe"] });
    const collected = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    let truncated = false;
    let failure: Error | null = null;
    for (const name of ["stdout", "stderr"] as const) {
      let size = 0;
      child[name].on("data", (chunk: Buffer) => {
        if (size + chunk.length > limit) truncated = true;
        if (size < limit) collected[name].push(chunk.subarray(0, limit - size));
        size += chunk.length;
      });
    }
    const stop = () => child.kill("SIGKILL");
    if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
    child.on("error", error => { failure = error; });
    child.on("close", code => {
      signal?.removeEventListener("abort", stop);
      if (failure) fail(failure);
      else done({ code, stdout: Buffer.concat(collected.stdout), stderr: Buffer.concat(collected.stderr), truncated });
    });
    if (input) pipeline(input, child.stdin).catch((error: NodeJS.ErrnoException) => {
      // The command may stop reading early; its exit code says whether that was a problem.
      if (!["EPIPE", "ERR_STREAM_PREMATURE_CLOSE", "ECONNRESET"].includes(error.code ?? "")) { failure ??= error; stop(); }
    });
    else { child.stdin.on("error", () => undefined); child.stdin.end(); }
  });
}
const told = (output: Output) => output.stderr.toString("utf8").replace(/[^\x20-\x7e]+/g, " ").trim().slice(0, 300) || "no diagnostic output";

/** Whether the daemon answers. */
export async function dockerProblem(): Promise<string | null> {
  try {
    const version = await docker(["version", "--format", "{{.Server.Version}}"], { signal: AbortSignal.timeout(15_000) });
    return version.code === 0 ? null : `The Docker daemon does not answer: ${told(version)}`;
  } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? "The Docker client is not installed." : (error as Error).message; }
}

export const dockerSandbox: OpenSandbox = async ({ image, limits, seconds }, signal) => {
  const name = `vector-sandbox-${randomUUID()}`;
  const remove = () => docker(["rm", "-f", name], { signal: AbortSignal.timeout(30_000) }).then(() => undefined, () => undefined);
  const within = (ms: number) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
  let known: Output;
  try { known = await docker(["image", "inspect", "--format", "{{.Id}}", image], { signal: within(15_000) }); }
  catch (error) {
    throw (error as NodeJS.ErrnoException).code === "ENOENT" ? new SandboxError("sandbox-unavailable", "The Docker client is not installed for the verifier.") : new SandboxError("sandbox-failed", `The sandbox failed: ${(error as Error).message.slice(0, 300)}`);
  }
  if (known.code !== 0) throw new SandboxError("sandbox-unavailable", `The pinned image ${image} is not available to the verifier. An operator must pull it, then retry verification.`);
  // Ended containers are kept until they are read, so those of a process that disappeared are removed here.
  await docker(["container", "prune", "--force", `--filter=label=${LABEL}`, "--filter=until=2h"], { signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
  // The container outlives every command, and ends by itself if this process disappears.
  const up = await docker(["run", "-d", `--name=${name}`, `--label=${LABEL}`, ...containerFlags(limits), "--workdir=/work", "--entrypoint=sleep", image, String(Math.ceil(seconds))], { signal: within(60_000) })
    .catch(async (error: Error) => { await remove(); throw new SandboxError("sandbox-failed", error.message.slice(0, 300)); });
  if (up.code !== 0) { await remove(); throw signal?.aborted ? aborted() : new SandboxError("sandbox-failed", `The sandbox did not start: ${told(up)}`); }

  /** Read by the daemon or as another user, so a submission that filled its own limits cannot prevent it. */
  const state = async () => {
    const shown = await docker(["inspect", "--format", "{{.State.Running}} {{.State.OOMKilled}}", name], { signal: AbortSignal.timeout(15_000) });
    const [running, killed] = shown.stdout.toString().trim().split(" ");
    const events = await docker(["exec", name, "cat", "/sys/fs/cgroup/memory.events"], { signal: AbortSignal.timeout(15_000) }).catch(() => null);
    return { running: shown.code === 0 && running === "true", outOfMemory: killed === "true" || Number(/^oom_kill (\d+)$/m.exec(events?.stdout.toString() ?? "")?.[1] ?? 0) > 0 };
  };
  return {
    async exec(args, { input, signal, limit, cwd = "/work", trusted = false } = {}) {
      const output = await docker(["exec", `--user=${trusted ? TRUSTED : SUBMISSION}`, ...(input ? ["-i"] : []), "-w", cwd, name, ...args], { input, signal, limit });
      if (signal?.aborted) throw aborted();
      if (output.code === 0) return { ...output, code: 0, outOfMemory: false };
      const { running, outOfMemory } = await state();
      // Submitted code has no way to stop the container, so if it is gone and memory was not the reason, the host stopped it.
      if (!running && !outOfMemory) throw new SandboxError("sandbox-failed", "The sandbox stopped before the command finished.");
      return { ...output, code: output.code ?? 137, outOfMemory };
    },
    close: remove,
  };
};
