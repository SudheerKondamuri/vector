/**
 * Runs committed commands on a file tree inside an isolated sandbox. Used only by the verifier worker, the sandbox service
 * and replay; the web process never executes submissions.
 *
 * A plan is complete in itself: a pinned image, the files, and the commands. The launcher decides nothing about pass or fail.
 * It reports what happened, and separates the submission's own behaviour (exit codes, committed limits) from its own failures.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CHECK_LIMITS } from "./profile.ts";

export interface PlanStep { command: string; stdin?: Buffer }
export interface RunPlan {
  /** Pinned by digest. */
  image: string;
  timeoutMs: number;
  /**
   * Tar archives unpacked in order into the working directory, so a later one replaces files of an earlier one. A stream that
   * ends with an error fails the run before any command starts.
   */
  archives: { open: () => Promise<Readable>; packed?: boolean;
    /** Whatever stands where one of these paths belongs, such as a folder in place of a file, is removed first. */
    replaces?: string[];
    /** The run ends here if an earlier archive brought one of these paths. */
    refuses?: string[] }[];
  steps: PlanStep[];
  /** Stop after the first command that does not exit with 0. */
  stopOnFailure: boolean;
}
export interface StepReport { exit: number; stdout: Buffer; stderr: Buffer; truncated: boolean }
export type RunReport =
  | { kind: "ran"; ended: "completed" | "time-limit" | "memory-limit"; steps: StepReport[] }
  /** The files do not fit. `archive` is the position of the one that did not. */
  | { kind: "no-space"; archive: number }
  /** An earlier archive brought this path, and a later one refuses it. */
  | { kind: "refused"; path: string }
  | { kind: "infrastructure"; code: "sandbox-unavailable" | "sandbox-failed" | "sandbox-timeout" | "input-integrity"; message: string };
export type Launcher = (plan: RunPlan) => Promise<RunReport>;

export const OUTPUT_BYTES = CHECK_LIMITS.outputKiB * 1024;
export const WORKSPACE = "/work/repository";

/** Submitted code runs as RUN_USER. The process that keeps the sandbox open has another user, so submitted code cannot end it. */
const [KEEP_USER, RUN_USER] = ["65533:65533", "65534:65534"];
/** Reads paths, and removes a folder standing at one or anything but a folder standing above one. */
const CLEAR = `while IFS= read -r p; do p="./$p"; if [ -d "$p" ] && [ ! -L "$p" ]; then rm -rf "$p"; fi; d="\${p%/*}"; while [ "$d" != . ]; do if [ -L "$d" ] || { [ -e "$d" ] && [ ! -d "$d" ]; }; then rm -f "$d"; fi; d="\${d%/*}"; done; done`;

/** Reads paths and prints the first one that exists. It reads to the end, so its input is never cut off. */
const FIND = `found=; while IFS= read -r p; do if [ -z "$found" ] && { [ -e "./$p" ] || [ -L "./$p" ]; }; then found="$p"; fi; done; printf %s "$found"`;

/** The boundary of every check. Commands may write and execute only in two memory-backed directories. */
export const CHECK_FLAGS = ["--pull=never", "--network=none", "--cap-drop=ALL", "--security-opt=no-new-privileges", `--pids-limit=${CHECK_LIMITS.pids}`,
  `--memory=${CHECK_LIMITS.memoryMiB}m`, `--memory-swap=${CHECK_LIMITS.memoryMiB}m`, `--cpus=${CHECK_LIMITS.cpus}`, "--read-only", `--user=${KEEP_USER}`, "--init", "--log-driver=none",
  `--ulimit=nofile=${CHECK_LIMITS.openFiles}:${CHECK_LIMITS.openFiles}`, "--ulimit=core=0:0",
  `--tmpfs=/work:rw,exec,nosuid,nodev,size=${CHECK_LIMITS.workMiB}m,mode=1777`, `--tmpfs=/tmp:rw,exec,nosuid,nodev,size=${CHECK_LIMITS.tmpMiB}m,mode=1777`] as const;
const CHECK_ENV = ["HOME=/tmp/home", "TMPDIR=/tmp", "TZ=UTC", "LANG=C.UTF-8", "CI=true", "GOTOOLCHAIN=local", "PYTHONDONTWRITEBYTECODE=1"];

const dockerEnv = () => ({ NODE_ENV: "production", ...Object.fromEntries(["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "XDG_RUNTIME_DIR"]
  .filter(key => process.env[key]).map(key => [key, process.env[key]!])) }) as NodeJS.ProcessEnv;

type Output = { code: number | null; stdout: Buffer; stderr: Buffer; truncated: boolean };
/** Runs the Docker client. Output beyond `limit` is read and dropped, so a flood neither blocks the command nor fills memory. */
function docker(args: string[], { input, signal, limit = 64 * 1024 }: { input?: Readable; signal?: AbortSignal; limit?: number } = {}) {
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

/** Printable text for messages. */
export const readable = (bytes: Buffer) => bytes.toString("utf8").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ");

export const dockerLauncher: Launcher = async plan => {
  const infrastructure = (code: "sandbox-unavailable" | "sandbox-failed" | "sandbox-timeout" | "input-integrity", message: string) => ({ kind: "infrastructure" as const, code, message });
  const name = `vector-check-${randomUUID()}`;
  let started = false;
  const deadline = new AbortController();
  const inside = (args: string[], options: Parameters<typeof docker>[1] = {}, flags: string[] = []) => docker(["exec", `--user=${RUN_USER}`, ...(options.input ? ["-i"] : []), ...flags, name, ...args], options);
  let timer: NodeJS.Timeout | undefined;
  try {
    const image = await docker(["image", "inspect", "--format", "{{.Id}}", plan.image], { signal: AbortSignal.timeout(15_000) });
    if (image.code !== 0) return infrastructure("sandbox-unavailable", `The pinned image ${plan.image} is not available to the verifier. An operator must pull it, then retry verification.`);
    // Ended sandboxes are kept until read, so those of a worker that disappeared are removed here.
    await docker(["container", "prune", "--force", "--filter=label=vector.check=1", "--filter=until=2h"], { signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
    // The container outlives every command and ends by itself if the worker disappears.
    started = true;
    const up = await docker(["run", "-d", `--name=${name}`, "--label=vector.check=1", ...CHECK_FLAGS, ...CHECK_ENV.map(item => `--env=${item}`), "--workdir=/work", "--entrypoint=sleep", plan.image, String(Math.ceil(plan.timeoutMs / 1000) + 300)],
      { signal: AbortSignal.timeout(60_000) });
    if (up.code !== 0) return infrastructure("sandbox-failed", `The sandbox did not start: ${readable(up.stderr).trim().slice(0, 300) || "no diagnostic output"}`);

    const loading = AbortSignal.timeout(180_000);
    const made = await inside(["mkdir", "-p", WORKSPACE, "/tmp/home"], { signal: loading });
    if (made.code !== 0) return infrastructure("sandbox-failed", `The sandbox could not be prepared: ${readable(made.stderr).trim().slice(0, 300)}`);
    for (const [archive, { open, packed, replaces, refuses }] of plan.archives.entries()) {
      let loaded: Output;
      // A compressed archive must be a file for tar to recognise how it was compressed.
      // Packages may come with read-only folders, which must not stop the repository from being unpacked over them.
      const unpack = packed ? `cat > /work/archive && tar -xf /work/archive -C ${WORKSPACE} && rm /work/archive && chmod -R u+rwX ${WORKSPACE}` : `exec tar -xf - -C ${WORKSPACE}`;
      const lines = (paths: string[]) => Readable.from([Buffer.from(`${paths.join("\n")}\n`)]);
      if (refuses?.length && archive) {
        const found = await inside(["sh", "-c", FIND], { input: lines(refuses), signal: loading }, ["-w", WORKSPACE]);
        if (found.code !== 0) return infrastructure("sandbox-failed", `The files could not be compared in the sandbox: ${readable(found.stderr).trim().slice(0, 300)}`);
        if (found.stdout.length) return { kind: "refused", path: readable(found.stdout) };
      }
      if (replaces?.length && archive) {
        const cleared = await inside(["sh", "-c", CLEAR], { input: lines(replaces), signal: loading }, ["-w", WORKSPACE]);
        if (cleared.code !== 0) return infrastructure("sandbox-failed", `The files could not be prepared in the sandbox: ${readable(cleared.stderr).trim().slice(0, 300)}`);
      }
      try { loaded = await inside(["sh", "-c", unpack], { input: await open(), signal: loading }); }
      catch (error) { return infrastructure("input-integrity", `The files for this check could not be read: ${(error as Error).message.slice(0, 300)}`); }
      if (loaded.code !== 0 && !loading.aborted) {
        const space = await inside(["df", "-Pk", "/work"], { signal: AbortSignal.timeout(15_000) });
        // The size of what is left, in KiB: too little for even one more file.
        if (space.code === 0 && Number(space.stdout.toString().trim().split("\n").at(-1)!.split(/\s+/)[3]) < 256) return { kind: "no-space", archive };
      }
      if (loaded.code !== 0) return infrastructure(loading.aborted ? "sandbox-timeout" : "sandbox-failed", `The files could not be unpacked in the sandbox: ${readable(loaded.stderr).trim().slice(0, 300) || `exit ${loaded.code}`}`);
    }

    timer = setTimeout(() => deadline.abort(), plan.timeoutMs);
    const steps: StepReport[] = [];
    for (const { command, stdin } of plan.steps) {
      const run = await inside(["sh", "-c", command], { signal: deadline.signal, limit: OUTPUT_BYTES, ...(stdin ? { input: Readable.from([stdin]) } : {}) }, ["-w", WORKSPACE]);
      if (deadline.signal.aborted) return { kind: "ran", ended: "time-limit", steps };
      if (run.code !== 0) {
        const state = await docker(["inspect", "--format", "{{.State.Running}} {{.State.OOMKilled}}", name], { signal: AbortSignal.timeout(15_000) });
        const [running, killed] = state.stdout.toString().trim().split(" ");
        // The submission may leave the sandbox unable to start this command. That is not a failure of the sandbox.
        const memory = await inside(["cat", "/sys/fs/cgroup/memory.events"], { signal: AbortSignal.timeout(15_000) }).catch(() => null);
        if (killed === "true" || Number(/^oom_kill (\d+)$/m.exec(memory?.stdout.toString() ?? "")?.[1] ?? 0) > 0) return { kind: "ran", ended: "memory-limit", steps };
        // Submitted code has no way to stop the container, so if it is gone the host stopped it.
        if (state.code !== 0 || running !== "true") return infrastructure("sandbox-failed", "The sandbox stopped before the command finished.");
      }
      steps.push({ exit: run.code ?? -1, stdout: run.stdout, stderr: run.stderr, truncated: run.truncated });
      if (run.code !== 0 && plan.stopOnFailure) break;
    }
    return { kind: "ran", ended: "completed", steps };
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    return infrastructure(missing ? "sandbox-unavailable" : "sandbox-failed", missing ? "The Docker client is not installed for the verifier worker." : `The sandbox failed: ${(error as Error).message.slice(0, 300)}`);
  } finally {
    clearTimeout(timer);
    if (started) await docker(["rm", "-f", name], { signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
  }
};
