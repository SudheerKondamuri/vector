/**
 * A change set: how a participant delivers repository work. It holds the full content of every added or modified file and the
 * list of deleted paths, and it names the tree it applies to. It therefore applies exactly or not at all, and the tree it
 * produces has one digest that the sponsor can check after integrating it. A rename is a deletion and an addition.
 *
 * Carried as a canonical archive (tar.ts): `change.json`, then `files/<path>`. No Node-only imports: the CLI, the server and
 * the browser share it.
 */
import { comparePaths, pathProblem, treeChecker, type FileMode } from "./tar.ts";

export interface TreeEntry { path: string; mode: FileMode; sizeBytes: number; sha256: string }
export interface ChangeDocument { version: 1; baseTree: string; deleted: string[] }
export type ChangeKind = "added" | "modified" | "deleted";
export interface ChangedFile { path: string; change: ChangeKind; before: TreeEntry | null; after: TreeEntry | null }
/** What a delivered change set does, recorded when it is accepted. */
export interface ChangeSummary { baseTree: string; resultTree: string; added: number; modified: number; deleted: string[]; fileCount: number }

export const CHANGE_FILE = "change.json";
export const FILES_PREFIX = "files/";
export const MAX_CHANGE_DOCUMENT = 4 * 1024 * 1024;

export class ChangeError extends Error {}

export function changeDocument(baseTree: string, deleted: string[]): string {
  return `${JSON.stringify({ version: 1, baseTree, deleted: [...deleted].sort(comparePaths) } satisfies ChangeDocument)}\n`;
}

export function parseChangeDocument(text: string): ChangeDocument {
  let value: Partial<ChangeDocument>;
  try { value = JSON.parse(text) as Partial<ChangeDocument>; } catch { throw new ChangeError("The change set's change.json is not valid JSON."); }
  if (!value || value.version !== 1 || typeof value.baseTree !== "string" || !Array.isArray(value.deleted) || value.deleted.some(path => typeof path !== "string")
    || text !== changeDocument(value.baseTree, value.deleted)) throw new ChangeError("The change set's change.json is not in the expected form.");
  return value as ChangeDocument;
}

/** What differs between two trees, in path order. */
export function compareTrees(before: TreeEntry[], after: TreeEntry[]): ChangedFile[] {
  const [old, next] = [new Map(before.map(file => [file.path, file])), new Map(after.map(file => [file.path, file]))];
  const changes: ChangedFile[] = [];
  for (const file of after) {
    const prior = old.get(file.path) ?? null;
    if (!prior) changes.push({ path: file.path, change: "added", before: null, after: file });
    else if (prior.sha256 !== file.sha256 || prior.mode !== file.mode) changes.push({ path: file.path, change: "modified", before: prior, after: file });
  }
  for (const file of before) if (!next.has(file.path)) changes.push({ path: file.path, change: "deleted", before: file, after: null });
  return changes.sort((left, right) => comparePaths(left.path, right.path));
}

/**
 * Applies a change set to its base and returns the resulting tree. Refuses one that was made for another tree, deletes a file
 * that is not there, repeats what the base already has, or produces a tree that cannot exist.
 */
export function applyChange(base: TreeEntry[], baseTree: string, document: ChangeDocument, archive: TreeEntry[]) {
  if (document.baseTree !== baseTree) throw new ChangeError("This change set was made for a different version of the repository. Start from the task's own snapshot.");
  const tree = new Map(base.map(file => [file.path, file]));
  const seen = new Set<string>();
  for (const path of document.deleted) {
    if (seen.has(path) || !tree.delete(path)) throw new ChangeError(`The change set deletes ${path}, which the repository does not have.`);
    seen.add(path);
  }
  for (const entry of archive) {
    if (entry.path === CHANGE_FILE) continue;
    const path = entry.path.startsWith(FILES_PREFIX) ? entry.path.slice(FILES_PREFIX.length) : "";
    if (!path || pathProblem(path)) throw new ChangeError(`The change set has an unexpected entry ${entry.path}.`);
    if (seen.has(path)) throw new ChangeError(`The change set both deletes and changes ${path}.`);
    const prior = tree.get(path);
    if (prior && prior.sha256 === entry.sha256 && prior.mode === entry.mode) throw new ChangeError(`The change set includes ${path}, which is unchanged.`);
    tree.set(path, { path, mode: entry.mode, sizeBytes: entry.sizeBytes, sha256: entry.sha256 });
  }
  const result = [...tree.values()].sort((left, right) => comparePaths(left.path, right.path));
  if (!result.length) throw new ChangeError("The change set deletes every file.");
  const check = treeChecker();
  try { for (const file of result) check(file.path); } catch (error) { throw new ChangeError(`The change set does not produce a valid repository: ${(error as Error).message}`); }
  const changes = compareTrees(base, result);
  if (!changes.length) throw new ChangeError("The change set changes nothing.");
  return { tree: result, changes };
}
