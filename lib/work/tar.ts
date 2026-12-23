/**
 * The canonical repository archive: one encoding for one file tree. Used unchanged by the server, the CLI and the browser,
 * so this file has no Node-only imports.
 *
 * Entries are regular files in UTF-8 byte order with fixed owner and time, and only the executable bit is kept. A path that
 * plain ustar cannot hold is preceded by one pax record. Because the encoding is fixed, a reader checks an entry by encoding
 * it again and comparing (snapshot.ts): links, devices, sparse files and vendor extensions cannot be expressed.
 */
export type FileMode = "644" | "755";
export interface TreeFile { path: string; mode: FileMode; sizeBytes: number }

export const BLOCK = 512;
export const MAX_TREE_FILES = 20_000;
/** A path inside a repository. An archive entry may be six bytes longer, for the `files/` prefix of a change set. */
export const MAX_PATH_BYTES = 390;
/** Two zero blocks end the archive. */
export const TRAILER = new Uint8Array(2 * BLOCK);
const encoder = new TextEncoder();

/** Orders paths by their UTF-8 bytes, which JavaScript's own string order does not do for every character. */
export function comparePaths(left: string, right: string) {
  const [a, b] = [encoder.encode(left), encoder.encode(right)];
  const shared = Math.min(a.length, b.length);
  for (let index = 0; index < shared; index++) if (a[index] !== b[index]) return a[index] - b[index];
  return a.length - b.length;
}

/** Why a path cannot be part of a tree, or null. The same rule protects extraction on every operating system. */
export function pathProblem(path: string, limit = MAX_PATH_BYTES): string | null {
  if (!path) return "is empty";
  if (encoder.encode(path).length > limit) return `is longer than ${limit} bytes`;
  if (!path.isWellFormed()) return "is not valid Unicode";
  // A colon names a drive or, on NTFS, another stream of a file: `.git::$INDEX_ALLOCATION` is the .git directory.
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029\\:]/.test(path)) return "contains a control character, a colon or a backslash";
  if (path.startsWith("/")) return "is not relative";
  for (const segment of path.split("/")) {
    if (!segment || segment === "." || segment === "..") return "is not in its simplest form";
    if (encoder.encode(segment).length > 255) return "has a name longer than 255 bytes";
    // Names Git and some file systems treat as the repository's own directory.
    // HFS+ ignores the characters removed here when it compares names.
    if (/^(\.git|git~\d+)[. ]*$/i.test(segment.replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, ""))) return "is inside a .git directory";
  }
  return null;
}

export const padding = (size: number) => (BLOCK - size % BLOCK) % BLOCK;

function ustarName(path: string): { name: string; prefix: string } | null {
  if (!/^[\x20-\x7e]+$/.test(path)) return null;
  if (path.length <= 100) return { name: path, prefix: "" };
  // The longest prefix that fits, so that there is one way to split a path.
  for (let at = Math.min(155, path.length - 2); at > 0; at--) {
    if (path[at] === "/" && path.length - at - 1 <= 100) return { name: path.slice(at + 1), prefix: path.slice(0, at) };
  }
  return null;
}

function header(name: string, prefix: string, mode: FileMode, size: number, type: "0" | "x") {
  const block = new Uint8Array(BLOCK);
  const put = (text: string, at: number) => block.set(encoder.encode(text), at);
  const octal = (value: number, width: number) => value.toString(8).padStart(width, "0");
  put(name, 0);
  put(octal(parseInt(mode, 8), 7), 100);
  put(octal(0, 7), 108);
  put(octal(0, 7), 116);
  put(octal(size, 11), 124);
  put(octal(0, 11), 136);
  put("        ", 148);
  put(type, 156);
  put("ustar", 257);
  put("00", 263);
  put(prefix, 345);
  put(`${octal(block.reduce((sum, byte) => sum + byte, 0), 6)}\0 `, 148);
  return block;
}

function concat(...parts: Uint8Array[]) {
  const whole = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) { whole.set(part, at); at += part.length; }
  return whole;
}

/** Everything that precedes a file's content. */
export function entryHeader({ path, mode, sizeBytes }: TreeFile): Uint8Array {
  const plain = ustarName(path);
  if (plain) return header(plain.name, plain.prefix, mode, sizeBytes, "0");
  const rest = encoder.encode(` path=${path}\n`);
  let length = rest.length + 1;
  while (String(length).length + rest.length !== length) length = String(length).length + rest.length;
  const record = concat(encoder.encode(String(length)), rest);
  return concat(header("pax-path", "", "644", record.length, "x"), record, new Uint8Array(padding(record.length)), header("long-path", "", mode, sizeBytes, "0"));
}

/** Total archive size, known before any content is read: uploads declare it. */
export function archiveSize(files: TreeFile[]) {
  return files.reduce((size, file) => size + entryHeader(file).length + file.sizeBytes + padding(file.sizeBytes), TRAILER.length);
}

/** Checks a list of files as a tree and returns it in archive order. */
export function orderedTree<T extends TreeFile>(files: T[]): T[] {
  if (!files.length) throw new Error("There are no files to include.");
  if (files.length > MAX_TREE_FILES) throw new Error(`There are ${files.length} files. A repository snapshot can hold ${MAX_TREE_FILES}.`);
  const sorted = [...files].sort((left, right) => comparePaths(left.path, right.path));
  const check = treeChecker();
  for (const file of sorted) check(file.path);
  return sorted;
}

/** A function that accepts the paths of a tree one at a time, in order, and throws at the first that does not belong. */
export function treeChecker() {
  const directories = new Set<string>();
  const files = new Set<string>();
  let last: string | null = null;
  return (path: string) => {
    const problem = pathProblem(path, MAX_PATH_BYTES + 6);
    if (problem) throw new Error(`The path ${JSON.stringify(path.slice(0, 120))} ${problem}.`);
    if (last !== null && comparePaths(last, path) >= 0) throw new Error(`The path ${JSON.stringify(path)} is repeated or out of order.`);
    last = path;
    for (let at = path.indexOf("/"); at > 0; at = path.indexOf("/", at + 1)) {
      if (files.has(path.slice(0, at))) throw new Error(`${JSON.stringify(path.slice(0, at))} is both a file and a directory.`);
      directories.add(path.slice(0, at));
    }
    if (directories.has(path)) throw new Error(`${JSON.stringify(path)} is both a file and a directory.`);
    files.add(path);
    if (files.size > MAX_TREE_FILES) throw new Error(`A repository snapshot can hold ${MAX_TREE_FILES} files.`);
  };
}

/** Writes the archive of an ordered tree. `content` must yield exactly the declared size of each file. */
export async function* writeArchive<T extends TreeFile>(files: T[], content: (file: T) => AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  for (const file of files) {
    yield entryHeader(file);
    let size = 0;
    for await (const chunk of content(file)) { size += chunk.length; yield chunk; }
    if (size !== file.sizeBytes) throw new Error(`${file.path} changed while it was being read.`);
    if (padding(size)) yield new Uint8Array(padding(size));
  }
  yield TRAILER;
}
