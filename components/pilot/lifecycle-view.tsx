"use client";

import { formatInstant, STAGE_LABELS, type ReviewStage } from "@/lib/competitive/lifecycle";

export type LifecycleView = { phase: string; label: string; terminal: boolean; clock: "chain" | "server"; nextDeadline: string | null;
  schedule: { stage: ReviewStage; endsAt: string }[]; funded?: boolean; reward?: { display: string } | null };

/** Renders the server-derived phase. Components never derive a phase themselves. */
export function PhaseBadge({ lifecycle }: { lifecycle?: LifecycleView | null }) {
  if (!lifecycle) return null;
  return <span className={`vp-badge vp-phase vp-phase-${lifecycle.phase}`} data-terminal={lifecycle.terminal || undefined}><span className="vp-badge-dot" />{lifecycle.label}</span>;
}

export function When({ iso }: { iso: string }) {
  return <time dateTime={iso}>{formatInstant(iso)}</time>;
}

export function StageTimeline({ lifecycle, current }: { lifecycle: LifecycleView; current?: string }) {
  if (!lifecycle.schedule.length) return null;
  const active = current ?? ({ open: "submission", "sponsor-review": "sponsor-review", challenge: "challenge", "primary-review": "primary", "backup-review": "backup" } as Record<string, string>)[lifecycle.phase];
  const reached = active ? lifecycle.schedule.findIndex(item => item.stage === active) : lifecycle.terminal || lifecycle.phase === "resolved" || lifecycle.phase === "resolution-overdue" ? lifecycle.schedule.length : -1;
  return <ol className="vp-timeline" aria-label="Committed schedule">
    {lifecycle.schedule.map((item, index) => <li key={item.stage} className={index < reached ? "vp-timeline-done" : index === reached ? "vp-timeline-current" : undefined}
      aria-current={index === reached ? "step" : undefined}><span>{STAGE_LABELS[item.stage]}</span><When iso={item.endsAt} /></li>)}
    <li className="vp-timeline-note">{lifecycle.clock === "chain" ? "Stage measured on confirmed chain time." : "Stage estimated from the server clock; settlement uses chain time."}</li>
  </ol>;
}
