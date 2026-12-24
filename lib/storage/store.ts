/**
 * Where artifact bytes live. Objects are immutable and keyed by the SHA-256 of their content; PostgreSQL holds sizes,
 * ownership and every reference (lib/storage/uploads.ts). A store never decides access.
 *
 * Bytes arrive in parts into a private staging area. `finish` assembles the parts and measures what was actually stored,
 * and only then may `promote` publish it under its measured digest, so an object's key always matches its content.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { access, link, mkdir, open, readdir, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { PilotError } from "../platform/errors.ts";
import { S3Store } from "./s3.ts";
import { report } from "../platform/report.ts";

/** Every part but the last has exactly this size. S3-compatible services require at least 5 MiB. */
export const PART_BYTES = 8 * 1024 * 1024;
export interface StoredPart { index: number; tag: string }
export interface Measured { sha256: string; sizeBytes: number }

export interface ObjectStore {
  readonly kind: "directory" | "s3";
  /** Opens a staging area and returns the driver's handle for it. */
  begin(id: string): Promise<string>;
  /** Stores one part and returns the tag that identifies exactly these bytes. */
  part(handle: string, index: number, bytes: Buffer): Promise<string>;
  finish(handle: string, parts: StoredPart[]): Promise<Measured>;
  promote(handle: string, sha256: string): Promise<void>;
  /** Removes a staging area. Safe to repeat, and after `promote`. */
  discard(handle: string): Promise<void>;
  /** `end` is inclusive. */
  read(sha256: string, range?: { start: number; end: number }): Promise<Readable>;
  has(sha256: string): Promise<boolean>;
  remove(sha256: string): Promise<void>;
  /** Proves the store is reachable and writable. */
  check(): Promise<void>;
  /** Room on the disk, where that can be known. */
  space?(): Promise<{ free: number; total: number }>;
}

export const DIGEST = /^[0-9a-f]{64}$/;
export function requireDigest(value: string) {
  if (!DIGEST.test(value)) throw new Error("An object key must be a SHA-256 digest.");
  return value;
}

export async function measure(stream: AsyncIterable<Buffer | Uint8Array>): Promise<Measured> {
  const hash = createHash("sha256");
  let sizeBytes = 0;
  for await (const chunk of stream) { hash.update(chunk); sizeBytes += chunk.byteLength; }
  return { sha256: hash.digest("hex"), sizeBytes };
}

/** Whether files can be stored. The reason why not goes to the log. */
export async function storeWorks(store: ObjectStore): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("The file storage did not answer within 5 seconds.")), 5000); });
  try { await Promise.race([store.check(), late]); return true; } catch (error) { report("file storage", error); return false; } finally { clearTimeout(timer); }
}

/** Objects in a private directory: development and single-host deployments, where web and workers share the volume. */
export class DirectoryStore implements ObjectStore {
  readonly kind = "directory" as const;
  readonly root: string;
  constructor(root: string) {
    if (!isAbsolute(root)) throw new Error("must be an absolute directory.");
    this.root = root;
  }
  private staging(handle: string) {
    if (!/^[0-9a-f-]{36}$/.test(handle)) throw new Error("Unknown staging handle.");
    return join(this.root, "staging", handle);
  }
  private object(sha256: string) { return join(this.root, "objects", requireDigest(sha256).slice(0, 2), sha256); }

  async begin(id: string) {
    await mkdir(this.staging(id), { recursive: true, mode: 0o700 });
    return id;
  }
  async part(handle: string, index: number, bytes: Buffer) {
    // A new name for every write: a late duplicate can never replace bytes that were already acknowledged.
    const tag = randomUUID();
    await writeFile(join(this.staging(handle), `${index}-${tag}`), bytes, { mode: 0o600, flag: "wx" });
    return tag;
  }
  async finish(handle: string, parts: StoredPart[]) {
    const directory = this.staging(handle);
    const target = join(directory, "whole");
    await rm(target, { force: true });
    const hash = createHash("sha256");
    let sizeBytes = 0;
    async function* content() {
      for (const { index, tag } of parts) {
        for await (const chunk of createReadStream(join(directory, `${index}-${tag}`))) {
          hash.update(chunk as Buffer);
          sizeBytes += (chunk as Buffer).length;
          yield chunk;
        }
      }
    }
    await pipeline(Readable.from(content()), createWriteStream(target, { mode: 0o400, flags: "wx" }));
    const file = await open(target, "r");
    try { await file.sync(); } finally { await file.close(); }
    return { sha256: hash.digest("hex"), sizeBytes };
  }
  async promote(handle: string, sha256: string) {
    const target = this.object(sha256);
    await mkdir(join(target, ".."), { recursive: true, mode: 0o700 });
    // link() publishes atomically and never replaces an object that is already there.
    await link(join(this.staging(handle), "whole"), target).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  }
  async discard(handle: string) { await rm(this.staging(handle), { recursive: true, force: true }); }
  async read(sha256: string, range?: { start: number; end: number }) {
    // Checked first so that a missing object is an error here, not in the middle of a response.
    await access(this.object(sha256));
    return createReadStream(this.object(sha256), range ?? {});
  }
  async has(sha256: string) { return access(this.object(sha256)).then(() => true, () => false); }
  async remove(sha256: string) { await rm(this.object(sha256), { force: true }); }
  async check() {
    await mkdir(join(this.root, "staging"), { recursive: true, mode: 0o700 });
    await mkdir(join(this.root, "objects"), { recursive: true, mode: 0o700 });
    const probe = join(this.root, "staging", `.check-${randomUUID()}`);
    await writeFile(probe, "ok", { mode: 0o600 });
    await rename(probe, `${probe}-moved`);
    await rm(`${probe}-moved`);
  }
  async space() {
    const { bavail, blocks, bsize } = await statfs(this.root);
    return { free: bavail * bsize, total: blocks * bsize };
  }
  /** Staging areas older than `before`, for cleanup after a crash between a database change and a discard. */
  async abandoned(before: Date) {
    const names = await readdir(join(this.root, "staging")).catch(() => [] as string[]);
    const old: string[] = [];
    for (const name of names) {
      if (!/^[0-9a-f-]{36}$/.test(name)) continue;
      const info = await stat(join(this.root, "staging", name)).catch(() => null);
      if (info && info.mtime < before) old.push(name);
    }
    return old;
  }
}

type Env = Record<string, string | undefined>;
/** The configured store, or null when the deployment has none. Throws on a contradictory or incomplete configuration. */
export function storeFromEnv(env: Env = process.env): ObjectStore | null {
  const directory = env.VECTOR_OBJECT_STORE_DIR?.trim();
  const endpoint = env.VECTOR_S3_ENDPOINT?.trim();
  if (directory && endpoint) throw new Error("set either VECTOR_OBJECT_STORE_DIR or VECTOR_S3_ENDPOINT, not both.");
  if (directory) return new DirectoryStore(directory);
  if (!endpoint) return null;
  const required = (name: string) => { const value = env[name]?.trim(); if (!value) throw new Error(`${name} is required with VECTOR_S3_ENDPOINT.`); return value; };
  return new S3Store({ endpoint, bucket: required("VECTOR_S3_BUCKET"), region: env.VECTOR_S3_REGION?.trim() || "us-east-1",
    accessKeyId: required("VECTOR_S3_ACCESS_KEY_ID"), secretAccessKey: required("VECTOR_S3_SECRET_ACCESS_KEY") });
}

export function objectStore(): ObjectStore {
  let store: ObjectStore | null;
  try { store = storeFromEnv(); } catch (error) { throw new PilotError(503, `File storage is misconfigured: ${(error as Error).message}`, undefined, undefined, "storage-unavailable"); }
  if (!store) throw new PilotError(503, "This deployment has no file storage configured.", undefined, undefined, "storage-unavailable");
  return store;
}
