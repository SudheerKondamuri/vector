/**
 * Work context in the browser: reading a task's materials, and sending folders and large files. Archives use the same encoding
 * and rules as the CLI and the server (lib/work), so a folder chosen here gives the same tree digest everywhere.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { CHANGE_FILE, changeDocument, compareTrees, FILES_PREFIX, type ChangedFile, type TreeEntry } from "../work/changes";
import { entryHeader, orderedTree, padding, pathProblem, TRAILER, type FileMode } from "../work/tar";
import type { Material, SnapshotSource } from "../work/records";
import { AWAY, requestJson, unexplained, VectorApiError } from "./client";
import { readPicture } from "./pictures";

const API = "/api/marketplace/v2";
const CHUNK = 4 * 1024 * 1024;
export type Progress = (step: "reading" | "sending", share: number) => void;

export interface RepositoryTree { treeDigest: string; files: TreeEntry[] }
export interface Snapshot { id: string; treeDigest: string; sizeBytes: number; fileCount: number; contentBytes: number; source: SnapshotSource }
type FileFacts = { mode: FileMode; sizeBytes: number; sha256: string };
export interface ChangeView {
  repositoryId: string; baseTree: string; resultTree: string; added: number; modified: number; deleted: string[]; fileCount: number;
  files: { path: string; change: ChangedFile["change"]; before: FileFacts | null; after: FileFacts | null }[];
}

export async function digest(blob: Blob, progress?: (share: number) => void): Promise<string> {
  const hash = sha256.create();
  for (let at = 0; at < blob.size; at += CHUNK) {
    hash.update(new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer()));
    progress?.(Math.min(1, (at + CHUNK) / blob.size));
  }
  return bytesToHex(hash.digest());
}

/** Uploads a blob in parts and returns the finished upload's ID. A part that fails for a passing reason is sent again. */
export async function uploadBlob(blob: Blob, progress?: Progress): Promise<string> {
  const sum = await digest(blob, share => progress?.("reading", share));
  type State = { id: string; offset: number; state: string; partBytes: number };
  const json = (path: string, method: string, body?: object) => requestJson<State>(`${API}/uploads${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  const passing = (error: unknown): error is VectorApiError => error instanceof VectorApiError && ([0, 408, 429, 502, 503, 504].includes(error.status) || ["upload-busy", "upload-offset"].includes(error.code ?? ""));
  const persist = async <T,>(step: () => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try { return await step(); } catch (error) {
        if (attempt >= 6 || !passing(error)) throw error;
        await new Promise(done => setTimeout(done, Math.min(30, error.retryAfter ?? 2 ** (attempt - 1)) * 1000));
      }
    }
  };
  let state = await persist(() => json("", "POST", { sizeBytes: blob.size, sha256: sum }));
  const { id, partBytes } = state;
  try {
    while (state.offset < blob.size) {
      progress?.("sending", state.offset / blob.size);
      state = await persist(async () => {
        const at = state.offset;
        try {
          return await requestJson<State>(`${API}/uploads/${id}`, { method: "PATCH", headers: { "content-type": "application/octet-stream", "upload-offset": String(at) }, body: blob.slice(at, at + partBytes) });
        } catch (error) {
          // The part may have arrived although its answer did not.
          if (passing(error)) { const now = await json(`/${id}`, "GET").catch(() => null); if (now && now.offset > at) return now; }
          throw error;
        }
      });
    }
    await persist(() => json(`/${id}/complete`, "POST", {}));
    progress?.("sending", 1);
    return id;
  } catch (error) {
    // This page cannot continue it later, so it should not keep counting towards the account's open uploads.
    void json(`/${id}`, "DELETE").catch(() => undefined);
    throw error;
  }
}

export interface LocalFile { path: string; mode: FileMode; file: Blob }
/** Directories that hold downloaded or generated files. They are left out unless the task's own repository has them. */
const GENERATED = new Set(["node_modules", ".venv", "venv", "__pycache__", ".next", ".gradle", ".pytest_cache", ".mypy_cache"]);

/** The files of a folder chosen with a directory input, without its name, `.git` and generated directories. */
export function readFolder(chosen: Iterable<File>, base: TreeEntry[] = []): { files: LocalFile[]; skipped: string[] } {
  const original = new Map(base.map(file => [file.path, file]));
  const known = new Set(base.flatMap(file => file.path.split("/").slice(0, -1)));
  const files: LocalFile[] = [];
  const skipped = new Set<string>();
  for (const file of chosen) {
    const path = (file.webkitRelativePath || file.name).split("/").slice(file.webkitRelativePath ? 1 : 0).join("/").normalize("NFC");
    const segments = path.split("/");
    if (segments[0] === ".git") continue;
    const generated = segments.slice(0, -1).find(segment => GENERATED.has(segment) && !known.has(segment));
    if (generated) { skipped.add(`${generated}/`); continue; }
    if (segments.at(-1) === ".DS_Store" && !original.has(path)) continue;
    const problem = pathProblem(path);
    if (problem) throw new Error(`The path ${path} ${problem}, so this folder cannot be used.`);
    // A browser cannot see the executable bit: a file keeps the one it had.
    files.push({ path, mode: original.get(path)?.mode ?? "644", file });
  }
  return { files, skipped: [...skipped] };
}

/** The canonical archive of these files. The blob refers to them, so nothing is read into memory here. */
export function archiveBlob(files: LocalFile[]): Blob {
  const parts: BlobPart[] = [];
  const add = (bytes: Uint8Array) => parts.push(bytes as Uint8Array<ArrayBuffer>);
  for (const file of orderedTree(files.map(item => ({ ...item, sizeBytes: item.file.size })))) {
    add(entryHeader(file));
    parts.push(file.file);
    add(new Uint8Array(padding(file.sizeBytes)));
  }
  add(TRAILER);
  return new Blob(parts);
}

export async function changesInFolder(base: TreeEntry[], files: LocalFile[], progress?: (share: number) => void): Promise<ChangedFile[]> {
  const after: TreeEntry[] = [];
  for (const { path, mode, file } of files) {
    after.push({ path, mode, sizeBytes: file.size, sha256: await digest(file) });
    progress?.(after.length / files.length);
  }
  return compareTrees(base, after);
}

export function changeSetBlob(baseTree: string, changes: ChangedFile[], files: LocalFile[]): Blob {
  const touched = new Set(changes.filter(item => item.after).map(item => item.path));
  const document = new Blob([changeDocument(baseTree, changes.filter(item => item.change === "deleted").map(item => item.path))]);
  return archiveBlob([{ path: CHANGE_FILE, mode: "644", file: document }, ...files.filter(file => touched.has(file.path)).map(file => ({ ...file, path: FILES_PREFIX + file.path }))]);
}

const part = encodeURIComponent;
export const materialUrl = (taskId: string, materialId: string, path?: string) => `${API}/materials/${part(taskId)}/${part(materialId)}${path === undefined ? "" : `?path=${part(path)}`}`;
export const artifactUrl = (submissionId: string, name: string, query?: { path: string } | { view: "repository" }) =>
  `${API}/submissions/${part(submissionId)}/artifacts/${part(name)}${!query ? "" : "path" in query ? `?path=${part(query.path)}` : "?view=repository"}`;

export const workApi = {
  materials: (taskId: string) => requestJson<{ materials: Material[] }>(`${API}/materials/${part(taskId)}`),
  tree: (taskId: string, materialId: string) => requestJson<RepositoryTree>(`${materialUrl(taskId, materialId)}/tree`),
  changes: (submissionId: string, name: string) => requestJson<ChangeView>(`${artifactUrl(submissionId, name)}?view=changes`),
  importGithub: (repository: string, commit: string) => requestJson<{ snapshot: Snapshot }>(`${API}/snapshots`, { method: "POST", body: JSON.stringify({ github: { repository, ...(commit ? { commit } : {}) } }) }),
  snapshot: (uploadId: string) => requestJson<{ snapshot: Snapshot }>(`${API}/snapshots`, { method: "POST", body: JSON.stringify({ uploadId, source: { kind: "folder" } }) }),
};

/** The bytes of a file, or why it is not shown. */
const away = (): never => { throw new VectorApiError(0, AWAY); };
async function readBytes(url: string, sizeBytes: number, limit: number): Promise<Uint8Array<ArrayBuffer> | { reason: string }> {
  if (sizeBytes > limit) return { reason: `This file is ${formatBytes(sizeBytes)}, too large to show here. Download it instead.` };
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store" }).catch(away);
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: string } | null;
    throw new VectorApiError(response.status, payload?.error ?? unexplained(response.status));
  }
  return new Uint8Array(await response.arrayBuffer().catch(away));
}

/** A picture to show, or why it is not shown. */
export async function loadPicture(url: string, sizeBytes: number): Promise<{ picture: Blob; width: number; height: number } | { reason: string }> {
  const bytes = await readBytes(url, sizeBytes, 20 * 1024 * 1024);
  if ("reason" in bytes) return bytes;
  const found = readPicture(bytes);
  return "reason" in found ? found : { picture: new Blob([bytes], { type: found.type }), width: found.width, height: found.height };
}

/** A file as text, or why it is not shown. */
export async function readText(url: string, sizeBytes: number): Promise<{ text: string } | { reason: string }> {
  const bytes = await readBytes(url, sizeBytes, 512 * 1024);
  if ("reason" in bytes) return bytes;
  if (bytes.includes(0)) return { reason: "This is a binary file. Download it to open it." };
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }; } catch { return { reason: "This file is not UTF-8 text. Download it to open it." }; }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} byte${bytes === 1 ? "" : "s"}`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < 2) { value /= 1024; unit++; }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}
