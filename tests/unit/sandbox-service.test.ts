/** The sandbox protocol and the service, without Docker or virtual machines: what each side does when the other misbehaves. */
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { frameWriter, frames, keeper, openOver, SandboxError, type ExecResult, type OpenSandbox, type SandboxSpec } from "../../lib/sandbox/protocol";
import { remoteSandbox, serviceState } from "../../lib/sandbox/remote";
import { sandboxService } from "../../lib/sandbox/service";
import { CHECK_LIMITS } from "../../lib/verification/profile";

const spec: SandboxSpec = { image: `node@sha256:${"a".repeat(64)}`, seconds: 60,
  limits: { memoryMiB: CHECK_LIMITS.memoryMiB, cpus: CHECK_LIMITS.cpus, pids: CHECK_LIMITS.pids, openFiles: CHECK_LIMITS.openFiles, workMiB: CHECK_LIMITS.workMiB, tmpMiB: CHECK_LIMITS.tmpMiB, execute: true } };
const ended = (more: Partial<ExecResult> = {}): ExecResult => ({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), truncated: false, outOfMemory: false, timedOut: false, ...more });
const read = async (stream?: Readable) => { const parts: Buffer[] = []; for await (const part of stream ?? []) parts.push(part as Buffer); return Buffer.concat(parts); };

describe("what is kept of an output", () => {
  const all = Buffer.from(Array.from({ length: 50_000 }, (_, index) => index % 251));
  it.each([[1], [7], [4096], [50_000]])("keeps the start or the end when it comes in pieces of %i", size => {
    for (const last of [false, true]) for (const limit of [0, 1, 1000, 49_999, 50_000, 60_000]) {
      const kept = keeper(limit, last);
      for (let at = 0; at < all.length; at += size) kept.add(all.subarray(at, at + size));
      const wanted = limit >= all.length ? all : last ? all.subarray(all.length - limit) : all.subarray(0, limit);
      expect(kept.bytes().equals(wanted), `${last} ${limit}`).toBe(true);
      expect(kept.truncated()).toBe(limit < all.length);
    }
  });
});

describe("a hostile sandbox", () => {
  /** The other side of the link, driven by the test after the opening frame. */
  const against = async (then: (say: ReturnType<typeof frameWriter>, raw: PassThrough) => Promise<void> | void) => {
    const [toBox, fromBox] = [new PassThrough(), new PassThrough()];
    const say = frameWriter(fromBox);
    const heard = frames(toBox);
    await say.send("R");
    const box = await openOver({ readable: fromBox, writable: toBox, destroy: () => { toBox.destroy(); fromBox.destroy(); } }, {}, { timeoutMs: 1000 });
    void (async () => { await heard.next(); await heard.next(); await then(say, fromBox); })().catch(() => undefined);
    return box;
  };
  it("cannot send more output than was asked for", async () => {
    const box = await against(say => say.send("o", Buffer.alloc(101)));
    await expect(box.exec(["x"], { limit: 100 })).rejects.toThrow(/more output/);
    await expect(box.exec(["x"])).rejects.toBeInstanceOf(SandboxError);
  });
  it("gains nothing from empty and tiny frames", async () => {
    const box = await against(async say => {
      for (let i = 0; i < 20_000; i++) await say.send("o");
      for (let i = 0; i < 100; i++) await say.send("e", Buffer.from("x"));
      await say.json("x", { code: 3, truncated: false, outOfMemory: false, timedOut: false });
    });
    await expect(box.exec(["x"], { limit: 100 })).resolves.toMatchObject({ code: 3, stdout: Buffer.alloc(0), stderr: Buffer.from("x".repeat(100)), truncated: false });
  });
  it.each<[string, (say: ReturnType<typeof frameWriter>, raw: PassThrough) => unknown]>([
    ["announces a frame of 4 GiB", (_say, raw) => raw.write(Buffer.from([0x6f, 0xff, 0xff, 0xff, 0xff]))],
    ["sends a frame out of turn", say => say.send("R")], ["ends with something that is not a result", say => say.send("x", Buffer.from("{"))],
    ["leaves the exit code out", say => say.json("x", { truncated: false })], ["hangs up", (_say, raw) => raw.end()],
  ])("fails as a sandbox when it %s", async (_name, act) => {
    const box = await against(async (say, raw) => { await act(say, raw); });
    await expect(box.exec(["x"])).rejects.toMatchObject({ code: "sandbox-failed" });
  });
  it("is given up when it does not start, or does not answer when asked to stop", async () => {
    const silent = () => ({ readable: new PassThrough(), writable: new PassThrough(), destroy: () => undefined });
    await expect(openOver(silent(), {}, { timeoutMs: 20 })).rejects.toMatchObject({ code: "sandbox-timeout" });
    const box = await against(() => undefined);
    await expect(box.exec(["x"], { signal: AbortSignal.timeout(20) })).rejects.toMatchObject({ code: "sandbox-timeout" });
  });
});

describe("the sandbox service", () => {
  const cleanups: (() => Promise<unknown>)[] = [];
  afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
  const serve = async (open: OpenSandbox, concurrency = 2) => {
    const directory = await mkdtemp(join(tmpdir(), "vector-sandbox-"));
    const path = join(directory, "s.sock");
    const server: Server = sandboxService({ open, concurrency, state: () => ({ boundary: "container", images: null, problem: null }) });
    await new Promise<void>(done => server.listen(path, done));
    cleanups.push(async () => { server.closeAllConnections(); await new Promise(done => server.close(done)); await rm(directory, { recursive: true }); });
    return path;
  };

  it("passes commands, input, limits and results through unchanged", async () => {
    const seen: unknown[] = [];
    const open = remoteSandbox(await serve(async opened => ({
      async exec(args, options = {}) {
        const input = await read(options.input);
        seen.push([opened, args, options.cwd, options.trusted, options.limit, options.last, options.timeoutMs, input.length]);
        return ended({ code: 7, stdout: input.subarray(0, options.limit), stderr: Buffer.from("said"), truncated: true, timedOut: true });
      },
      async close() { seen.push("closed"); },
    })));
    const box = await open(spec);
    const input = Buffer.alloc(300_000, 5);
    const result = await box.exec(["a", "b c"], { cwd: "/work/src", trusted: true, limit: 200_000, last: true, timeoutMs: 900, input: Readable.from([input]) });
    expect(result).toEqual({ code: 7, stdout: input.subarray(0, 200_000), stderr: Buffer.from("said"), truncated: true, outOfMemory: false, timedOut: true });
    await box.close();
    await expect.poll(() => seen).toEqual([[spec, ["a", "b c"], "/work/src", true, 200_000, true, 900, 300_000], "closed"]);
  });

  it("refuses an image that is not pinned, and limits above those of checks", async () => {
    let opened = 0;
    const open = remoteSandbox(await serve(async () => { opened++; return { exec: async () => ended(), close: async () => undefined }; }));
    for (const wrong of [{ ...spec, image: "node:25" }, { ...spec, image: `--privileged@sha256:${"a".repeat(64)}` }, { ...spec, seconds: 1e9 },
      { ...spec, limits: { ...spec.limits, memoryMiB: CHECK_LIMITS.memoryMiB + 1 } }, { ...spec, limits: { ...spec.limits, pids: 0 } }]) {
      await expect(open(wrong), JSON.stringify(wrong)).rejects.toMatchObject({ code: "sandbox-failed" });
    }
    expect(opened).toBe(0);
  });

  it("lets callers wait for a place, and forgets one that leaves", async () => {
    let [open, most] = [0, 0];
    const start = remoteSandbox(await serve(async () => { open++; most = Math.max(most, open); return { exec: async () => ended(), close: async () => { open--; } }; }, 1));
    const first = await start(spec);
    const left = start(spec, AbortSignal.timeout(50));
    const third = start(spec);
    await expect(left).rejects.toMatchObject({ code: "sandbox-timeout" });
    await first.close();
    await expect((await third).exec(["x"])).resolves.toMatchObject({ code: 0 });
    await (await third).close();
    expect(most).toBe(1);
    await expect.poll(() => open).toBe(0);
  });

  it("ends the sandbox when the worker disappears in the middle of a command", async () => {
    let closed = false;
    const box = await remoteSandbox(await serve(async () => ({
      exec: (_args, { signal } = {}) => new Promise((_done, fail) => signal!.addEventListener("abort", () => fail(new Error("stopped")))), close: async () => { closed = true; } })))(spec);
    const running = box.exec(["x"]);
    await box.close();
    await expect(running).rejects.toBeInstanceOf(SandboxError);
    await expect.poll(() => closed, { timeout: 5000 }).toBe(true);
  });

  it("says why a sandbox could not be opened, and reports its state", async () => {
    const path = await serve(async () => { throw new SandboxError("sandbox-unavailable", "The pinned image is not prepared."); });
    await expect(remoteSandbox(path)(spec)).rejects.toMatchObject({ code: "sandbox-unavailable", message: "The pinned image is not prepared." });
    await expect(serviceState(path)).resolves.toEqual({ boundary: "container", images: null, problem: null });
    await expect(remoteSandbox(`${path}.missing`)(spec)).rejects.toMatchObject({ code: "sandbox-unavailable" });
  });
});
