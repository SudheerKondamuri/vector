"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { marketRequest, useAction } from "./competition-market";
import { When } from "./lifecycle-view";

type Notice = { id: string; taskId: string; taskTitle: string | null; kind: string; message: string; detail: Record<string, unknown> | null; createdAt: string; readAt: string | null };

const destination = (notice: Notice) => notice.kind.startsWith("verification") || ["dispute-opened", "dispute-countered", "dispute-ruled", "review-window-open",
  "review-escalated-backup", "resolution-overdue", "resolution-finalized", "settlement-recorded", "sponsor-review-open", "sponsor-review-overdue", "challenge-window-open"].includes(notice.kind)
  ? `/workspace?view=review&review=${notice.taskId}` : `/workspace?view=competitive&agreement=${notice.taskId}`;

/** Deadline, verification, dispute and settlement notices addressed to this account, newest first. */
export function NotificationsView({ onRead }: { onRead?: () => void }) {
  const [notices, setNotices] = useState<Notice[]>();
  const { error, setError, busy, run } = useAction();
  const load = (signal?: AbortSignal) => marketRequest<{ notifications: Notice[] }>("/notifications", undefined, signal).then(result => setNotices(result.notifications));
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [setError]);
  const unread = notices?.filter(item => !item.readAt) ?? [];
  return <>
    <header className="vp-page-heading"><div><div className="vp-eyebrow">DEADLINES · VERIFICATION · DISPUTES</div><h1>Notifications</h1>
      <p>Each notice is sent once per event. Deadlines are measured on chain time; reminders use the server clock and are advisory.</p></div>
      {unread.length > 0 && <button className="vp-button-secondary" disabled={busy} onClick={() => void run(async () => {
        await marketRequest("/notifications/read", { ids: unread.slice(0, 100).map(item => item.id) });
        await load(); onRead?.();
      })}>Mark {unread.length === 1 ? "1 notice" : `${Math.min(unread.length, 100)} notices`} read</button>}
    </header>
    {error && <p className="vp-error" role="alert">{error}</p>}
    <section className="vp-panel vp-detail-section">
      {!notices ? !error && <p role="status">Loading notifications…</p> : notices.length ? <ul className="vp-record-list vp-notice-list">{notices.map(item => <li key={item.id} data-unread={!item.readAt || undefined}>
        <div><Link href={destination(item)}>{item.taskTitle ?? "Untitled task"}</Link><span>{item.message}</span></div>
        <When iso={item.createdAt} />
        {!item.readAt && <span className="vp-badge vp-phase-open"><span className="vp-badge-dot" />New</span>}
      </li>)}</ul> : <div className="vp-empty-inline"><p>No notifications yet. Deadline reminders, verification results and dispute updates for your tasks will appear here.</p></div>}
    </section>
  </>;
}

/** Unread count for the navigation badge. Failures show no badge rather than an error. */
export function useUnreadCount(refreshKey: unknown) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    marketRequest<{ notifications: Notice[] }>("/notifications?unread=true", undefined, controller.signal)
      .then(result => setCount(result.notifications.length)).catch(() => undefined);
    return () => controller.abort();
  }, [refreshKey]);
  return count;
}
