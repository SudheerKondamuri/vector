/** Verified, resumable transfers. A failed request continues from the last byte that arrived, also in a later run. */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { CliError } from "./errors.ts";

export interface Connection {
  api: string;
  /** Where unfinished uploads are remembered. */
  uploadState: string;
  /** Sends an authorized request. Throws a CliError for a refusal or a network failure. */
  send: (path: string, init?: { method?: string; body?: Uint8Array | string; headers?: Record<string, string>; timeoutMs?: number }) => Promise<Response>;
  wait?: (ms: number) => Promise<void>;
}
export interface Source { path: string; sizeBytes: number; sha256: string }
const PART = 8 * 1024 * 1024;
const TRIES = 6;

export async function measure(path: string): Promise<Source> {
  const hash = createHash("sha256");
  let sizeBytes = 0;
  for await (const chunk of createReadStream(path)) { hash.update(chunk as Buffer); sizeBytes += (chunk as Buffer).length; }
  return { path, sizeBytes, sha256: hash.digest("hex") };
}

const passing = (error: unknown) => error instanceof CliError && (error.code === "network_error" || ["storage-unavailable", "upload-busy", "upload-offset", "upload-incomplete", "request-stalled", "http_408", "http_502", "http_503", "http_504", "rate-limited", "http_429"].includes(error.code));

/** Repeats a step while it fails for a passing reason, waiting longer each time or as long as the server asks. */
async function persist<T>(connection: Connection, step: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await step(); }
    catch (error) {
      if (attempt >= TRIES || !passing(error)) throw error;
      await (connection.wait ?? (ms => new Promise(done => setTimeout(done, ms))))(Math.min(60, (error as CliError).details.retryAfter ?? 2 ** (attempt - 1)) * 1000);
    }
  }
}

type Remembered = Record<string, string>;
const remembered = async (path: string): Promise<Remembered> => { try { return JSON.parse(await readFile(path, "utf8")) as Remembered; } catch { return {}; } };
async function remember(connection: Connection, key: string, id: string | null) {
  const all = await remembered(connection.uploadState);
  if (id) all[key] = id; else delete all[key];
  await mkdir(dirname(connection.uploadState), { recursive: true, mode: 0o700 });
  await writeFile(connection.uploadState, JSON.stringify(all), { mode: 0o600 });
}

/** Uploads a file and returns the completed upload's ID. */
export async function upload(connection: Connection, source: Source): Promise<{ uploadId: string; resumedAt: number }> {
  type State = { id: string; offset: number; state: string };
  const json = async (path: string, method: string, body?: object) => await (await connection.send(path, { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}), timeoutMs: 300_000 })).json() as State;
  const key = `${connection.api} ${source.sha256}`;
  const known = (await remembered(connection.uploadState))[key];
  let state = known ? await persist(connection, () => json(`/uploads/${known}`, "GET")).catch(error => { if (error instanceof CliError && error.exitCode === 4) return null; throw error; }) : null;
  if (state && state.state !== "open" && state.state !== "complete") state = null;
  const resumedAt = state?.offset ?? 0;
  if (!state) {
    state = await persist(connection, () => json("/uploads", "POST", { sizeBytes: source.sizeBytes, sha256: source.sha256 }));
    await remember(connection, key, state.id);
  }
  const { id } = state;
  if (state.state !== "complete") {
    const file = await open(source.path, "r");
    try {
      let at = state.offset;
      while (at < source.sizeBytes) {
        at = await persist(connection, async () => {
          const part = Buffer.alloc(Math.min(PART, source.sizeBytes - at));
          const { bytesRead } = await file.read(part, 0, part.length, at);
          if (bytesRead !== part.length) throw new CliError("file_changed", `${source.path} changed while it was being uploaded.`);
          try {
            const response = await connection.send(`/uploads/${id}`, { method: "PATCH", body: part, headers: { "content-type": "application/octet-stream", "upload-offset": String(at) }, timeoutMs: 300_000 });
            return (await response.json() as State).offset;
          } catch (error) {
            // The part may have arrived although its answer did not: ask before sending it again.
            if (passing(error)) { const now = await json(`/uploads/${id}`, "GET").catch(() => null); if (now && now.offset > at) return now.offset; }
            throw error;
          }
        });
      }
    } finally { await file.close(); }
    await persist(connection, () => json(`/uploads/${id}/complete`, "POST", {})).catch(async error => { if (error instanceof CliError && error.code === "upload-rejected") await remember(connection, key, null); throw error; });
  }
  return { uploadId: id, resumedAt };
}

/** Forgets a finished upload once the server has used it. */
export const settled = (connection: Connection, sha256: string) => remember(connection, `${connection.api} ${sha256}`, null);

/** Downloads to a new file, checking size and digest. An interrupted download continues from its partial file. */
export async function download(connection: Connection, path: string, target: string, expected: { sizeBytes: number; sha256: string }) {
  const partial = `${target}.part`;
  const size = async () => (await stat(partial).catch(() => null))?.size ?? 0;
  if (await size() > expected.sizeBytes) await rm(partial);
  await persist(connection, async () => {
    const from = await size();
    if (from === expected.sizeBytes && from) return;
    const response = await connection.send(path, { headers: from ? { range: `bytes=${from}-` } : {}, timeoutMs: 3_600_000 });
    if (from && response.status !== 206) { await response.body?.cancel(); await rm(partial); throw new CliError("network_error", "The server did not continue the download.", 6); }
    try { await pipeline(response.body ? Readable.fromWeb(response.body as ReadableStream) : Readable.from([]), createWriteStream(partial, { flags: "a", mode: 0o600 })); }
    catch { throw new CliError("network_error", "The download was interrupted. Run the command again to continue it.", 6); }
    if (await size() < expected.sizeBytes) throw new CliError("network_error", "The download was interrupted. Run the command again to continue it.", 6);
  });
  const measured = await measure(partial);
  if (measured.sizeBytes !== expected.sizeBytes || measured.sha256 !== expected.sha256) {
    await rm(partial, { force: true });
    throw new CliError("invalid_download", `${path} does not match its committed SHA-256. Nothing was kept.`, 7);
  }
  await rename(partial, target);
}
