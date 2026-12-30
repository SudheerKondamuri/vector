/** The files of a project as folders. Folders that hold nothing but one other folder read as one line. */
import type { ChangeKind } from "../work/changes.ts";

export interface ListedFile { path: string; sizeBytes: number; change?: ChangeKind }
export interface Folder { name: string; path: string; folders: Folder[]; files: ListedFile[]; /** With everything inside its folders. */ count: number }

/** More than this is searched, not scrolled. */
export const MOST_FILES = 5000;

export function treeOf(files: ListedFile[]): Folder {
  const root: Folder = { name: "", path: "", folders: [], files: [], count: 0 }, known = new Map<string, Folder>([["", root]]);
  for (const file of files) {
    const segments = file.path.split("/");
    let at = root;
    root.count++;
    for (let depth = 1; depth < segments.length; depth++) {
      const path = segments.slice(0, depth).join("/");
      let next = known.get(path);
      if (!next) { next = { name: segments[depth - 1], path, folders: [], files: [], count: 0 }; known.set(path, next); at.folders.push(next); }
      next.count++;
      at = next;
    }
    at.files.push(file);
  }
  return join(root, true);
}

function join(folder: Folder, top = false): Folder {
  let { name } = folder, inner = folder;
  while (!top && inner.folders.length === 1 && !inner.files.length) { inner = inner.folders[0]; name += `/${inner.name}`; }
  return { ...inner, name, folders: inner.folders.map(each => join(each)) };
}

/** The folders above a file, so that it can be seen when the page opens. */
export const above = (path: string) => path.split("/").slice(0, -1).map((_, index, all) => all.slice(0, index + 1).join("/"));
export const findFiles = <File extends { path: string }>(files: File[], wanted: string) => { const text = wanted.trim().toLowerCase(); return text ? files.filter(file => file.path.toLowerCase().includes(text)) : files; };

/** The file that somebody who does not know the project would open first. */
export const firstFile = (files: { path: string }[]) => files.find(file => /^readme(\.(md|txt|rst))?$/i.test(file.path))?.path ?? files.find(file => !file.path.includes("/"))?.path ?? files[0]?.path ?? null;
