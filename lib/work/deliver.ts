/** Deliverables that are too large or too structured for inline text: change sets and files, delivered through uploads. */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { Readable } from "node:stream";
import { PilotError } from "../platform/errors.ts";
import { object, onlyKeys } from "../platform/request.ts";
import type { AgreementDraft } from "../competitive/types.ts";
import { objectStore } from "../storage/store.ts";
import { completedUpload } from "../storage/uploads.ts";
import { applyChange, ChangeError, CHANGE_FILE, compareTrees, FILES_PREFIX, MAX_CHANGE_DOCUMENT, parseChangeDocument, type ChangeSummary, type TreeEntry } from "./changes.ts";
import { archiveContents, readSnapshot, SnapshotError, treeDigest, type SnapshotIndex } from "./snapshot.ts";
import { archiveSize, comparePaths, writeArchive } from "./tar.ts";

export { LARGE_FORMATS, isLarge } from "./formats.ts";

/** What a change set does, sealed with the submission. `resultTree` is what the sponsor's repository must become. */
export interface LargeArtifact { name: string; format: "change-set" | "file"; uploadId: string; sha256: string; sizeBytes: number; index?: SnapshotIndex; change?: ChangeSummary; source: Record<string, string> | null }

const refused = (message: string) => new PilotError(422, message, undefined, undefined, "invalid-change-set");

export async function readText(stream: Readable, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += (chunk as Buffer).length;
    if (size > limit) { stream.destroy(); throw new Error("The file is too large."); }
    chunks.push(chunk as Buffer);
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
}

export function deliverySource(value: unknown): Record<string, string> | null {
  if (value === undefined) return null;
  const raw = object(value);
  onlyKeys(raw, ["pullRequest", "commit"]);
  if (raw.pullRequest !== undefined && (typeof raw.pullRequest !== "string" || !/^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}\/pull\/[1-9]\d{0,9}$/.test(raw.pullRequest))) throw new PilotError(400, "Give the pull request as https://github.com/OWNER/NAME/pull/NUMBER.");
  if (typeof raw.commit !== "string" || !/^[0-9a-f]{40}$/.test(raw.commit)) throw new PilotError(400, "Give the full commit ID the work came from.");
  return raw as Record<string, string>;
}

/** The base tree of a task's repository. */
export async function baseTree(client: PoolClient, taskId: string) {
  const { rows: [snapshot] } = await client.query<{ id: string; digest: string; sha256: string; materialId: string }>(`SELECT s.id, s.tree_digest AS digest, s.object_sha256 AS sha256, m.id AS "materialId"
    FROM vector_task_materials m JOIN vector_snapshots s ON s.id = m.snapshot_id WHERE m.task_id = $1`, [taskId]);
  if (!snapshot) return null;
  return { ...snapshot, files: await snapshotFiles(client, snapshot.id) };
}

export async function snapshotFiles(client: PoolClient, snapshotId: string) {
  return (await client.query<TreeEntry & { offset: number }>(`SELECT path, mode, size_bytes::float8 AS "sizeBytes", sha256, byte_offset::float8 AS offset FROM vector_snapshot_files WHERE snapshot_id = $1 ORDER BY byte_offset`, [snapshotId])).rows;
}

/** Reads and checks an uploaded change set against the base. No database connection is held. */
export async function inspectChange(sha256: string, base: { digest: string; files: TreeEntry[] }): Promise<{ index: SnapshotIndex; change: ChangeSummary }> {
  const store = objectStore();
  try {
    const index = await readSnapshot(await store.read(sha256));
    const document = index.files.find(file => file.path === CHANGE_FILE);
    if (!document || document.sizeBytes > MAX_CHANGE_DOCUMENT || !document.sizeBytes) throw new ChangeError("The archive is not a change set. Create it with \"vector work submit\".");
    const text = await readText(await store.read(sha256, { start: document.offset, end: document.offset + document.sizeBytes - 1 }), MAX_CHANGE_DOCUMENT);
    const { tree, changes } = applyChange(base.files, base.digest, parseChangeDocument(text), index.files);
    return { index, change: { baseTree: base.digest, resultTree: treeDigest(tree), added: changes.filter(item => item.change === "added").length, modified: changes.filter(item => item.change === "modified").length,
      deleted: changes.filter(item => item.change === "deleted").map(item => item.path), fileCount: tree.length } };
  } catch (error) {
    if (error instanceof ChangeError || error instanceof SnapshotError) throw refused(error.message);
    if (error instanceof TypeError) throw refused("The change set's change.json is not UTF-8 text.");
    console.error("[storage]", (error as Error).message);
    throw new PilotError(503, "File storage did not complete the request. Retry it.", undefined, 2, "storage-unavailable");
  }
}

/** Records one checked large artifact inside the submission's transaction. */
export async function storeLarge(client: PoolClient, submissionId: string, operatorId: string, artifact: LargeArtifact) {
  const upload = await completedUpload(client, artifact.uploadId, operatorId);
  if (upload.sha256 !== artifact.sha256) throw new PilotError(409, "The upload changed. Submit again.");
  let snapshotId: string | null = null;
  if (artifact.index) {
    snapshotId = randomUUID();
    const { files, treeDigest: tree, contentBytes } = artifact.index;
    await client.query(`INSERT INTO vector_snapshots (id, owner_id, object_sha256, size_bytes, tree_digest, file_count, content_bytes, source) VALUES ($1,$2,$3,$4,$5,$6,$7,'{"kind":"change-set"}')`,
      [snapshotId, operatorId, artifact.sha256, artifact.sizeBytes, tree, files.length, contentBytes]);
    await insertFiles(client, snapshotId, files);
  }
  await client.query(`INSERT INTO vector_competitive_artifacts (submission_id, name, format, object_sha256, object_bytes, snapshot_id, change, source) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)`,
    [submissionId, artifact.name, artifact.format, artifact.sha256, artifact.sizeBytes, snapshotId, artifact.change ? JSON.stringify(artifact.change) : null, artifact.source ? JSON.stringify(artifact.source) : null]);
}

export async function insertFiles(client: PoolClient, snapshotId: string, files: SnapshotIndex["files"]) {
  await client.query(`INSERT INTO vector_snapshot_files (snapshot_id, path, mode, size_bytes, sha256, byte_offset)
    SELECT $1, * FROM unnest($2::text[], $3::text[], $4::bigint[], $5::text[], $6::bigint[])`,
  [snapshotId, files.map(file => file.path), files.map(file => file.mode), files.map(file => file.sizeBytes), files.map(file => file.sha256), files.map(file => file.offset)]);
}

/** The task's repository with a change set applied, as one archive. Both archives are read once, side by side. */
export async function resultArchive(client: PoolClient, taskId: string, artifact: { snapshotId: string; digest: string; change: ChangeSummary }) {
  const base = await baseTree(client, taskId);
  if (!base) throw new PilotError(404, "The task has no repository.");
  const changed = (await snapshotFiles(client, artifact.snapshotId)).filter(file => file.path.startsWith(FILES_PREFIX));
  const replaced = new Set([...artifact.change.deleted, ...changed.map(file => file.path.slice(FILES_PREFIX.length))]);
  const kept = base.files.filter(file => !replaced.has(file.path));
  const tree = [...kept.map(file => ({ ...file, from: "base" as const })), ...changed.map(file => ({ ...file, path: file.path.slice(FILES_PREFIX.length), from: "change" as const }))].sort((left, right) => comparePaths(left.path, right.path));
  if (treeDigest(tree) !== artifact.change.resultTree) throw new Error("The stored change set does not produce its recorded tree.");
  const store = objectStore();
  return { sizeBytes: archiveSize(tree), original: base.files.map(file => file.path), growth: archiveSize(tree) - archiveSize(base.files), open: async () => {
    const keep = new Set(kept.map(file => file.path));
    const opened: Readable[] = [];
    const close = () => { for (const stream of opened) stream.destroy(); };
    const read = async (sha256: string) => {
      const stream = await store.read(sha256);
      // Reading it reports the failure; until then an unheard error event would end the process.
      stream.on("error", () => undefined);
      opened.push(stream);
      return stream;
    };
    try {
      const sources = { base: kept.length ? archiveContents(await read(base.sha256), base.files, file => keep.has(file.path)) : null, change: archiveContents(await read(artifact.digest), changed, () => true) };
      const archive = Readable.from(writeArchive(tree, async function* (file) { yield* (await sources[file.from]!.next()).value!.content; }));
      // Also when the caller stops before the first byte.
      return archive.on("close", close);
    } catch (error) { close(); throw error; }
  } };
}

/** The files a stored change set touches, with their state before and after. */
export async function changedFiles(client: PoolClient, taskId: string, snapshotId: string, change: ChangeSummary) {
  const base = await baseTree(client, taskId);
  if (!base) throw new PilotError(404, "The task has no repository.");
  const removed = new Set(change.deleted);
  const after = new Map(base.files.filter(file => !removed.has(file.path)).map(file => [file.path, file as TreeEntry]));
  for (const file of await snapshotFiles(client, snapshotId)) if (file.path.startsWith(FILES_PREFIX)) after.set(file.path.slice(FILES_PREFIX.length), { path: file.path.slice(FILES_PREFIX.length), mode: file.mode, sizeBytes: file.sizeBytes, sha256: file.sha256 });
  const view = (file: TreeEntry | null) => file && { mode: file.mode, sizeBytes: file.sizeBytes, sha256: file.sha256 };
  return { repositoryId: base.materialId, ...change, files: compareTrees(base.files, [...after.values()]).map(item => ({ path: item.path, change: item.change, before: view(item.before), after: view(item.after) })) };
}

/** Commit-time rules for these formats. Returns what is wrong, or null. */
export function deliverableProblem(deliverables: NonNullable<AgreementDraft["deliverables"]>, hasRepository: boolean) {
  const sets = deliverables.filter(item => item.format === "change-set");
  if (sets.length > 1) return "A task can ask for one set of repository changes.";
  if (sets.length && !hasRepository) return "Repository changes need a repository. Attach one, or ask for another kind of deliverable.";
  return null;
}
