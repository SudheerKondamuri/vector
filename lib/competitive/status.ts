/**
 * Server-side lifecycle projection for lists and detail views. It reads only stored state (no RPC): the latest
 * confirmed escrow observation, the funding intent and the frozen resolution. Stage timing uses the chain head the
 * worker last recorded, projected to now (`clock: "observed-chain"`), or the database clock when no recent head is
 * recorded (`clock: "server"`); chain-checked views pass the confirmed chain timestamp (`clock: "chain"`).
 */
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { deriveLifecycle, formatAmount, type Decision, type LifecycleInput } from "./lifecycle.ts";
import type { AgreementDraft } from "./types.ts";

export function tokenDisplay(source = process.env.VECTOR_COMPETITIVE_TOKEN_DISPLAY) {
  if (!source) return { symbol: "TEST", decimals: 6 };
  try {
    const value = JSON.parse(source) as { symbol?: unknown; decimals?: unknown };
    if (typeof value.symbol !== "string" || !/^[A-Za-z0-9.$-]{1,12}$/.test(value.symbol) || !Number.isInteger(value.decimals)
      || (value.decimals as number) < 0 || (value.decimals as number) > 36 || Object.keys(value).length !== 2) throw new Error();
    return { symbol: value.symbol, decimals: value.decimals as number };
  } catch { throw new PilotError(503, 'VECTOR_COMPETITIVE_TOKEN_DISPLAY must be {"symbol":"...","decimals":N}.'); }
}

/** SQL: when the outcome announced for a task can be executed (Unix seconds, as text), from the recorded chain events; null without one. */
export const announcedAt = (t: string) => `(SELECT p.content->>'readyAt' FROM vector_competitive_settlement_receipts p WHERE p.task_id = ${t}.id AND p.event = 'proposed'
    AND NOT EXISTS (SELECT FROM vector_competitive_settlement_receipts w WHERE w.task_id = ${t}.id AND w.event = 'attestor-retired' AND (w.block_number, w.event_index) > (p.block_number, p.event_index))
    ORDER BY p.block_number DESC, p.event_index DESC LIMIT 1)`;

/** SQL columns for a task row aliased `t`: escrow status, funding intent, frozen decision and the database clock. */
export const lifecycleColumns = `(SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1) AS "escrowStatus",
  EXISTS (SELECT FROM vector_competitive_funding fx WHERE fx.task_id = t.id) AS "fundingPlanned",
  (SELECT convert_from(r.content, 'UTF8')::jsonb->>'decision' FROM vector_competitive_resolutions r WHERE r.task_id = t.id) AS "resolutionDecision",
  (SELECT (convert_from(mr.content, 'UTF8')::jsonb->'settlement'->>'recoveryHours')::integer FROM vector_competitive_manifests mr WHERE mr.task_id = t.id) AS "recoveryHours",
  ${announcedAt("t")} AS "readyAt",
  extract(epoch FROM statement_timestamp())::bigint::text AS "serverNow",
  (SELECT (c.head_timestamp + floor(extract(epoch FROM statement_timestamp() - c.observed_at)))::bigint::text FROM vector_competitive_chain_clock c
    WHERE c.observed_at > statement_timestamp() - interval '10 minutes' AND c.chain_id = (SELECT (convert_from(mc.content, 'UTF8')::jsonb->'settlement'->>'chainId')::integer
      FROM vector_competitive_manifests mc WHERE mc.task_id = t.id)) AS "observedChainNow"`;

export type LifecycleRow = { state: LifecycleInput["state"]; draft: AgreementDraft; escrowStatus: number | null; fundingPlanned: boolean; resolutionDecision: string | null; serverNow: string;
  /** When the announced outcome can be executed, from the recorded chain events (escrow generation 4); null otherwise. */
  readyAt?: string | null;
  /** The committed settlement profile's recovery period (from escrow generation 3); null otherwise. */
  recoveryHours?: number | null;
  /** The task chain's last recorded head time projected to now; null when none was recorded in the last 10 minutes. */
  observedChainNow?: string | null };

/** A reward as people read it, and exactly. */
export function rewardDisplay(atomic: string) {
  const { symbol, decimals } = tokenDisplay();
  return { atomic, display: formatAmount(atomic, decimals, symbol), symbol, decimals };
}

export function lifecycleOf(row: LifecycleRow, chainNow?: bigint) {
  const draft = row.recoveryHours ? { ...row.draft, recoveryHours: row.recoveryHours } : row.draft;
  const decisions: Decision[] = ["pay", "refund", "unresolved-refund"];
  const lifecycle = deriveLifecycle({ state: row.state, draft, escrowStatus: row.escrowStatus, fundingPlanned: row.fundingPlanned,
    resolution: decisions.includes(row.resolutionDecision as Decision) ? row.resolutionDecision as Decision : null, readyAt: row.readyAt ? BigInt(row.readyAt) : null,
    now: chainNow ?? BigInt(row.observedChainNow ?? row.serverNow),
    clock: chainNow !== undefined ? "chain" : row.observedChainNow ? "observed-chain" : "server" });
  const reward = row.draft.rewardAtomic ? rewardDisplay(row.draft.rewardAtomic) : null;
  return { ...lifecycle, reward };
}

/** The stored state of one task, for `lifecycleOf`. */
export async function lifecycleRow(client: PoolClient, taskId: string): Promise<LifecycleRow> {
  return (await client.query<LifecycleRow>(`SELECT t.state, t.draft, ${lifecycleColumns} FROM vector_competitive_tasks t WHERE t.id = $1`, [taskId])).rows[0];
}

/** Sponsor actions permitted by the lifecycle. The server re-checks each one when it is requested. */
export function sponsorActions(phase: string) {
  return {
    edit: phase === "draft", commit: phase === "draft",
    fund: phase === "awaiting-funding" || phase === "funding-unconfirmed",
    abandon: phase === "awaiting-funding" || phase === "funding-lapsed",
    review: ["sponsor-review", "challenge", "primary-review", "backup-review", "recovery-review", "resolution-overdue", "resolved", "announced", "paid", "refunded", "unresolved-refunded", "timeout-refunded"].includes(phase),
    submissions: !["draft", "awaiting-funding", "funding-unconfirmed", "funding-lapsed", "abandoned"].includes(phase),
  };
}
