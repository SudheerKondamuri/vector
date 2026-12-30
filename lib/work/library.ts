/**
 * Accepted work across tasks: what a sponsor received and paid for, and what a participant delivered and was paid for. Work
 * counts as accepted when the payment on the chain is the one that the frozen outcome decided.
 */
import { transaction } from "../competitive/service.ts";
import { rewardDisplay } from "../competitive/status.ts";
import type { ArtifactFormat } from "../competitive/types.ts";

const LIMIT = 100;

/** SQL: frozen outcomes `r` with the recorded payment `p` that carried each of them out. */
export const PAID_OUTCOMES = "vector_competitive_resolutions r JOIN vector_competitive_settlement_receipts p ON p.task_id = r.task_id AND p.event = 'paid' AND p.content->>'resolutionHash' = r.digest";

export interface AcceptedWork {
  taskId: string;
  title: string;
  /** The fingerprint of the agreement's text. */
  manifestHash: string;
  /** Whether this account paid for the work or delivered it. */
  role: "sponsor" | "participant";
  submissionId: string;
  /** Who delivered it, for the sponsor. */
  participant: string | null;
  /** When Vector recorded the payment, and its transaction. */
  recordedAt: Date;
  transactionHash: string;
  deliverables: { name: string; format: ArtifactFormat | "change-set" | "file"; sha256: string; sizeBytes: number; change: { added: number; modified: number; deleted: number; resultTree: string } | null }[];
  /** The sponsor's tasks that start from this work. */
  followUps: { taskId: string; title: string }[];
}

/** The newest first. An agent credential reads only what its account delivered, because it acts for participants. */
export function acceptedWork(token: string, human: boolean) {
  return transaction(token, async (client, actor) => {
    const { rows } = await client.query<Omit<AcceptedWork, "role"> & { sponsored: boolean; rewardAtomic: string }>(`
      SELECT t.id AS "taskId", t.draft->>'title' AS title, m.digest AS "manifestHash", t.owner_id = $1 AS sponsored, t.draft->>'rewardAtomic' AS "rewardAtomic", s.id AS "submissionId",
        CASE WHEN t.owner_id = $1 THEN a.name END AS participant, paid."recordedAt", paid."transactionHash",
        (SELECT jsonb_agg(jsonb_build_object('name', w.name, 'format', w.format, 'sha256', w.digest, 'sizeBytes', coalesce(w.object_bytes, octet_length(w.content)),
            'change', CASE WHEN w.change IS NOT NULL THEN jsonb_build_object('added', w.change->'added', 'modified', w.change->'modified', 'deleted', jsonb_array_length(w.change->'deleted'), 'resultTree', w.change->'resultTree') END)
            ORDER BY w.name COLLATE "C") FROM vector_competitive_artifacts w WHERE w.submission_id = s.id) AS deliverables,
        CASE WHEN t.owner_id = $1 THEN (SELECT jsonb_agg(jsonb_build_object('taskId', n.id, 'title', n.draft->>'title') ORDER BY f.created_at)
            FROM vector_follow_ups f JOIN vector_competitive_tasks n ON n.id = f.task_id AND n.state <> 'abandoned' WHERE f.submission_id = s.id) END AS "followUps"
      FROM (SELECT id FROM vector_competitive_tasks WHERE $2 AND owner_id = $1 UNION SELECT task_id FROM vector_competitive_reservations WHERE operator_id = $1 AND state = 'consumed') mine
      JOIN vector_competitive_tasks t ON t.id = mine.id
      JOIN vector_competitive_manifests m ON m.task_id = t.id
      JOIN LATERAL (SELECT (convert_from(r.content, 'UTF8')::jsonb->>'winner')::uuid AS winner, p.observed_at AS "recordedAt", p.tx_hash AS "transactionHash"
        FROM ${PAID_OUTCOMES} WHERE r.task_id = t.id ORDER BY p.block_number DESC LIMIT 1) paid ON true
      JOIN vector_competitive_submissions s ON s.id = paid.winner AND $1 IN (t.owner_id, s.operator_id)
      JOIN vector_accounts a ON a.id = s.operator_id
      ORDER BY paid."recordedAt" DESC, t.id LIMIT ${LIMIT + 1}`, [actor.id, human]);
    return { work: rows.slice(0, LIMIT).map(({ sponsored, rewardAtomic, followUps, ...item }) => ({ ...item, role: sponsored ? "sponsor" : "participant", followUps: followUps ?? [], reward: rewardDisplay(rewardAtomic) } satisfies AcceptedWork & { reward: unknown })),
      /** Whether older work was left out. It is still in the list of tasks. */
      incomplete: rows.length > LIMIT };
  }, "submissions:read");
}
