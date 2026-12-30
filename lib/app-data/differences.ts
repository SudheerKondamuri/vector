/** Two results of the same project next to each other. */
import { artifactUrl, materialUrl, type ChangeView } from "./work.ts";
import type { ListedFile } from "./tree.ts";

type Changed = ChangeView["files"][number];
export const changedFiles = ({ files }: ChangeView): ListedFile[] => files.map(({ path, change, before, after }) => ({ path, change, sizeBytes: (after ?? before)!.sizeBytes }));
/** Where they differ. A file that only one of them changed has its original content in the other. */
export function differences(theirs: ChangeView, mine: ChangeView): ListedFile[] {
  const [left, right] = [theirs, mine].map(view => new Map(view.files.map(file => [file.path, file])));
  return [...new Set([...left.keys(), ...right.keys()])].sort().flatMap(path => {
    const original = (right.get(path) ?? left.get(path))!.before, [before, after] = [left, right].map(changes => changes.has(path) ? changes.get(path)!.after : original);
    if (before?.sha256 === after?.sha256 && before?.mode === after?.mode) return [];
    return [{ path, sizeBytes: (after ?? before)!.sizeBytes, change: !before ? "added" as const : !after ? "deleted" as const : "modified" as const }];
  });
}
/** What a path contains in a result: changed, as in the original, or nothing any more. */
export function sideOf(taskId: string, submissionId: string, name: string, view: ChangeView, path: string, original: Changed["before"]) {
  const changed = view.files.find(file => file.path === path), facts = changed ? changed.after : original;
  return facts && { url: changed ? artifactUrl(submissionId, name, { path }) : materialUrl(taskId, view.repositoryId, path), sizeBytes: facts.sizeBytes, mode: facts.mode };
}
export const originalOf = (taskId: string, view: ChangeView, path: string, original: Changed["before"]) => original && { url: materialUrl(taskId, view.repositoryId, path), sizeBytes: original.sizeBytes, mode: original.mode };
export const beforeOf = (views: (ChangeView | undefined)[], path: string) => views.flatMap(view => view?.files ?? []).find(file => file.path === path)?.before ?? null;
