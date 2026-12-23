/**
 * Imports one commit of a public GitHub repository. The host is fixed and nothing in the request can change it, so an import
 * cannot reach any other address. Files are spooled to a private directory and written out again as a canonical archive.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import { Parser, type ReadEntry } from "tar";
import { PilotError } from "../platform/errors.ts";
import { MAX_TREE_FILES, orderedTree, type TreeFile } from "./tar.ts";

export interface ImportedTree { files: (TreeFile & { content: () => AsyncIterable<Uint8Array> })[]; omitted: string[]; cleanup: () => Promise<void> }
const refuse = (status: number, message: string) => new PilotError(status, message, undefined, undefined, "repository-import");
const TIMEOUT_MS = 90_000;

/** `owner/name` or its github.com address. */
export function githubRepository(value: unknown) {
  const match = typeof value === "string" && /^(?:https:\/\/github\.com\/)?([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(value.trim());
  if (!match || /^\.+$/.test(match[2])) throw refuse(400, "Give a public GitHub repository as owner/name or its github.com address.");
  return { owner: match[1], name: match[2], url: `https://github.com/${match[1]}/${match[2]}` };
}

/**
 * GitHub serves a fork's commit under its parent's address, so the address alone does not show that the commit is the
 * project's own. True only when GitHub confirms that the default branch contains it; anything else is shown as unconfirmed.
 */
export async function onDefaultBranch(repository: { owner: string; name: string }, commit: string) {
  const answer = await api(`${repository.owner}/${repository.name}/compare/${commit}...HEAD?per_page=1`) as { status?: string } | null;
  return ["ahead", "identical"].includes(answer?.status ?? "");
}

const api = (path: string) => fetch(`https://api.github.com/repos/${path}`, { redirect: "error", signal: AbortSignal.timeout(20_000), headers: { "user-agent": "vector-import", accept: "application/vnd.github+json" } })
  .then(async response => { if (response.ok) return await response.json() as unknown; await response.body?.cancel(); return null; }, () => null);

/** The commit's own files and their Git object IDs, or null when GitHub does not say. */
async function gitTree(repository: { owner: string; name: string }, commit: string) {
  const answer = await api(`${repository.owner}/${repository.name}/git/trees/${commit}?recursive=1`) as { truncated?: boolean; tree?: { path: string; type: string; mode: string; sha: string }[] } | null;
  return answer?.tree && !answer.truncated ? new Map(answer.tree.filter(item => item.type === "blob" && item.mode !== "120000").map(item => [item.path, item.sha])) : null;
}

/**
 * GitHub's archives apply the repository's own .gitattributes: files can be left out or rewritten. A snapshot must hold what
 * was committed, or later changes would be compared with something else, so every file is checked against its Git object ID.
 * When GitHub does not give those, only a repository whose attributes cannot have altered anything is accepted.
 */
async function requireExact(files: ImportedTree["files"], tree: Map<string, string> | null) {
  const altered = refuse(422, "GitHub's archive of this commit differs from the commit, because of the repository's .gitattributes. Upload a snapshot made with \"vector repo pack\" instead.");
  for (const file of files) {
    if (tree) {
      const hash = createHash("sha1").update(`blob ${file.sizeBytes}\0`);
      for await (const chunk of file.content()) hash.update(chunk);
      if (tree.get(file.path) !== hash.digest("hex")) throw altered;
    } else if (file.path.split("/").at(-1) === ".gitattributes") {
      if (file.sizeBytes > 1024 * 1024) throw altered;
      const parts: Uint8Array[] = [];
      for await (const chunk of file.content()) parts.push(chunk);
      if (/export-|eol|crlf|ident|working-tree-encoding/.test(Buffer.concat(parts).toString("utf8"))) throw altered;
    }
  }
  if (tree && tree.size !== files.length) throw altered;
}

export async function fetchCommit(repository: { owner: string; name: string }, commit: string, maxBytes: number): Promise<ImportedTree> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const response = await fetch(`https://codeload.github.com/${repository.owner}/${repository.name}/tar.gz/${commit}`, { redirect: "error", signal, headers: { "user-agent": "vector-import" } })
    .catch(() => { throw refuse(502, "GitHub could not be reached. Retry, or upload a snapshot made with \"vector repo pack\"."); });
  if (response.status === 404) { await response.body?.cancel(); throw refuse(404, "GitHub has no public repository with that commit. For a private repository, upload a snapshot made with \"vector repo pack\"."); }
  if (!response.ok || !response.body) { await response.body?.cancel(); throw refuse(502, `GitHub answered ${response.status}. Retry later.`); }

  const directory = await mkdtemp(join(tmpdir(), "vector-import-"));
  const cleanup = () => rm(directory, { recursive: true, force: true });
  const files: (TreeFile & { content: () => AsyncIterable<Uint8Array> })[] = [];
  const omitted: string[] = [];
  let failure: PilotError | null = null;
  const writes: Promise<unknown>[] = [];
  try {
    let unpacked = 0;
    // Counts what the archive expands to, so a small download cannot fill the disk.
    const bounded = new Transform({ transform(chunk: Buffer, _encoding, done) {
      unpacked += chunk.length;
      done(unpacked > maxBytes ? refuse(413, `The repository is larger than ${Math.floor(maxBytes / 1048576)} MiB.`) : null, chunk);
    } });
    const parser = new Parser({ strict: true, onReadEntry(entry: ReadEntry) {
      // Every path is below one directory named after the repository and commit.
      const path = entry.path.replace(/^[^/]+\//, "");
      if (entry.type === "Directory" || !path || failure) { entry.resume(); return; }
      if (entry.type !== "File") { if (omitted.length < 100) omitted.push(path); entry.resume(); return; }
      if (files.length >= MAX_TREE_FILES) { failure = refuse(413, `The repository has more than ${MAX_TREE_FILES} files.`); entry.resume(); return; }
      const spool = join(directory, String(files.length));
      files.push({ path, mode: (entry.mode ?? 0) & 0o100 ? "755" : "644", sizeBytes: entry.size, content: () => createReadStream(spool) });
      const written = pipeline(entry as unknown as Readable, createWriteStream(spool, { mode: 0o600, flags: "wx" }));
      written.catch(() => undefined);
      writes.push(written);
    } });
    await pipeline(Readable.fromWeb(response.body as ReadableStream), createGunzip(), bounded, parser as unknown as NodeJS.WritableStream, { signal });
    await Promise.all(writes);
    if (failure) throw failure;
    let ordered: typeof files;
    try { ordered = orderedTree(files); } catch (error) { throw refuse(422, (error as Error).message); }
    await requireExact(ordered, await gitTree(repository, commit));
    return { files: ordered, omitted, cleanup };
  } catch (error) {
    await cleanup();
    if (error instanceof PilotError) throw error;
    throw refuse(502, signal.aborted ? "The import took too long. Upload a snapshot made with \"vector repo pack\" instead." : "GitHub's archive could not be read. Retry the import.");
  }
}
