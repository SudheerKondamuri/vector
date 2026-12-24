/**
 * The service that starts sandboxes for the verifier worker, over a local socket. It accepts an image, limits up to the ones agreements
 * commit, and commands to run inside the sandbox; nothing a caller sends reaches this host in any other way. It holds no database access and no
 * secrets, so whoever controls the worker gains sandboxes, not this host, and whoever escapes a sandbox gains neither the database nor the chain.
 */
import { createServer, type Server } from "node:http";
import { PassThrough, type Duplex } from "node:stream";
import { CHECK_LIMITS } from "../verification/profile.ts";
import { CHUNK, frames, frameWriter, MAX_OUTPUT, SandboxError, type OpenSandbox, type Sandbox, type SandboxSpec } from "./protocol.ts";
import type { ServiceState } from "./remote.ts";

const IMAGE = /^[a-z0-9][a-z0-9._\/-]{0,200}@sha256:[a-f0-9]{64}$/;
/** The longest check, with time to load files. */
const MAX_SECONDS = 1800 + 600;

function specOf(body: Buffer): SandboxSpec {
  const refuse = () => new SandboxError("sandbox-failed", "The sandbox service refused the request: it is not a sandbox this service offers.");
  let spec: SandboxSpec;
  try { spec = JSON.parse(body.toString("utf8")) as SandboxSpec; } catch { throw refuse(); }
  const { image, limits, seconds } = spec ?? {};
  const up = (value: unknown, maximum: number) => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= maximum;
  if (typeof image !== "string" || !IMAGE.test(image) || !up(seconds, MAX_SECONDS) || !limits || !up(limits.memoryMiB, CHECK_LIMITS.memoryMiB) || !up(limits.cpus, CHECK_LIMITS.cpus) || !up(limits.pids, CHECK_LIMITS.pids)
    || !up(limits.openFiles, CHECK_LIMITS.openFiles) || !up(limits.workMiB, CHECK_LIMITS.workMiB) || !up(limits.tmpMiB, CHECK_LIMITS.tmpMiB) || typeof limits.execute !== "boolean") throw refuse();
  const { memoryMiB, cpus, pids, openFiles, workMiB, tmpMiB, execute } = limits;
  return { image, seconds, limits: { memoryMiB, cpus, pids, openFiles, workMiB, tmpMiB, execute } };
}

const PULSE_MS = 2_000;

/** Hands out a fixed number of places, first come first served. */
function places(count: number) {
  let free = count;
  const waiting: (() => void)[] = [];
  return {
    async take(signal: AbortSignal) {
      if (free > 0) { free -= 1; return; }
      await new Promise<void>((done, fail) => {
        const next = () => { signal.removeEventListener("abort", leave); done(); };
        const leave = () => { waiting.splice(waiting.indexOf(next), 1); fail(new Error("the caller left")); };
        signal.addEventListener("abort", leave, { once: true });
        waiting.push(next);
      });
    },
    give() { const next = waiting.shift(); if (next) next(); else free += 1; },
  };
}

async function session(socket: Duplex, open: OpenSandbox, room: ReturnType<typeof places>) {
  const writer = frameWriter(socket);
  const gone = new AbortController();
  let placed = false;
  socket.on("error", () => undefined);
  // A caller that hangs up while a command runs is noticed only by writing to it: nothing is read from it at that time.
  const pulse = setInterval(() => void writer.send("k").catch(() => undefined), PULSE_MS);
  socket.once("close", () => { clearInterval(pulse); gone.abort(); });
  let sandbox: Sandbox | null = null;
  const incoming = frames(socket);
  try {
    const first = await incoming.next();
    if (first.done || first.value.kind !== "O") return;
    const spec = specOf(first.value.body);
    // A caller that waits longer than it is willing to simply leaves.
    await room.take(gone.signal);
    placed = true;
    sandbox = await open(spec, gone.signal);
    await writer.send("R");
    for await (const { kind, body } of incoming) {
      const command = kind === "C" ? JSON.parse(body.toString("utf8")) as { args: string[]; cwd: string; as: string; input: boolean; limit: number; last?: boolean; timeoutMs?: number } : null;
      if (!command || !Array.isArray(command.args) || !command.args.length || !command.args.every(item => typeof item === "string") || !/^\/(work|vector|tmp)(\/[a-z-]+)*$/.test(command.cwd) || !Number.isInteger(command.limit) || command.limit < 0
        || !(command.timeoutMs === undefined || (Number.isInteger(command.timeoutMs) && command.timeoutMs > 0))) throw new Error("not a command");
      const input = command.input ? new PassThrough() : undefined;
      input?.on("error", () => undefined);
      const running = sandbox.exec(command.args, { cwd: command.cwd, trusted: command.as === "trusted", limit: Math.min(command.limit, MAX_OUTPUT), last: command.last === true, timeoutMs: command.timeoutMs, signal: gone.signal, ...(input ? { input } : {}) });
      running.catch(() => undefined);
      while (input) {
        const next = await incoming.next();
        if (next.done || (next.value.kind !== "D" && next.value.kind !== "E")) throw new Error("the input ended early");
        if (next.value.kind === "E") { input.end(); break; }
        // A command that stopped reading must not hold up the frames that follow.
        if (!input.destroyed && !input.write(next.value.body)) await Promise.race([new Promise(done => { input.once("drain", done); input.once("close", done); }), running.catch(() => undefined)]);
      }
      const result = await running;
      for (const [name, output] of [["o", result.stdout], ["e", result.stderr]] as const) for (let at = 0; at < output.length; at += CHUNK) await writer.send(name, output.subarray(at, at + CHUNK));
      await writer.json("x", { code: result.code, truncated: result.truncated, outOfMemory: result.outOfMemory, timedOut: result.timedOut });
    }
  } catch (error) {
    if (!gone.signal.aborted) {
      const known = error instanceof SandboxError;
      await writer.json("F", { code: known ? error.code : "sandbox-failed", message: known ? error.message : "The sandbox session failed." }).catch(() => undefined);
    }
  } finally {
    await sandbox?.close().catch(() => undefined);
    if (placed) room.give();
    clearInterval(pulse);
    socket.end();
  }
}

export function sandboxService({ open, state, concurrency }: { open: OpenSandbox; state: () => ServiceState; concurrency: number }): Server {
  const room = places(concurrency);
  const server = createServer((request, response) => {
    if (request.method !== "GET" || request.url !== "/") { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(state()));
  });
  server.on("upgrade", (request, socket) => {
    if (request.url !== "/sandbox") { socket.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\ncontent-length: 0\r\n\r\n"); return; }
    socket.write("HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: vector-sandbox\r\n\r\n");
    session(socket, open, room).catch(() => undefined);
  });
  return server;
}
