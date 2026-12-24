/** Shapes and queries for work context that the agreement code needs. No service imports, so either side may use it. */
import type { PoolClient } from "pg";

export type SnapshotSource = { kind: "folder" } | { kind: "git"; commit: string; url?: string; omitted?: string[] } | { kind: "accepted"; taskId: string; submissionId: string } | { kind: "github"; commit: string; url: string; /** False: not confirmed, and possibly from a fork. */ onDefaultBranch: boolean; omitted?: string[] };

/** What the sponsor says about doing the work. Fixed with the agreement. */
export interface WorkTerms {
  /** `open`: anyone signed in can read the materials while the task is open. `participants`: only after reserving. */
  access: "open" | "participants";
  /** For `participants`: what somebody can judge feasibility from without seeing the materials. */
  summary?: string;
  runtime?: string;
  setup?: string;
  test?: string;
}

export interface Material {
  id: string;
  kind: "repository" | "file" | "document";
  name: string;
  sizeBytes: number;
  sha256: string;
  format?: string;
  repository?: { treeDigest: string; fileCount: number; contentBytes: number; source: SnapshotSource };
}

export async function materialList(client: PoolClient, taskId: string, { inputs = false } = {}): Promise<Material[]> {
  const { rows } = await client.query<Omit<Material, "repository"> & { treeDigest: string | null; fileCount: number; contentBytes: number; source: SnapshotSource }>(`SELECT m.id, m.kind, m.name, m.size_bytes::float8 AS "sizeBytes",
    coalesce(m.object_sha256, s.object_sha256) AS sha256, s.tree_digest AS "treeDigest", s.file_count AS "fileCount", s.content_bytes::float8 AS "contentBytes", s.source
    FROM vector_task_materials m LEFT JOIN vector_snapshots s ON s.id = m.snapshot_id WHERE m.task_id = $1 ORDER BY m.kind DESC, m.name COLLATE "C"`, [taskId]);
  const list: Material[] = rows.map(({ treeDigest, fileCount, contentBytes, source, ...item }) => ({ ...item, ...(treeDigest ? { repository: { treeDigest, fileCount, contentBytes, source } } : {}) }));
  if (inputs) {
    const documents = await client.query<Material>(`SELECT id, 'document' AS kind, name, format, size_bytes AS "sizeBytes", digest AS sha256 FROM vector_competitive_inputs
      WHERE task_id = $1 AND visibility = 'public' ORDER BY name COLLATE "C"`, [taskId]);
    list.push(...documents.rows);
  }
  return list;
}

/** Which of a task's materials are, byte for byte, work that was accepted in an earlier task of the same sponsor. */
export interface Continuation { taskId: string; title: string; manifestHash: string; submissionId: string; materials: { name: string; deliverable: string; sha256?: string; treeDigest?: string }[] }

/** Compares digests, so it stays true whatever was attached, removed or replaced since the draft was made. Hidden inputs are never named. */
export async function continuation(client: PoolClient, taskId: string): Promise<Continuation | null> {
  const { rows: [origin] } = await client.query<Omit<Continuation, "materials">>(`SELECT s.task_id AS "taskId", t.draft->>'title' AS title, m.digest AS "manifestHash", s.id AS "submissionId"
    FROM vector_follow_ups f JOIN vector_competitive_submissions s ON s.id = f.submission_id JOIN vector_competitive_tasks t ON t.id = s.task_id
    JOIN vector_competitive_manifests m ON m.task_id = s.task_id WHERE f.task_id = $1`, [taskId]);
  if (!origin) return null;
  const { rows: delivered } = await client.query<{ name: string; digest: string; tree: string | null }>(`SELECT name, digest, change->>'resultTree' AS tree
    FROM vector_competitive_artifacts WHERE submission_id = $1`, [origin.submissionId]);
  const materials = (await materialList(client, taskId, { inputs: true })).flatMap(item => {
    const same = delivered.find(work => item.repository ? work.tree === item.repository.treeDigest : !work.tree && work.digest === item.sha256);
    return same ? [{ name: item.name, deliverable: same.name, ...(item.repository ? { treeDigest: item.repository.treeDigest } : { sha256: item.sha256 }) }] : [];
  });
  return { ...origin, materials };
}

/** The file types of a repository by size, for a feasibility card that names no path. */
export async function repositoryShape(client: PoolClient, taskId: string) {
  const { rows } = await client.query<{ type: string; files: number; bytes: number }>(`SELECT coalesce(lower(substring(f.path from '\\.([A-Za-z0-9]{1,10})$')), 'other') AS type, count(*)::int AS files, sum(f.size_bytes)::float8 AS bytes
    FROM vector_task_materials m JOIN vector_snapshot_files f ON f.snapshot_id = m.snapshot_id WHERE m.task_id = $1 GROUP BY 1 ORDER BY 3 DESC LIMIT 8`, [taskId]);
  return rows;
}
