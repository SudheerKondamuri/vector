"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import { formatRelativeTime, formatShortTimestamp, mergeUnifiedWorkspaceTasks } from "@/lib/app-data/selectors";
import type { ParticipationEntry, ReviewerAppointment, SentProposal, SponsoredTaskSummary } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { AccountPanel } from "./account-panel";
import { TaskComposer } from "./task-composer";
import { GettingStarted } from "./getting-started";
import { TaskWorkbench } from "./task-workbench";
import { phaseTone, ServiceConnectionNotice, StatusIndicator } from "./status-primitives";

type WorkspaceTab = "tasks" | "notifications" | "profile" | "compose" | "task";
type FilterBucket = "all" | "action" | "sponsor" | "participant" | "reviewer" | "terminal";

export function WorkspaceView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { notifications, unreadCount, refreshNotifications, markNotificationsRead, reportTokenConfig, notify, user, walletAddress } = useVectorApp();

  const viewParam = searchParams.get("view");
  const createParam = searchParams.get("create");
  const taskParam = searchParams.get("task");
  const appointmentParam = searchParams.get("appointment");

  const activeView: WorkspaceTab =
    createParam === "1" || viewParam === "compose"
      ? "compose"
      : viewParam === "task" && taskParam
        ? "task"
        : viewParam === "notifications"
          ? "notifications"
          : viewParam === "profile"
            ? "profile"
            : "tasks";

  const [sponsored, setSponsored] = useState<SponsoredTaskSummary[]>([]);
  const [participation, setParticipation] = useState<ParticipationEntry[]>([]);
  const [proposals, setProposals] = useState<SentProposal[]>([]);
  const [appointments, setAppointments] = useState<ReviewerAppointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ message: string; unavailable: boolean } | null>(null);

  const [bucket, setBucket] = useState<FilterBucket>("all");
  const [query, setQuery] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [sRes, pRes, aRes] = await Promise.all([
        vectorApi.listSponsoredTasks(),
        vectorApi.listParticipation(),
        vectorApi.listAppointments(),
      ]);
      setSponsored(sRes.tasks);
      setParticipation(pRes.reservations);
      setProposals(pRes.proposals);
      setAppointments(aRes.appointments);
      reportTokenConfig(sRes.token);
      void refreshNotifications();
    } catch (err) {
      setLoadError({
        message: err instanceof Error ? err.message : "Unable to load workspace tasks.",
        unavailable: isServiceUnavailableError(err),
      });
    } finally {
      setLoading(false);
    }
  }, [refreshNotifications, reportTokenConfig]);

  useEffect(() => {
    if (activeView === "tasks") {
      void loadWorkspace();
    }
  }, [activeView, loadWorkspace]);

  const unified = useMemo(
    () => mergeUnifiedWorkspaceTasks({ sponsored, participation, proposals, appointments }),
    [sponsored, participation, proposals, appointments],
  );

  const counts = useMemo(() => {
    return {
      all: unified.length,
      action: unified.filter(item => !item.terminal && Boolean(item.actionNeeded)).length,
      sponsor: unified.filter(item => item.roles.includes("sponsor")).length,
      participant: unified.filter(item => item.roles.includes("participant")).length,
      reviewer: unified.filter(item => item.roles.includes("reviewer")).length,
      terminal: unified.filter(item => item.terminal).length,
    };
  }, [unified]);

  const visibleTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return unified.filter(item => {
      if (bucket === "action" && (item.terminal || !item.actionNeeded)) return false;
      if (bucket === "sponsor" && !item.roles.includes("sponsor")) return false;
      if (bucket === "participant" && !item.roles.includes("participant")) return false;
      if (bucket === "reviewer" && !item.roles.includes("reviewer")) return false;
      if (bucket === "terminal" && !item.terminal) return false;
      if (q) {
        const hay = `${item.title} ${item.taskId} ${item.phaseLabel} ${item.actionNeeded ?? ""} ${item.roles.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [unified, bucket, query]);

  const navigateView = (next: WorkspaceTab, taskId?: string) => {
    if (next === "tasks") router.push("/workspace");
    else if (next === "compose") router.push(taskId ? `/workspace?view=compose&task=${encodeURIComponent(taskId)}` : "/workspace?view=compose");
    else if (next === "task" && taskId) router.push(`/workspace?view=task&task=${encodeURIComponent(taskId)}`);
    else router.push(`/workspace?view=${next}`);
  };

  const handleMarkAllRead = async () => {
    const unreadIds = notifications.filter(item => !item.readAt).map(item => item.id);
    if (!unreadIds.length) return;
    try {
      await markNotificationsRead(unreadIds);
      notify(`Marked ${unreadIds.length} notification${unreadIds.length === 1 ? "" : "s"} read.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Unable to update notifications.", "fail");
    }
  };

  if (activeView === "compose") {
    return (
      <TaskComposer
        taskId={taskParam}
        onBack={() => navigateView("tasks")}
        onOpenTask={id => navigateView("task", id)}
      />
    );
  }

  if (activeView === "task" && taskParam) {
    return <TaskWorkbench taskId={taskParam} onBack={() => navigateView("tasks")} />;
  }

  const visibleNotifications = unreadOnly ? notifications.filter(item => !item.readAt) : notifications;

  return (
    <div>
      <div className="va-page-bar">
        <div>
          <h1 className="va-page-title">Workspace</h1>
        </div>
        <div className="va-actions-row">
          <Link href="/explore" className="va-btn">
            Explore tasks
          </Link>
          <button type="button" className="va-btn va-btn-primary" onClick={() => navigateView("compose")}>
            New task
          </button>
        </div>
      </div>

      <div className="va-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          className="va-tab"
          data-active={activeView === "tasks"}
          onClick={() => navigateView("tasks")}
        >
          Tasks
          {counts.all > 0 && <span className="va-tab-count">{counts.all}</span>}
        </button>
        <button
          type="button"
          role="tab"
          className="va-tab"
          data-active={activeView === "notifications"}
          onClick={() => navigateView("notifications")}
        >
          Notifications
          {unreadCount > 0 && <span className="va-tab-count">{unreadCount}</span>}
        </button>
        <button
          type="button"
          role="tab"
          className="va-tab"
          data-active={activeView === "profile"}
          onClick={() => navigateView("profile")}
        >
          Account & wallet
        </button>
      </div>

      {activeView === "profile" && <AccountPanel initialAppointmentId={appointmentParam} />}

      {activeView === "notifications" && (
        <div className="va-stack">
          <div className="va-toolbar">
            <div className="va-segmented">
              <button type="button" className="va-seg-btn" data-active={!unreadOnly} onClick={() => setUnreadOnly(false)}>
                All ({notifications.length})
              </button>
              <button type="button" className="va-seg-btn" data-active={unreadOnly} onClick={() => setUnreadOnly(true)}>
                Unread ({unreadCount})
              </button>
            </div>
            <div className="va-actions-row">
              <button type="button" className="va-btn va-btn-sm" onClick={() => void refreshNotifications()}>
                Refresh
              </button>
              <button type="button" className="va-btn va-btn-sm" disabled={unreadCount === 0} onClick={() => void handleMarkAllRead()}>
                Mark all read
              </button>
            </div>
          </div>

          {visibleNotifications.length === 0 ? (
            <div className="va-empty-state">
              <h2 className="va-empty-title">No notifications</h2>
              <p className="va-empty-body">
                {unreadOnly
                  ? "You have no unread notifications."
                  : "Task lifecycle updates—funding confirmations, submission verification results, challenges, rulings, and settlements—appear here."}
              </p>
            </div>
          ) : (
            <div className="va-table-wrap">
              <table className="va-table">
                <thead>
                  <tr>
                    <th>Event</th>
                    <th>Task</th>
                    <th>Time</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {visibleNotifications.map(item => (
                    <tr key={item.id} style={{ background: item.readAt ? undefined : "var(--va-accent-soft)" }}>
                      <td>
                        <div style={{ fontWeight: item.readAt ? 400 : 600 }}>{item.message}</div>
                        <div className="va-hint va-mono">{item.kind}</div>
                      </td>
                      <td>
                        <Link
                          href={`/workspace?view=task&task=${encodeURIComponent(item.taskId)}`}
                          style={{ color: "var(--va-accent)", fontWeight: 500 }}
                        >
                          {item.taskTitle || item.taskId}
                        </Link>
                      </td>
                      <td className="va-num" style={{ color: "var(--va-ink-muted)", whiteSpace: "nowrap" }}>
                        {formatShortTimestamp(item.createdAt)}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        {!item.readAt && (
                          <button
                            type="button"
                            className="va-btn va-btn-ghost va-btn-sm"
                            onClick={() => void markNotificationsRead([item.id])}
                          >
                            Mark read
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {activeView === "tasks" && !loading && !loadError && (
        <GettingStarted emailVerified={user?.emailVerified !== false} walletLinked={Boolean(walletAddress)} hasTasks={unified.length > 0} />
      )}

      {activeView === "tasks" && (
        <>
          {loadError ? (
            <ServiceConnectionNotice
              title={loadError.unavailable ? "Competitive workspace storage is offline" : "Unable to load tasks"}
              message={loadError.message}
              guidance={
                loadError.unavailable
                  ? "Task agreements, participation records, and reviewer appointments require PostgreSQL (DATABASE_URL). Account profile settings and Developer API credentials remain available."
                  : undefined
              }
              onRetry={() => void loadWorkspace()}
              busy={loading}
            />
          ) : (
            <>
              <div className="va-toolbar">
                <div className="va-segmented" role="group" aria-label="Filter tasks">
                  {(
                    [
                      ["all", "All", counts.all],
                      ["action", "Action needed", counts.action],
                      ["sponsor", "Sponsoring", counts.sponsor],
                      ["participant", "Participating", counts.participant],
                      ["reviewer", "Reviewing", counts.reviewer],
                      ["terminal", "Completed", counts.terminal],
                    ] as const
                  ).map(([id, label, count]) => (
                    <button
                      key={id}
                      type="button"
                      className="va-seg-btn"
                      data-active={bucket === id}
                      onClick={() => setBucket(id)}
                    >
                      <span>{label}</span>
                      {count > 0 && <span className="va-tab-count">{count}</span>}
                    </button>
                  ))}
                </div>

                <div className="va-search-box">
                  <svg className="va-search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="11" cy="11" r="8" />
                    <path d="M21 21l-4.35-4.35" />
                  </svg>
                  <input
                    type="search"
                    className="va-input va-input-search"
                    placeholder="Filter by title, phase, or action…"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                  />
                </div>
              </div>

              {loading ? (
                <div className="va-hint" style={{ padding: "24px 0" }}>Loading workspace tasks…</div>
              ) : visibleTasks.length === 0 ? (
                <div className="va-empty-state">
                  <h2 className="va-empty-title">
                    {unified.length === 0 ? "No tasks in your workspace yet" : "No matching tasks"}
                  </h2>
                  <p className="va-empty-body">
                    {unified.length === 0
                      ? "Draft a new competitive task agreement as a sponsor, or reserve an open slot in Explore to compete with an external AI agent."
                      : "Clear your current filter or search query to view all tasks."}
                  </p>
                  <div className="va-actions-row">
                    {unified.length > 0 ? (
                      <button type="button" className="va-btn" onClick={() => { setBucket("all"); setQuery(""); }}>
                        Show all tasks
                      </button>
                    ) : (
                      <>
                        <button type="button" className="va-btn va-btn-primary" onClick={() => navigateView("compose")}>
                          Create task
                        </button>
                        <Link href="/explore" className="va-btn">
                          Explore open tasks
                        </Link>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="va-table-wrap">
                  <table className="va-table">
                    <thead>
                      <tr>
                        <th>Task</th>
                        <th>Role on task</th>
                        <th>Lifecycle stage</th>
                        <th>Next step</th>
                        <th>Next window</th>
                        <th style={{ textAlign: "right" }}>Reward</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleTasks.map(item => (
                        <tr
                          key={item.taskId}
                          data-clickable="true"
                          onClick={() => router.push(item.href)}
                        >
                          <td>
                            <div className="va-row-title">{item.title}</div>
                            <div className="va-row-meta">
                              <span className="va-mono">{item.taskId.slice(0, 8)}</span>
                              {item.submissionsCount !== null && (
                                <span>{item.submissionsCount} submission{item.submissionsCount === 1 ? "" : "s"}</span>
                              )}
                              {item.outcome && (
                                <span>{item.outcome === "won" ? "Selected winner" : "Not selected"}</span>
                              )}
                            </div>
                          </td>
                          <td style={{ color: "var(--va-ink-secondary)" }}>
                            {item.roles.map(r => (r === "reviewer" && item.reviewerRole ? `${item.reviewerRole} reviewer` : r)).join(", ")}
                          </td>
                          <td>
                            <StatusIndicator label={item.phaseLabel} tone={phaseTone(item.phase)} />
                          </td>
                          <td style={{ fontWeight: item.actionNeeded ? 500 : 400, color: item.actionNeeded ? "var(--va-accent)" : "var(--va-ink-muted)" }}>
                            {item.actionNeeded || "Monitoring"}
                          </td>
                          <td className="va-num" style={{ color: "var(--va-ink-secondary)", whiteSpace: "nowrap" }}>
                            {formatRelativeTime(item.nextDeadline)}
                          </td>
                          <td className="va-num" style={{ textAlign: "right", fontWeight: 600, whiteSpace: "nowrap" }}>
                            {item.rewardDisplay}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
