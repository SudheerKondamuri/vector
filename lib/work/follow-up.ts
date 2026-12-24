/**
 * Work that was accepted and paid for becomes the starting point of a new task: its repository as the change set left it, its
 * files and its documents, attached to a new draft. The sponsor then writes that draft like any other.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { MAX_TASK_INPUTS, type AgreementDraft, type ArtifactFormat } from "../competitive/types.ts";
import { transaction } from "../competitive/service.ts";
import { storageLimits } from "../storage/uploads.ts";
import type { ChangeSummary } from "./changes.ts";
import { resultArchive } from "./deliver.ts";
import { buildSnapshot } from "./materials.ts";
import { materialList } from "./records.ts";

type Delivered = { name: string; format: ArtifactFormat | "change-set" | "file"; digest: string; size: number; content: Buffer | null; snapshotId: string | null; change: ChangeSummary | null };

/** The winning submission, only when the recorded payment on the chain is the one that the frozen resolution decided. */
async function acceptedSubmission(client: PoolClient, taskId: string, sponsorId: string) {
  const { rows: [task] } = await client.query<{ draft: AgreementDraft; submissionId: string | null }>(`SELECT t.draft, (SELECT (convert_from(r.content, 'UTF8')::jsonb->>'winner')::uuid
      FROM vector_competitive_resolutions r JOIN vector_competitive_settlement_receipts p ON p.task_id = r.task_id AND p.event = 'paid' AND p.content->>'resolutionHash' = r.digest
      WHERE r.task_id = t.id LIMIT 1) AS "submissionId"
    FROM vector_competitive_tasks t WHERE t.id = $1 AND t.owner_id = $2`, [taskId, sponsorId]);
  if (!task) throw new PilotError(404, "Competitive task not found.");
  if (!task.submissionId) throw new PilotError(409, "A follow-up task starts from work that was accepted and paid. This task has none yet.", undefined, undefined, "not-paid");
  return { ...task, submissionId: task.submissionId };
}

export async function startFollowUp(taskId: string, token: string) {
  const { submissionId, draft, delivered, repository } = await transaction(token, async (client, actor) => {
    const accepted = await acceptedSubmission(client, taskId, actor.id);
    const { rows: delivered } = await client.query<Delivered>(`SELECT name, format, digest, coalesce(object_bytes, octet_length(content))::float8 AS size, content, snapshot_id AS "snapshotId", change
      FROM vector_competitive_artifacts WHERE submission_id = $1 ORDER BY name COLLATE "C"`, [accepted.submissionId]);
    if (delivered.filter(item => item.content).length > MAX_TASK_INPUTS) throw new PilotError(409, `This work has more than ${MAX_TASK_INPUTS} documents, which one task cannot hold. Download it and attach what the new task needs.`);
    const changed = delivered.find(item => item.change);
    const archive = changed && await resultArchive(client, taskId, { snapshotId: changed.snapshotId!, digest: changed.digest, change: changed.change! });
    if (archive && archive.sizeBytes > storageLimits().objectBytes) throw new PilotError(413, "The repository with these changes is larger than a file may be.");
    const original = (await materialList(client, taskId)).find(item => item.repository)?.name;
    return { ...accepted, delivered, repository: changed && archive ? { archive, tree: changed.change!.resultTree,
      // The repository keeps its name, unless a delivered file uses it. The change set's own name is always free.
      name: original && !delivered.some(item => item !== changed && item.name === original) ? original : changed.name } : null };
  });
  const snapshot = repository && (await buildSnapshot(token, async () => ({ content: await repository.archive.open(), source: { kind: "accepted", taskId, submissionId } as const }))).snapshot;
  if (snapshot && snapshot.treeDigest !== repository.tree) throw new Error("The assembled repository is not the accepted one.");
  return transaction(token, async (client, actor) => {
    const id = randomUUID();
    const start: AgreementDraft = { title: `Follow-up: ${draft.title}`.slice(0, 160).trim(), ...(draft.work ? { work: draft.work } : {}) };
    await client.query("INSERT INTO vector_competitive_tasks (id, owner_id, draft) VALUES ($1, $2, $3::jsonb)", [id, actor.id, JSON.stringify(start)]);
    await client.query("INSERT INTO vector_follow_ups (task_id, submission_id) VALUES ($1, $2)", [id, submissionId]);
    if (snapshot) await client.query("INSERT INTO vector_task_materials (id, task_id, kind, name, snapshot_id, size_bytes) VALUES ($1,$2,'repository',$3,$4,$5)", [randomUUID(), id, repository.name, snapshot.id, snapshot.sizeBytes]);
    for (const item of delivered) {
      if (item.content) await client.query("INSERT INTO vector_competitive_inputs (id, task_id, name, format, content) VALUES ($1,$2,$3,$4,$5)", [randomUUID(), id, item.name, item.format, item.content]);
      else if (!item.change) await client.query("INSERT INTO vector_task_materials (id, task_id, kind, name, object_sha256, size_bytes) VALUES ($1,$2,'file',$3,$4,$5)", [randomUUID(), id, item.name, item.digest, item.size]);
    }
    return id;
  });
}
