/**
 * Work context: what a participant works from. A task has at most one repository snapshot, any number of large files and its
 * small text inputs. This module attaches them to drafts and decides who may read them; the committed manifest seals them.
 */
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { object, onlyKeys } from "../platform/request.ts";
import { database } from "../competitive/admission.ts";
import { activeReservation, marketSnapshot, requireOpen } from "../competitive/marketplace.ts";
import { chainTransaction, editableTask, transaction } from "../competitive/service.ts";
import { hasReviewerGrant } from "../competitive/identity.ts";
import { measure, objectStore, PART_BYTES } from "../storage/store.ts";
import { appendPart, beginUpload, completedUpload, completeUpload, storageLimits } from "../storage/uploads.ts";
import { fetchCommit, githubRepository, onDefaultBranch, resolveCommit } from "./github.ts";
import { materialList, type SnapshotSource } from "./records.ts";
import { readSnapshot, SnapshotError } from "./snapshot.ts";
import { insertFiles } from "./deliver.ts";
import { MAX_PATH_BYTES, writeArchive } from "./tar.ts";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const missing = () => new PilotError(404, "Material not found.");
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** The provenance a sponsor states for an uploaded snapshot. It is disclosed as their claim, not checked. */
function statedSource(value: unknown): SnapshotSource {
  if (value === undefined) return { kind: "folder" };
  const raw = object(value);
  onlyKeys(raw, ["kind", "commit", "url", "omitted"]);
  if (raw.kind === "folder") return { kind: "folder" };
  if (raw.kind !== "git" || typeof raw.commit !== "string" || !COMMIT.test(raw.commit)) throw new PilotError(400, "Describe a Git snapshot by its full commit ID.");
  const source: SnapshotSource = { kind: "git", commit: raw.commit };
  if (raw.url !== undefined) {
    const url = typeof raw.url === "string" && raw.url.length <= 300 && URL.canParse(raw.url) ? new URL(raw.url) : null;
    if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new PilotError(400, "The repository address must be a plain https URL without credentials.");
    source.url = url.href;
  }
  if (raw.omitted !== undefined) {
    if (!Array.isArray(raw.omitted) || raw.omitted.length > 100 || raw.omitted.some(path => typeof path !== "string" || path.length > 400)) throw new PilotError(400, "List at most 100 omitted paths.");
    if (raw.omitted.length) source.omitted = raw.omitted as string[];
  }
  return source;
}

const descriptor = `id, tree_digest AS "treeDigest", object_sha256 AS sha256, size_bytes::float8 AS "sizeBytes", file_count AS "fileCount", content_bytes::float8 AS "contentBytes", source`;

/** Turns a completed upload into a snapshot: every file is checked, hashed and indexed before anyone can use it. */
export async function createSnapshot(token: string, body: Record<string, unknown>) {
  onlyKeys(body, ["uploadId", "source", "github"]);
  if (body.github !== undefined) {
    if (body.uploadId !== undefined || body.source !== undefined) throw new PilotError(400, "Give either an upload or a GitHub commit.");
    return importCommit(token, object(body.github));
  }
  return snapshotUpload(token, body.uploadId, statedSource(body.source));
}

async function snapshotUpload(token: string, uploadId: unknown, source: SnapshotSource) {
  const { sha256, sizeBytes } = await transaction(token, (client, actor) => completedUpload(client, uploadId, actor.id), "submissions:write");
  let index;
  try { index = await readSnapshot(await objectStore().read(sha256)); } catch (error) {
    if (error instanceof SnapshotError) throw new PilotError(422, error.message, undefined, undefined, "invalid-snapshot");
    throw new PilotError(503, "File storage did not complete the request. Retry it.", undefined, 2, "storage-unavailable");
  }
  const long = index.files.find(file => Buffer.byteLength(file.path) > MAX_PATH_BYTES);
  if (long) throw new PilotError(422, `The path ${long.path.slice(0, 120)}… is longer than ${MAX_PATH_BYTES} bytes.`, undefined, undefined, "invalid-snapshot");
  return transaction(token, async (client, actor) => {
    await completedUpload(client, uploadId, actor.id);
    const { rows: [snapshot] } = await client.query(`INSERT INTO vector_snapshots (id, owner_id, object_sha256, size_bytes, tree_digest, file_count, content_bytes, source)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING ${descriptor}`, [randomUUID(), actor.id, sha256, sizeBytes, index.treeDigest, index.files.length, index.contentBytes, JSON.stringify(source)]);
    await insertFiles(client, snapshot.id, index.files);
    return { snapshot };
  }, "submissions:write");
}

let building = 0;
/** Makes a snapshot from an archive that Vector itself assembles. It takes the same upload path a client uses, so the same limits and cleanup apply. */
export async function buildSnapshot<T extends { content: AsyncIterable<Uint8Array>; source: SnapshotSource }>(token: string, assemble: () => Promise<T>, done?: (made: T) => Promise<void>) {
  await transaction(token, async () => undefined, "submissions:write");
  if (building >= 2) throw new PilotError(503, "Other repositories are being prepared. Retry shortly.", undefined, 10, "import-busy");
  building++;
  const directory = await mkdtemp(join(tmpdir(), "vector-archive-"));
  let made: T | undefined;
  try {
    made = await assemble();
    const path = join(directory, "archive");
    await pipeline(Readable.from(made.content), createWriteStream(path, { mode: 0o600 }));
    const { sha256, sizeBytes } = await measure(createReadStream(path) as AsyncIterable<Buffer>);
    const upload = await beginUpload(token, { sizeBytes, sha256 });
    const file = await open(path, "r");
    try {
      for (let offset = 0; offset < sizeBytes; offset += PART_BYTES) {
        const size = Math.min(PART_BYTES, sizeBytes - offset);
        await appendPart(upload.id, token, offset, async () => (await file.read(Buffer.alloc(size), 0, size, offset)).buffer);
      }
    } finally { await file.close(); }
    await completeUpload(upload.id, token);
    return await snapshotUpload(token, upload.id, made.source);
  } finally {
    building--;
    if (made) await done?.(made);
    await rm(directory, { recursive: true, force: true });
  }
}

async function importCommit(token: string, value: Record<string, unknown>) {
  onlyKeys(value, ["repository", "commit"]);
  const repository = githubRepository(value.repository);
  if (value.commit !== undefined && typeof value.commit !== "string") throw new PilotError(400, "Name a branch, a tag or a commit.");
  return buildSnapshot(token, async () => {
    const commit = await resolveCommit(repository, value.commit as string || "HEAD");
    const { files, omitted, cleanup } = await fetchCommit(repository, commit, Math.min(storageLimits().objectBytes, 512 * 1024 * 1024));
    const source: SnapshotSource = { kind: "github", url: repository.url, commit, onDefaultBranch: await onDefaultBranch(repository, commit), ...(omitted.length ? { omitted } : {}) };
    return { content: writeArchive(files, file => file.content()), source, cleanup };
  }, ({ cleanup }) => cleanup());
}

export function attachMaterial(taskId: string, revision: number, body: Record<string, unknown>, token: string) {
  onlyKeys(body, ["kind", "name", "snapshotId", "uploadId"]);
  const { kind, name } = body;
  if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/.test(name)) throw new PilotError(400, "Name the material with up to 100 letters, digits, spaces, dots, hyphens or underscores.");
  if (kind !== "repository" && kind !== "file") throw new PilotError(400, "A material is a repository or a file.");
  return transaction(token, async (client, actor) => {
    await editableTask(client, taskId, actor.id, revision);
    const present = await materialList(client, taskId);
    if (present.some(item => item.name === name) || (await client.query("SELECT FROM vector_competitive_inputs WHERE task_id = $1 AND name = $2", [taskId, name])).rowCount) throw new PilotError(409, "Another material already uses this name.");
    if (present.length >= 32) throw new PilotError(409, "A task can have at most 32 materials.");
    if (kind === "repository") {
      if (present.some(item => item.kind === "repository")) throw new PilotError(409, "Remove the attached repository before attaching another.");
      if (typeof body.snapshotId !== "string" || !uuid.test(body.snapshotId) || body.uploadId !== undefined) throw new PilotError(400, "Name the repository snapshot to attach.");
      const { rows: [snapshot] } = await client.query<{ size: number }>(`SELECT size_bytes::float8 AS size FROM vector_snapshots WHERE id = $1 AND owner_id = $2 FOR SHARE`, [body.snapshotId, actor.id]);
      if (!snapshot) throw new PilotError(404, "Repository snapshot not found.");
      await client.query("INSERT INTO vector_task_materials (id, task_id, kind, name, snapshot_id, size_bytes) VALUES ($1,$2,'repository',$3,$4,$5)", [randomUUID(), taskId, name, body.snapshotId, snapshot.size]);
    } else {
      if (body.snapshotId !== undefined) throw new PilotError(400, "A file material comes from an upload.");
      const upload = await completedUpload(client, body.uploadId, actor.id);
      await client.query("INSERT INTO vector_task_materials (id, task_id, kind, name, object_sha256, size_bytes) VALUES ($1,$2,'file',$3,$4,$5)", [randomUUID(), taskId, name, upload.sha256, upload.sizeBytes]);
    }
  });
}

export function detachMaterial(taskId: string, materialId: string, revision: number, token: string) {
  return transaction(token, async (client, actor) => {
    await editableTask(client, taskId, actor.id, revision);
    if (!(await client.query("DELETE FROM vector_task_materials WHERE task_id = $1 AND id = $2", [taskId, materialId])).rowCount) throw missing();
  });
}

/**
 * The one rule for reading a task's materials. In a human session the sponsor always may, and an appointed reviewer with an
 * active grant may once the agreement is committed; an agent credential never carries those roles. A participant who holds or
 * used a reservation may. Anyone else may only while the task is open and its sponsor made the materials open. A refusal looks
 * like an unknown task.
 */
async function reading<T>(taskId: string, token: string, human: boolean, operation: (client: PoolClient) => Promise<T>) {
  const owned = human && await transaction(token, async (client, actor) => {
    const { rowCount } = await client.query("SELECT FROM vector_competitive_tasks WHERE id = $1 AND owner_id = $2", [taskId, actor.id]);
    return rowCount ? { value: await operation(client) } : null;
  }, "tasks:read");
  if (owned) return owned.value;
  return chainTransaction(token, { scope: "tasks:read", taskId, readOnly: true }, async (client, actor, accounts, chain) => {
    const task = await marketSnapshot(client, taskId).catch(() => { throw missing(); });
    const reviewer = human && hasReviewerGrant(accounts, actor.id) && [task.draft.primaryReviewerId, task.draft.backupReviewerId].includes(actor.id);
    if (!reviewer && !(await activeReservation(client, taskId, actor.id))) {
      if (task.draft.work?.access !== "open") throw missing();
      await requireOpen(client, task, chain).catch(error => { throw (error as PilotError).status === 409 ? missing() : error; });
    }
    return operation(client);
  });
}

export function taskMaterials(taskId: string, token: string, human: boolean) {
  return reading(taskId, token, human, async client => ({ materials: await materialList(client, taskId, { inputs: true }) }));
}

export type MaterialRead = { name: string; sizeBytes: number; sha256: string; start: number; end: number; open: () => Promise<Readable> };

/** Resolves a material, or one file of a repository, to a byte range. The caller streams it after the transaction ends. */
export function readMaterial(taskId: string, materialId: string, token: string, human: boolean, options: { path?: string; from?: number } = {}): Promise<MaterialRead> {
  return reading(taskId, token, human, async client => {
    const { rows: [input] } = await client.query<{ name: string; content: Buffer; digest: string }>(`SELECT name, content, digest FROM vector_competitive_inputs WHERE task_id = $1 AND id = $2 AND visibility = 'public'`, [taskId, materialId]);
    const from = options.from ?? 0;
    const range = (size: number) => { if (from > size) throw new PilotError(416, "The requested range starts after the end of the file."); return { start: from, end: size - 1 }; };
    if (input) {
      if (options.path !== undefined) throw missing();
      return { name: input.name, sizeBytes: input.content.length, sha256: input.digest, ...range(input.content.length), open: async () => Readable.from([input.content.subarray(from)]) };
    }
    const { rows: [item] } = await client.query<{ name: string; kind: string; size: number; sha256: string; snapshotId: string | null }>(`SELECT m.name, m.kind, m.size_bytes::float8 AS size,
      coalesce(m.object_sha256, s.object_sha256) AS sha256, m.snapshot_id AS "snapshotId" FROM vector_task_materials m LEFT JOIN vector_snapshots s ON s.id = m.snapshot_id WHERE m.task_id = $1 AND m.id = $2`, [taskId, materialId]);
    if (!item) throw missing();
    if (options.path === undefined) {
      const { start, end } = range(item.size);
      return { name: item.kind === "repository" ? `${item.name}.tar` : item.name, sizeBytes: item.size, sha256: item.sha256, start, end,
        open: async () => start > end ? Readable.from([]) : objectStore().read(item.sha256, { start, end }) };
    }
    if (!item.snapshotId) throw missing();
    const { rows: [file] } = await client.query<{ size: number; sha256: string; offset: number }>(`SELECT size_bytes::float8 AS size, sha256, byte_offset::float8 AS offset
      FROM vector_snapshot_files WHERE snapshot_id = $1 AND path = $2`, [item.snapshotId, options.path]);
    if (!file) throw new PilotError(404, "The repository has no such file.");
    const { start, end } = range(file.size);
    return { name: options.path.split("/").at(-1)!, sizeBytes: file.size, sha256: file.sha256, start, end,
      open: async () => start > end ? Readable.from([]) : objectStore().read(item.sha256, { start: file.offset + start, end: file.offset + end }) };
  });
}

export function repositoryTree(taskId: string, materialId: string, token: string, human: boolean) {
  return reading(taskId, token, human, async client => {
    const { rows: [item] } = await client.query<{ id: string; treeDigest: string }>(`SELECT s.id, s.tree_digest AS "treeDigest" FROM vector_task_materials m JOIN vector_snapshots s ON s.id = m.snapshot_id
      WHERE m.task_id = $1 AND m.id = $2`, [taskId, materialId]);
    if (!item) throw missing();
    const { rows } = await client.query(`SELECT path, mode, size_bytes::float8 AS "sizeBytes", sha256 FROM vector_snapshot_files WHERE snapshot_id = $1 ORDER BY path`, [item.id]);
    return { treeDigest: item.treeDigest, files: rows };
  });
}

