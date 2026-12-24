/**
 * One sandbox, two boundaries. A sandbox is a machine that starts from a pinned image, runs commands one at a time and is thrown
 * away. What it is made of (a virtual machine or a container) is decided by whoever opens it; the code that evaluates submissions
 * sees only this interface.
 *
 * The same frames travel between the verifier worker and the sandbox service, and between that service and a virtual machine:
 * one byte for the kind, four for the length, then the body.
 *
 *   to the sandbox    O open (JSON) · C run a command (JSON) · D its input · E end of its input
 *   from the sandbox  k still here · R ready · o standard output · e standard error · x command ended (JSON) · F failed (JSON, last frame)
 *
 * Whatever arrives from the other side is treated as hostile: lengths and output are bounded, and a frame out of turn ends the session.
 */
import { Readable, type Writable } from "node:stream";

export interface SandboxLimits { memoryMiB: number; cpus: number; pids: number; openFiles: number; workMiB: number; tmpMiB: number;
  /** Whether files in /work and /tmp may be executed directly. */
  execute: boolean }
export interface SandboxSpec {
  /** Pinned by digest. */
  image: string;
  limits: SandboxLimits;
  /** The sandbox ends by itself after this time. */
  seconds: number;
}
export interface ExecOptions {
  input?: Readable;
  /** Ends the whole sandbox, not only the command. */
  signal?: AbortSignal;
  /** Bytes kept of each output. The rest is dropped, so a flood neither blocks the command nor fills memory. */
  limit?: number;
  /** Keep the end of each output instead of its start. */
  last?: boolean;
  /** The sandbox stops the command after this time, and tells so with what the command printed. Nothing can run in it afterwards. */
  timeoutMs?: number;
  cwd?: string;
  /** Run as the user that owns /vector, which submitted code cannot write to. Never for submitted commands. */
  trusted?: boolean;
}
export interface ExecResult { code: number; stdout: Buffer; stderr: Buffer; truncated: boolean;
  /** The command failed and the sandbox has reached its memory limit. */
  outOfMemory: boolean;
  /** The command was stopped at `timeoutMs`. */
  timedOut: boolean }
export interface Sandbox {
  /** Runs one command. Rejects with SandboxError when the sandbox itself fails, and with the input's own error when the input fails. */
  exec(args: string[], options?: ExecOptions): Promise<ExecResult>;
  close(): Promise<void>;
}
export type Boundary = "microvm" | "container";
export type OpenSandbox = (spec: SandboxSpec, signal?: AbortSignal) => Promise<Sandbox>;
export type SandboxFailure = "sandbox-unavailable" | "sandbox-failed" | "sandbox-timeout";
export class SandboxError extends Error {
  readonly code: SandboxFailure;
  constructor(code: SandboxFailure, message: string) { super(message); this.code = code; }
}
export const aborted = () => new SandboxError("sandbox-timeout", "The sandbox was stopped at its time limit.");

export const DEFAULT_OUTPUT = 64 * 1024;
export const MAX_OUTPUT = 4 * 1024 * 1024;
export const CHUNK = 64 * 1024;
const MAX_FRAME = 1024 * 1024;
/** How much later than `timeoutMs` a command's end must be known. After that the sandbox itself is at fault. */
export const GRACE_MS = 30_000;

/** Keeps the start or the end of an output. It copies what it keeps, so that the size of the pieces it comes in has no influence on memory. */
export function keeper(limit: number, last = false) {
  const room = last ? limit * 2 : limit;
  let kept = Buffer.alloc(Math.min(room, 4096));
  let used = 0;
  let dropped = false;
  return {
    add(piece: Buffer) {
      const space = last ? limit : limit - used;
      if (piece.length > space) { dropped = true; piece = last ? piece.subarray(piece.length - space) : piece.subarray(0, space); }
      if (used + piece.length > room) { kept.copyWithin(0, used - limit, used); used = limit; dropped = true; }
      if (used + piece.length > kept.length) {
        const larger = Buffer.alloc(Math.min(room, Math.max(kept.length * 2, used + piece.length)));
        kept.copy(larger, 0, 0, used);
        kept = larger;
      }
      piece.copy(kept, used);
      used += piece.length;
    },
    truncated: () => dropped || used > limit,
    bytes: () => Buffer.from(kept.subarray(Math.max(0, used - limit), used)),
  };
}

export interface Link { readable: Readable; writable: Writable; destroy: () => void }

/** Writes frames, waiting when the other side is slow. */
export function frameWriter(stream: Writable) {
  stream.on("error", () => undefined);
  const send = (kind: string, body: Buffer = Buffer.alloc(0)) => new Promise<void>((done, fail) => {
    const head = Buffer.alloc(5);
    head.write(kind, 0, "latin1");
    head.writeUInt32BE(body.length, 1);
    stream.write(Buffer.concat([head, body]), error => error ? fail(error) : done());
  });
  return { send, json: (kind: string, value: unknown) => send(kind, Buffer.from(JSON.stringify(value))) };
}

/** Reads frames in order. Ends with the stream; throws on a frame that is too long. */
export async function* frames(stream: Readable): AsyncGenerator<{ kind: string; body: Buffer }> {
  let parts: Buffer[] = [];
  let have = 0;
  const take = (size: number) => {
    const whole = parts.length === 1 ? parts[0] : Buffer.concat(parts);
    parts = whole.length > size ? [whole.subarray(size)] : [];
    have -= size;
    return whole.subarray(0, size);
  };
  let head: { kind: string; size: number } | null = null;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    parts.push(chunk);
    have += chunk.length;
    for (;;) {
      if (!head) {
        if (have < 5) break;
        const raw = take(5);
        head = { kind: String.fromCharCode(raw[0]), size: raw.readUInt32BE(1) };
        if (head.size > MAX_FRAME) throw new Error("a frame is too long");
      }
      if (have < head.size) break;
      const { kind, size } = head;
      head = null;
      yield { kind, body: size ? take(size) : Buffer.alloc(0) };
    }
  }
}

const parse = <T>(body: Buffer): T | null => { try { return JSON.parse(body.toString("utf8")) as T; } catch { return null; } };

/** The side that uses a sandbox: opens it over a link and turns frames into results. */
export async function openOver(link: Link, opening: unknown, { signal, timeoutMs }: { signal?: AbortSignal; timeoutMs: number }): Promise<Sandbox> {
  const writer = frameWriter(link.writable);
  type Running = { o: ReturnType<typeof keeper>; e: ReturnType<typeof keeper>; done: (result: ExecResult) => void; fail: (error: Error) => void };
  // One object, so that the reading loop and the callers see the same state.
  const now: { running: Running | null; over: SandboxError | null; opened: { done: () => void; fail: (error: Error) => void } | null } = { running: null, over: null, opened: null };
  const end = (error: SandboxError) => {
    now.over ??= error;
    now.opened?.fail(now.over); now.opened = null;
    now.running?.fail(now.over); now.running = null;
    link.destroy();
  };
  const ready = new Promise<void>((done, fail) => { now.opened = { done, fail }; });
  (async () => {
    for await (const { kind, body } of frames(link.readable)) {
      if (kind === "F") {
        const said = parse<{ code?: string; message?: string }>(body);
        return end(new SandboxError(said?.code === "sandbox-unavailable" || said?.code === "sandbox-timeout" ? said.code : "sandbox-failed", String(said?.message ?? "The sandbox failed.").slice(0, 500)));
      }
      if (kind === "k") continue;
      if (kind === "R" && now.opened) { now.opened.done(); now.opened = null; continue; }
      if ((kind === "o" || kind === "e") && now.running) {
        now.running[kind].add(body);
        if (now.running[kind].truncated()) return end(new SandboxError("sandbox-failed", "The sandbox sent more output than was asked for."));
        continue;
      }
      if (kind === "x" && now.running) {
        const said = parse<{ code: unknown; truncated: unknown; outOfMemory: unknown; timedOut: unknown }>(body);
        if (!Number.isInteger(said?.code)) return end(new SandboxError("sandbox-failed", "The sandbox reported a result that cannot be read."));
        const { o, e, done } = now.running;
        now.running = null;
        done({ code: said!.code as number, stdout: o.bytes(), stderr: e.bytes(), truncated: said!.truncated === true, outOfMemory: said!.outOfMemory === true, timedOut: said!.timedOut === true });
        continue;
      }
      return end(new SandboxError("sandbox-failed", "The sandbox answered out of turn."));
    }
    end(new SandboxError("sandbox-failed", "The sandbox stopped before the command finished."));
  })().catch(() => end(new SandboxError("sandbox-failed", "The connection to the sandbox failed.")));

  const stop = () => end(aborted());
  if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(() => end(new SandboxError("sandbox-timeout", "The sandbox did not start in time.")), timeoutMs);
  try { writer.json("O", opening).catch(() => undefined); await ready; }
  finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); }

  return {
    exec(args, { input, signal, limit = DEFAULT_OUTPUT, last = false, timeoutMs, cwd = "/work", trusted = false } = {}) {
      if (now.over) { input?.destroy(); return Promise.reject(now.over); }
      if (now.running) throw new Error("A sandbox runs one command at a time.");
      return new Promise<ExecResult>((done, fail) => {
        const cancel = () => end(aborted());
        const overdue = timeoutMs === undefined ? undefined : setTimeout(cancel, timeoutMs + GRACE_MS);
        const settle = () => { clearTimeout(overdue); signal?.removeEventListener("abort", cancel); input?.destroy(); };
        now.running = { o: keeper(limit), e: keeper(limit), done: result => { settle(); done(result); }, fail: error => { settle(); fail(error); } };
        const mine = now.running;
        if (signal?.aborted) return cancel();
        signal?.addEventListener("abort", cancel, { once: true });
        void (async () => {
          await writer.json("C", { args, cwd, as: trusted ? "trusted" : "submission", input: input !== undefined, limit, last, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
          if (!input) return;
          try {
            for await (const chunk of input as AsyncIterable<Buffer>) for (let at = 0; at < chunk.length; at += CHUNK) await writer.send("D", chunk.subarray(at, at + CHUNK));
          } catch (error) {
            // Half an input must never look like a whole one, so the sandbox ends here. The caller learns what went wrong with the input.
            if (now.over || now.running !== mine) return;
            now.running = null;
            mine.fail(error as Error);
            return end(new SandboxError("sandbox-failed", "The input of a command failed."));
          }
          await writer.send("E");
        })().catch(() => undefined); // The reading side reports a broken connection.
      });
    },
    async close() { now.over ??= new SandboxError("sandbox-failed", "The sandbox was closed."); link.destroy(); },
  };
}
