/** Reads a canonical archive once, without unpacking it, and returns its index. Anything not canonical is refused. */
import { createHash } from "node:crypto";
import { BLOCK, entryHeader, padding, TRAILER, treeChecker, type FileMode, type TreeFile } from "./tar.ts";

export interface IndexedFile extends TreeFile { sha256: string; offset: number }
export interface SnapshotIndex { treeDigest: string; contentBytes: number; files: IndexedFile[] }

/** One digest for a file tree, independent of the archive that carried it. `files` must be in archive order. */
export function treeDigest(files: Pick<IndexedFile, "path" | "mode" | "sizeBytes" | "sha256">[]) {
  const hash = createHash("sha256").update("vector-tree/1\n");
  for (const { mode, sizeBytes, sha256, path } of files) hash.update(`${mode} ${sizeBytes} ${sha256} ${path}\n`);
  return hash.digest("hex");
}

export class SnapshotError extends Error {}

/** Pulls exact byte counts from a stream. */
class Source {
  private readonly chunks: AsyncIterator<Uint8Array>;
  private rest: Buffer = Buffer.alloc(0);
  position = 0;
  constructor(stream: AsyncIterable<Uint8Array>) { this.chunks = stream[Symbol.asyncIterator](); }
  async *pass(size: number) {
    let left = size;
    while (left) {
      if (!this.rest.length) {
        const next = await this.chunks.next();
        if (next.done) throw new SnapshotError("The archive is truncated.");
        this.rest = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
      }
      const part = this.rest.subarray(0, left);
      this.rest = this.rest.subarray(part.length);
      left -= part.length;
      this.position += part.length;
      yield part;
    }
  }
  async take(size: number) {
    const parts: Buffer[] = [];
    for await (const part of this.pass(size)) parts.push(part);
    return Buffer.concat(parts, size);
  }
  async ended() { return !this.rest.length && ((await this.chunks.next()).done ?? false); }
}

/** The contents of an archive already indexed, in order, from one pass over it. Entries that `wanted` declines are skipped. */
export async function* archiveContents<T extends IndexedFile>(stream: AsyncIterable<Uint8Array>, files: T[], wanted: (file: T) => boolean) {
  const source = new Source(stream);
  const skip = async (size: number) => { for await (const part of source.pass(size)) void part; };
  for (const file of files) {
    if (!wanted(file)) continue;
    await skip(file.offset - source.position);
    yield { file, content: source.pass(file.sizeBytes) };
  }
}

const HELP = "Create the archive with \"vector repo pack\", or attach a public GitHub commit.";
const field = (block: Buffer, at: number, size: number) => block.subarray(at, at + size).toString("latin1").split("\0", 1)[0];
const number = (text: string) => /^[0-7]+$/.test(text) ? parseInt(text, 8) : NaN;

export async function readSnapshot(stream: AsyncIterable<Uint8Array>): Promise<SnapshotIndex> {
  const source = new Source(stream);
  const accept = treeChecker();
  const files: IndexedFile[] = [];
  let contentBytes = 0;
  while (true) {
    let raw = await source.take(BLOCK);
    if (raw.equals(Buffer.alloc(BLOCK))) {
      if (!(await source.take(TRAILER.length - BLOCK)).equals(Buffer.alloc(TRAILER.length - BLOCK)) || !(await source.ended())) throw new SnapshotError(`The archive has data after its end. ${HELP}`);
      break;
    }
    let path: string | null = null;
    let block = raw;
    if (field(raw, 156, 1) === "x") {
      const size = number(field(raw, 124, 12));
      if (!(size > 0 && size <= 1024)) throw new SnapshotError(`This is not a Vector repository archive. ${HELP}`);
      const record = await source.take(size + padding(size));
      path = /^\d+ path=([^\0\n]+)\n$/.exec(record.subarray(0, size).toString("utf8"))?.[1] ?? null;
      block = await source.take(BLOCK);
      raw = Buffer.concat([raw, record, block]);
    } else {
      const prefix = field(block, 345, 155);
      path = `${prefix ? `${prefix}/` : ""}${field(block, 0, 100)}`;
    }
    const sizeBytes = number(field(block, 124, 12));
    const mode = field(block, 100, 8).slice(-3) as FileMode;
    const entry = { path: path ?? "", mode, sizeBytes };
    // One encoding per entry: whatever the header says must be exactly what this file would have been written as.
    if (!path || !Number.isSafeInteger(sizeBytes) || !["644", "755"].includes(mode) || !raw.equals(entryHeader(entry))) throw new SnapshotError(`This is not a Vector repository archive. ${HELP}`);
    try { accept(path); } catch (error) { throw new SnapshotError((error as Error).message); }
    const offset = source.position;
    const hash = createHash("sha256");
    for await (const part of source.pass(sizeBytes)) hash.update(part);
    if (!(await source.take(padding(sizeBytes))).equals(Buffer.alloc(padding(sizeBytes)))) throw new SnapshotError(`This is not a Vector repository archive. ${HELP}`);
    files.push({ ...entry, sha256: hash.digest("hex"), offset });
    contentBytes += sizeBytes;
  }
  if (!files.length) throw new SnapshotError("The archive has no files.");
  return { treeDigest: treeDigest(files), contentBytes, files };
}
