/**
 * Every transaction that Vector has recorded for the agreements of one account. This is a read of recorded receipts: it asks no chain and
 * records nothing. Who may see them is the rule of `GET /settlements/:id`.
 */
import { PilotError } from "../platform/errors.ts";
import { contractGeneration } from "./contracts.ts";
import { hasReviewerGrant } from "./identity.ts";
import { transaction } from "./service.ts";
import { rewardDisplay } from "./status.ts";

export interface LedgerEntry {
  taskId: string; title: string; manifestHash: string;
  /** What the account is in the agreement. */
  role: "sponsor" | "reviewer" | "participant";
  /** `funded`, or how it ended: `paid`, `refunded`, `unresolved-refunded`, `timeout-refunded`, `unresolved`. */
  event: string;
  transactionHash: string; blockNumber: string; chainId: number;
  /** When Vector recorded it. The chain has its own time in the block. */
  recordedAt: Date;
}
export type LedgerQuery = { limit: number; offset: number };

export function ledgerQuery(params: URLSearchParams): LedgerQuery {
  const fields: Record<string, string> = {}, limit = Number(params.get("limit") ?? 50), cursor = params.get("cursor"), offset = cursor === null ? 0 : Number(/^o([0-9]{1,6})$/.exec(cursor)?.[1] ?? NaN);
  for (const key of new Set(params.keys())) if (!["limit", "cursor"].includes(key)) fields[key] = "Unknown parameter.";
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) fields.limit = "Use a page size from 1 to 100.";
  if (!Number.isInteger(offset)) fields.cursor = "Use the nextCursor value from a previous page.";
  if (Object.keys(fields).length) throw new PilotError(400, "Check the parameters.", fields);
  return { limit, offset };
}

/**
 * The newest first. After a reorganisation the chain can hold a transaction in another block, and then it is recorded again: here it
 * counts once, in the block that was seen last. An agent credential sees what a participant sees, because it only acts for one.
 */
export function ledger(token: string, human: boolean, { limit, offset }: LedgerQuery) {
  return transaction(token, async (client, actor, accounts) => {
    const { rows } = await client.query<Omit<LedgerEntry, "chainId"> & { rewardAtomic: string; profile: { version: number; chainId: number } }>(`
      SELECT t.id AS "taskId", t.draft->>'title' AS title, m.digest AS "manifestHash", mine.role, p.event, p.tx_hash AS "transactionHash", p.block_number::text AS "blockNumber",
        p.observed_at AS "recordedAt", t.draft->>'rewardAtomic' AS "rewardAtomic", convert_from(m.content, 'UTF8')::jsonb->'settlement' AS profile
      FROM (SELECT DISTINCT ON (id) id, role FROM (
          SELECT id, 'sponsor' AS role, 0 AS rank FROM vector_competitive_tasks WHERE $2 AND owner_id = $1
          UNION ALL SELECT t.id, 'reviewer', 1 FROM vector_competitive_tasks t JOIN vector_competitive_appointments a ON a.task_id = t.id AND a.user_id = $1
            WHERE $3 AND t.owner_id <> $1 AND $1 IN (t.draft->>'primaryReviewerId', t.draft->>'backupReviewerId')
          UNION ALL SELECT DISTINCT task_id, 'participant', 2 FROM vector_competitive_submissions WHERE operator_id = $1) each ORDER BY id, rank) mine
      JOIN vector_competitive_tasks t ON t.id = mine.id AND t.state = 'committed'
      JOIN vector_competitive_manifests m ON m.task_id = t.id
      JOIN LATERAL (SELECT DISTINCT ON (tx_hash, event) event, tx_hash, block_number, event_index, observed_at FROM vector_competitive_settlement_receipts
        WHERE task_id = t.id ORDER BY tx_hash, event, observed_at DESC) p ON true
      ORDER BY p.observed_at DESC, p.block_number DESC, p.event_index DESC, t.id LIMIT $4 OFFSET $5`,
    [actor.id, human, human && hasReviewerGrant(accounts, actor.id), limit + 1, offset]);
    return {
      transactions: rows.slice(0, limit).map(({ profile, rewardAtomic, event, ...entry }) => ({
        ...entry, chainId: profile.chainId, reward: rewardDisplay(rewardAtomic),
        // The contract calls it unresolved. Since generation 2 that is the refund after nobody settled in time.
        event: event === "unresolved" && contractGeneration(profile).generation >= 2 ? "timeout-refunded" : event,
      } satisfies LedgerEntry & { reward: unknown })),
      nextCursor: rows.length > limit ? `o${offset + limit}` : null,
    };
  }, "submissions:read");
}
