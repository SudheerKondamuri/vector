/**
 * Runs committed commands on a file tree inside an isolated sandbox. Used only by the verifier worker, the sandbox service
 * and replay; the web process never executes submissions.
 *
 * A plan is complete in itself: a pinned image, the files, and the commands. The launcher decides nothing about pass or fail.
 * It reports what happened, and separates the submission's own behaviour (exit codes, committed limits) from its own failures.
 */
import { Readable } from "node:stream";
import { dockerSandbox } from "../sandbox/docker.ts";
import { SandboxError, type ExecResult, type OpenSandbox, type Sandbox } from "../sandbox/protocol.ts";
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
  | { kind: "ran"; ended: "completed" | "time-limit" | "memory-limit"; steps: StepReport[];
    /** What the command printed that a limit stopped. It is not among the steps. */
    cut?: StepReport }
  /** The files do not fit. `archive` is the position of the one that did not. */
  | { kind: "no-space"; archive: number }
  /** An earlier archive brought this path, and a later one refuses it. */
  | { kind: "refused"; path: string }
  | { kind: "infrastructure"; code: "sandbox-unavailable" | "sandbox-failed" | "sandbox-timeout" | "input-integrity"; message: string };
/** An aborted run removes its sandbox at once and reports an infrastructure failure. */
export type Launcher = (plan: RunPlan, signal?: AbortSignal) => Promise<RunReport>;

export const OUTPUT_BYTES = CHECK_LIMITS.outputKiB * 1024;
export const WORKSPACE = "/work/repository";

/** Reads paths, and removes a folder standing at one or anything but a folder standing above one. */
const CLEAR = `while IFS= read -r p; do p="./$p"; if [ -d "$p" ] && [ ! -L "$p" ]; then rm -rf "$p"; fi; d="\${p%/*}"; while [ "$d" != . ]; do if [ -L "$d" ] || { [ -e "$d" ] && [ ! -d "$d" ]; }; then rm -f "$d"; fi; d="\${d%/*}"; done; done`;

/** Reads paths and prints the first one that exists. It reads to the end, so its input is never cut off. */
const FIND = `found=; while IFS= read -r p; do if [ -z "$found" ] && { [ -e "./$p" ] || [ -L "./$p" ]; }; then found="$p"; fi; done; printf %s "$found"`;

/** The limits of every check. Commands may write and execute only in two memory-backed directories. */
const LIMITS = { memoryMiB: CHECK_LIMITS.memoryMiB, cpus: CHECK_LIMITS.cpus, pids: CHECK_LIMITS.pids, openFiles: CHECK_LIMITS.openFiles, workMiB: CHECK_LIMITS.workMiB, tmpMiB: CHECK_LIMITS.tmpMiB, execute: true };
const CHECK_ENV = ["HOME=/tmp/home", "TMPDIR=/tmp", "TZ=UTC", "LANG=C.UTF-8", "CI=true", "GOTOOLCHAIN=local", "PYTHONDONTWRITEBYTECODE=1"];
const LOAD_MS = 180_000;

/** Printable text for messages. */
export const readable = (bytes: Buffer) => bytes.toString("utf8").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ");

type Failure = Extract<RunReport, { kind: "infrastructure" }>;
const failure = (code: Failure["code"], message: string): Failure => ({ kind: "infrastructure", code, message });

/** Runs plans in the sandboxes `open` gives. */
export const launcherOver = (open: OpenSandbox): Launcher => async (plan, signal) => {
  let sandbox: Sandbox | undefined;
  const abandon = () => { void sandbox?.close(); };
  try {
    // It ends by itself if this process disappears.
    sandbox = await open({ image: plan.image, limits: LIMITS, seconds: Math.ceil(plan.timeoutMs / 1000) + 300 }, signal);
    if (signal?.aborted) return failure("sandbox-failed", "The run was cancelled.");
    signal?.addEventListener("abort", abandon, { once: true });
    const box = sandbox;
    const loading = AbortSignal.timeout(LOAD_MS);
    const load = (script: string, options: { input?: Readable; cwd?: string } = {}) => box.exec(["sh", "-c", script], { ...options, signal: loading });
    const explained = (result: ExecResult) => readable(result.stderr).trim().slice(0, 300) || `exit ${result.code}`;

    const made = await load(`mkdir -p ${WORKSPACE} /tmp/home`);
    if (made.code !== 0) return failure("sandbox-failed", `The sandbox could not be prepared: ${explained(made)}`);
    for (const [archive, { open: source, packed, replaces, refuses }] of plan.archives.entries()) {
      const lines = (paths: string[]) => Readable.from([Buffer.from(`${paths.join("\n")}\n`)]);
      if (refuses?.length && archive) {
        const found = await load(FIND, { input: lines(refuses), cwd: WORKSPACE });
        if (found.code !== 0) return failure("sandbox-failed", `The files could not be compared in the sandbox: ${explained(found)}`);
        if (found.stdout.length) return { kind: "refused", path: readable(found.stdout) };
      }
      if (replaces?.length && archive) {
        const cleared = await load(CLEAR, { input: lines(replaces), cwd: WORKSPACE });
        if (cleared.code !== 0) return failure("sandbox-failed", `The files could not be prepared in the sandbox: ${explained(cleared)}`);
      }
      // A compressed archive must be a file for tar to recognise how it was compressed.
      // Packages may come with read-only folders, which must not stop the repository from being unpacked over them.
      const unpack = packed ? `cat > /work/archive && tar -xf /work/archive -C ${WORKSPACE} && rm /work/archive && chmod -R u+rwX ${WORKSPACE}` : `exec tar -xf - -C ${WORKSPACE}`;
      let loaded: ExecResult;
      try { loaded = await load(unpack, { input: await source() }); }
      catch (error) {
        if (error instanceof SandboxError) throw error;
        return failure("input-integrity", `The files for this check could not be read: ${(error as Error).message.slice(0, 300)}`);
      }
      if (loaded.code !== 0) {
        // The size of what is left, in KiB: too little for even one more file.
        const space = await load("df -Pk /work");
        if (space.code === 0 && Number(space.stdout.toString().trim().split("\n").at(-1)!.split(/\s+/)[3]) < 256) return { kind: "no-space", archive };
        return failure("sandbox-failed", `The files could not be unpacked in the sandbox: ${explained(loaded)}`);
      }
    }

    const deadline = Date.now() + plan.timeoutMs;
    const steps: StepReport[] = [];
    for (const { command, stdin } of plan.steps) {
      const left = deadline - Date.now();
      if (left <= 0) return { kind: "ran", ended: "time-limit", steps };
      const run = await box.exec(["env", ...CHECK_ENV, "sh", "-c", command], { cwd: WORKSPACE, timeoutMs: left, limit: OUTPUT_BYTES, ...(stdin ? { input: Readable.from([stdin]) } : {}) });
      // Removing the sandbox ends the command too, which says nothing about it.
      if (signal?.aborted) return failure("sandbox-failed", "The run was cancelled.");
      const step = { exit: run.code, stdout: run.stdout, stderr: run.stderr, truncated: run.truncated };
      if (run.timedOut || run.outOfMemory) return { kind: "ran", ended: run.timedOut ? "time-limit" : "memory-limit", steps, cut: step };
      steps.push(step);
      if (run.code !== 0 && plan.stopOnFailure) break;
    }
    return { kind: "ran", ended: "completed", steps };
  } catch (error) {
    return error instanceof SandboxError ? failure(error.code, error.message) : failure("sandbox-failed", `The sandbox failed: ${(error as Error).message.slice(0, 300)}`);
  } finally { signal?.removeEventListener("abort", abandon); await sandbox?.close(); }
};

/** Runs plans in containers of the local Docker daemon. */
export const dockerLauncher = launcherOver(dockerSandbox);
