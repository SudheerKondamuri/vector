/** Reads file trees from disk or from a Git commit, and writes them as canonical archives (lib/work/tar.ts). */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { CHANGE_FILE, changeDocument, compareTrees, FILES_PREFIX, type ChangedFile, type TreeEntry } from "../lib/work/changes.ts";
import { MAX_TREE_FILES, orderedTree, pathProblem, writeArchive, type FileMode, type TreeFile } from "../lib/work/tar.ts";
import { CliError } from "./errors.ts";

const run = promisify(execFile);
export type SourceFile = TreeFile & { content: () => AsyncIterable<Uint8Array> };
/** `omitted`: links and submodules, which a snapshot cannot hold. `pointers`: Git LFS pointers, whose real content is elsewhere. */
export interface SourceTree { files: SourceFile[]; omitted: string[]; pointers: string[]; close: () => void }

/** Ignores the user's and machine's Git configuration, so that no filter or hook runs on somebody else's files. */
const ISOLATED = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

export async function git(directory: string, args: string[], { isolated = false } = {}): Promise<string> {
  try {
    const { stdout } = await run("git", ["-C", directory, ...args], { maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...(isolated ? ISOLATED : {}) } });
    return stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new CliError("git_unavailable", "This command needs Git. Install it and try again.");
    throw new CliError("git_failed", `git ${args.find(arg => /^[a-z]/.test(arg))} failed: ${String((error as { stderr?: string }).stderr ?? "").trim().split("\n")[0].slice(0, 300) || "unknown error"}`);
  }
}

const entries = (output: string) => output.split("\0").filter(Boolean);
const isPointer = (head: Buffer) => head.subarray(0, 43).toString("latin1") === "version https://git-lfs.github.com/spec/v1\n";

/** Reads blobs from one `git cat-file --batch` process, one after another. */
class Blobs {
  private readonly child;
  private readonly output;
  private rest: Buffer = Buffer.alloc(0);
  constructor(directory: string) {
    this.child = spawn("git", ["-C", directory, "cat-file", "--batch"], { stdio: ["pipe", "pipe", "ignore"] });
    this.child.on("error", () => undefined);
    this.child.stdin.on("error", () => undefined);
    this.output = this.child.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  }
  private async more() {
    const next = await this.output.next();
    if (next.done) throw new CliError("git_failed", "Git stopped while reading the repository.");
    this.rest = this.rest.length ? Buffer.concat([this.rest, next.value]) : next.value;
  }
  async *read(id: string, size: number) {
    this.child.stdin.write(`${id}\n`);
    let end: number;
    while ((end = this.rest.indexOf(10)) < 0) await this.more();
    const line = this.rest.subarray(0, end).toString("latin1");
    if (line !== `${id} blob ${size}`) throw new CliError("git_failed", `Git could not read an object of this commit (${line.slice(0, 80)}).`);
    this.rest = this.rest.subarray(end + 1);
    for (let left = size; left;) {
      if (!this.rest.length) await this.more();
      const part = this.rest.subarray(0, left);
      this.rest = this.rest.subarray(part.length);
      left -= part.length;
      yield part;
    }
    while (!this.rest.length) await this.more();
    this.rest = this.rest.subarray(1);
  }
  close() { this.child.kill(); }
}

/** The files of one commit, exactly as committed: no checkout, no filters. */
export async function commitTree(directory: string, ref: string): Promise<SourceTree & { commit: string; links: string[] }> {
  if (ref.startsWith("-")) throw new CliError("invalid_arguments", "Name a commit, tag or branch.");
  const commit = (await git(directory, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]).catch(error => {
    if ((error as CliError).code === "git_unavailable") throw error;
    throw new CliError("unknown_commit", `${directory} has no commit ${ref}.`);
  })).trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new CliError("git_failed", "Only SHA-1 Git repositories are supported.");
  const blobs = new Blobs(directory);
  const files: (SourceFile & { id: string })[] = [];
  const omitted: string[] = [];
  // Mode, object and path of everything omitted, to prove that a delivery left it alone.
  const links: string[] = [];
  const pointers: string[] = [];
  try {
    for (const entry of entries(await git(directory, ["ls-tree", "-r", "-z", "-l", "--full-tree", commit]))) {
      const [, mode, type, id, size, path] = /^(\d{6}) (\w+) ([0-9a-f]{40}) +(\d+|-)\t([^]+)$/.exec(entry) ?? [];
      if (type !== "blob" || mode === "120000") { omitted.push(path ?? entry); links.push(`${mode} ${id} ${path}`); continue; }
      const sizeBytes = Number(size);
      files.push({ id, path, mode: mode === "100755" ? "755" : "644", sizeBytes, content: () => blobs.read(id, sizeBytes) });
    }
    for (const file of files) if (file.sizeBytes > 100 && file.sizeBytes < 1024) {
      const parts: Uint8Array[] = [];
      for await (const part of file.content()) parts.push(Buffer.from(part));
      if (isPointer(Buffer.concat(parts))) pointers.push(file.path);
    }
    return { commit, files: checked(files), omitted, links, pointers, close: () => blobs.close() };
  } catch (error) { blobs.close(); throw error; }
}

function checked<T extends SourceFile>(files: T[]): T[] {
  const bad = files.map(file => [file.path, pathProblem(file.path)] as const).find(([, problem]) => problem);
  if (bad) throw new CliError("invalid_tree", `The path ${JSON.stringify(bad[0].slice(0, 120))} ${bad[1]}, so it cannot be included.`);
  try { return orderedTree(files); } catch (error) { throw new CliError("invalid_tree", (error as Error).message); }
}

/** The files of a Git working tree as they are now, without what its .gitignore excludes. */
export async function workingTree(directory: string): Promise<SourceTree> {
  const files: SourceFile[] = [];
  const omitted: string[] = [];
  for (const path of new Set(entries(await git(directory, ["ls-files", "-c", "-o", "--exclude-standard", "-z"])))) {
    const location = join(directory, path);
    const stat = await lstat(location).catch(() => null);
    if (!stat) continue;
    if (!stat.isFile()) { omitted.push(path); continue; }
    files.push({ path, mode: stat.mode & 0o100 ? "755" : "644", sizeBytes: stat.size, content: () => createReadStream(location) });
    if (files.length > MAX_TREE_FILES) throw new CliError("invalid_tree", `There are more than ${MAX_TREE_FILES} files. Add build output and dependencies to .gitignore.`);
  }
  return { files: files.length ? checked(files) : [], omitted, pointers: [], close: () => undefined };
}

/** Runs a Git command that reads its input from a stream, optionally with an index of its own. */
function gitInput(directory: string, args: string[], input: AsyncIterable<Uint8Array>, index?: string): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn("git", ["-C", directory, ...args], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...(index ? { GIT_INDEX_FILE: index } : {}) } });
    let [output, problem] = ["", ""];
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { problem = `${problem}${chunk}`.slice(0, 300); });
    child.on("error", () => fail(new CliError("git_unavailable", "This command needs Git. Install it and try again.")));
    child.on("close", code => { if (code === 0) done(output.trim()); else fail(new CliError("git_failed", `git ${args[0]} failed: ${problem.trim().split("\n")[0] || "unknown error"}`)); });
    // Git's own exit status says why it stopped reading.
    pipeline(Readable.from(input), child.stdin).catch(error => { if ((error as NodeJS.ErrnoException).code !== "EPIPE") { child.kill(); fail(error as Error); } });
  });
}

/** Writes a commit whose parent is `commit` with these paths changed or deleted. The working tree, index and branches stay as they are. */
export async function commitChanges(directory: string, commit: string, index: string, changes: { path: string; mode: FileMode; content: () => AsyncIterable<Uint8Array> }[], deleted: string[], message: string) {
  for (const name of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) await git(directory, ["var", name]).catch(error => {
    throw (error as CliError).code !== "git_failed" ? error : new CliError("git_identity",
      'Git does not know whose name to put on the commit. In that repository, run git config user.name "Your Name" and git config user.email you@example.com. Then try again.');
  });
  await gitInput(directory, ["read-tree", commit], Readable.from([]), index);
  const records = deleted.map(path => `0 ${"0".repeat(40)}\t${path}\0`);
  for (const { path, mode, content } of changes) records.push(`100${mode} ${await gitInput(directory, ["hash-object", "-w", "--stdin"], content())}\t${path}\0`);
  await gitInput(directory, ["update-index", "-z", "--index-info"], Readable.from(records.map(record => Buffer.from(record))), index);
  const tree = await gitInput(directory, ["write-tree"], Readable.from([]), index);
  return gitInput(directory, ["commit-tree", tree, "-p", commit, "-m", message], Readable.from([]));
}

async function digest(content: AsyncIterable<Uint8Array>) {
  const hash = createHash("sha256");
  for await (const chunk of content) hash.update(chunk);
  return hash.digest("hex");
}

/** Everything a tree changes compared with its base. */
export async function changesFrom(base: TreeEntry[], tree: SourceTree): Promise<ChangedFile[]> {
  return compareTrees(base, await treeEntries(tree));
}

export async function treeEntries(tree: SourceTree) {
  const list: TreeEntry[] = [];
  for (const { path, mode, sizeBytes, content } of tree.files) list.push({ path, mode, sizeBytes, sha256: await digest(content()) });
  return list;
}

/** Writes an archive to a new private file and measures it. */
export async function spool(path: string, files: SourceFile[]) {
  const hash = createHash("sha256");
  let sizeBytes = 0;
  await pipeline(Readable.from(writeArchive(files, file => file.content())), new Transform({ transform(chunk: Buffer, _encoding, done) { hash.update(chunk); sizeBytes += chunk.length; done(null, chunk); } }),
    createWriteStream(path, { flags: "wx", mode: 0o600 }));
  return { path, sizeBytes, sha256: hash.digest("hex") };
}

/** The change-set archive for `changes`, taking new content from `tree`. */
export function changeArchive(baseTree: string, changes: ChangedFile[], tree: SourceTree): SourceFile[] {
  const document = Buffer.from(changeDocument(baseTree, changes.filter(item => item.change === "deleted").map(item => item.path)));
  const touched = new Set(changes.filter(item => item.after).map(item => item.path));
  return orderedTree([{ path: CHANGE_FILE, mode: "644" as const, sizeBytes: document.length, content: () => Readable.from([document]) },
    ...tree.files.filter(file => touched.has(file.path)).map(file => ({ ...file, path: FILES_PREFIX + file.path }))]);
}
