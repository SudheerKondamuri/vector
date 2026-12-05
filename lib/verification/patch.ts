/**
 * Strict unified-diff parsing and application against committed files. Pure data transformation: no
 * filesystem access, no fuzz factor and no offset search. Every context and removed line must match exactly.
 */
export interface FilePatch { path: string; create: boolean; remove: boolean; hunks: Hunk[] }
interface Hunk { oldStart: number; oldCount: number; newStart: number; newCount: number; lines: string[] }

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const SAFE_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function target(header: string, prefix: "--- " | "+++ ") {
  const raw = header.slice(prefix.length).split("\t")[0].trim();
  if (raw === "/dev/null") return null;
  const path = raw.replace(/^[ab]\//, "");
  if (!SAFE_PATH.test(path)) throw new Error(`Patch path "${path.slice(0, 120)}" must be a plain committed file name.`);
  return path;
}

export function parsePatch(text: string): FilePatch[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const files: FilePatch[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.startsWith("--- ")) { index++; continue; }
    const next = lines[index + 1];
    if (!next?.startsWith("+++ ")) throw new Error(`Line ${index + 2}: expected a "+++" header.`);
    const before = target(line, "--- ");
    const after = target(next, "+++ ");
    if (!before && !after) throw new Error(`Line ${index + 1}: a patch cannot target /dev/null on both sides.`);
    if (before && after && before !== after) throw new Error(`Line ${index + 1}: renames are not supported.`);
    const file: FilePatch = { path: (after ?? before)!, create: !before, remove: !after, hunks: [] };
    index += 2;
    while (index < lines.length && lines[index].startsWith("@@")) {
      const match = HUNK.exec(lines[index]);
      if (!match) throw new Error(`Line ${index + 1}: malformed hunk header.`);
      const hunk: Hunk = { oldStart: Number(match[1]), oldCount: match[2] === undefined ? 1 : Number(match[2]),
        newStart: Number(match[3]), newCount: match[4] === undefined ? 1 : Number(match[4]), lines: [] };
      index++;
      let oldSeen = 0;
      let newSeen = 0;
      while (index < lines.length && (oldSeen < hunk.oldCount || newSeen < hunk.newCount)) {
        const body = lines[index];
        const kind = body[0];
        if (kind === " ") { oldSeen++; newSeen++; }
        else if (kind === "-") oldSeen++;
        else if (kind === "+") newSeen++;
        else if (body.startsWith("\\")) { index++; continue; }
        else throw new Error(`Line ${index + 1}: unexpected content inside a hunk.`);
        hunk.lines.push(body);
        index++;
      }
      if (oldSeen !== hunk.oldCount || newSeen !== hunk.newCount) throw new Error(`Hunk at line ${index}: line counts do not match its header.`);
      while (lines[index]?.startsWith("\\")) index++;
      file.hunks.push(hunk);
    }
    if (!file.hunks.length) throw new Error(`File ${file.path}: the patch contains no hunks.`);
    if (files.some(item => item.path === file.path)) throw new Error(`File ${file.path} appears twice in the patch.`);
    files.push(file);
  }
  if (!files.length) throw new Error("No file changes were found.");
  return files;
}

/** Applies parsed patches to a map of committed files and returns the new file map plus change counts. */
export function applyPatch(files: Map<string, string>, patches: FilePatch[]) {
  const result = new Map(files);
  let added = 0;
  let removed = 0;
  for (const patch of patches) {
    const original = result.get(patch.path);
    if (patch.create && original !== undefined) throw new Error(`${patch.path} already exists.`);
    if (!patch.create && original === undefined) throw new Error(`${patch.path} is not a committed input file.`);
    const source = original === undefined ? [] : original.replace(/\r\n/g, "\n").split("\n");
    const trailing = original !== undefined && source.at(-1) === "";
    if (trailing) source.pop();
    const output: string[] = [];
    let cursor = 0;
    for (const hunk of patch.hunks) {
      const start = Math.max(hunk.oldStart - 1, 0) + (hunk.oldCount === 0 && hunk.oldStart > 0 ? 1 : 0);
      if (start < cursor) throw new Error(`${patch.path}: hunks overlap or are out of order.`);
      output.push(...source.slice(cursor, start));
      cursor = start;
      for (const line of hunk.lines) {
        const content = line.slice(1);
        if (line[0] === "+") { output.push(content); added++; continue; }
        if (source[cursor] !== content) throw new Error(`${patch.path}: line ${cursor + 1} does not match the patch context.`);
        if (line[0] === " ") output.push(content);
        else removed++;
        cursor++;
      }
    }
    output.push(...source.slice(cursor));
    if (patch.remove) {
      if (output.length) throw new Error(`${patch.path}: a deletion must remove every line.`);
      result.delete(patch.path);
    } else result.set(patch.path, output.join("\n") + (trailing || patch.create ? "\n" : ""));
  }
  return { files: result, added, removed };
}
