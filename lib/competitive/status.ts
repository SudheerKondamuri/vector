/**
 * Server-side lifecycle projection for lists and detail views. It reads only stored state (no RPC): the latest
 * confirmed escrow observation, the funding intent and the frozen resolution. Stage timing uses the database
 * clock and says so (`clock: "server"`); chain-checked views pass the confirmed chain timestamp instead.
 */
import { PilotError } from "../platform/errors.ts";
import { deriveLifecycle, formatAmount, type LifecycleInput } from "./lifecycle.ts";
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

/** SQL columns for a task row aliased `t`: escrow status, funding intent, frozen decision and the database clock. */
export const lifecycleColumns = `(SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1) AS "escrowStatus",
  EXISTS (SELECT FROM vector_competitive_funding fx WHERE fx.task_id = t.id) AS "fundingPlanned",
  (SELECT convert_from(r.content, 'UTF8')::jsonb->>'decision' FROM vector_competitive_resolutions r WHERE r.task_id = t.id) AS "resolutionDecision",
  extract(epoch FROM statement_timestamp())::bigint::text AS "serverNow"`;

export type LifecycleRow = { state: LifecycleInput["state"]; draft: AgreementDraft; escrowStatus: number | null; fundingPlanned: boolean; resolutionDecision: string | null; serverNow: string };

export function lifecycleOf(row: LifecycleRow, chainNow?: bigint) {
  const { symbol, decimals } = tokenDisplay();
  const lifecycle = deriveLifecycle({ state: row.state, draft: row.draft, escrowStatus: row.escrowStatus, fundingPlanned: row.fundingPlanned,
    resolution: row.resolutionDecision === "pay" || row.resolutionDecision === "refund" ? row.resolutionDecision : null,
    now: chainNow ?? BigInt(row.serverNow), clock: chainNow === undefined ? "server" : "chain" });
  const reward = row.draft.rewardAtomic ? { atomic: row.draft.rewardAtomic, display: formatAmount(row.draft.rewardAtomic, decimals, symbol), symbol, decimals } : null;
  return { ...lifecycle, reward };
}

/** Sponsor actions permitted by the lifecycle. The server re-checks each one when it is requested. */
export function sponsorActions(phase: string) {
  return {
    edit: phase === "draft", commit: phase === "draft",
    fund: phase === "awaiting-funding" || phase === "funding-unconfirmed",
    abandon: phase === "awaiting-funding" || phase === "funding-lapsed",
    review: ["sponsor-review", "challenge", "primary-review", "backup-review", "resolution-overdue", "resolved", "paid", "refunded", "escrow-unresolved"].includes(phase),
    submissions: !["draft", "awaiting-funding", "funding-unconfirmed", "funding-lapsed", "abandoned"].includes(phase),
  };
}
