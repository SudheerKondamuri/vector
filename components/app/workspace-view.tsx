"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import { formatRelativeTime, formatShortTimestamp, mergeUnifiedWorkspaceTasks } from "@/lib/app-data/selectors";
import type { Inbox, ParticipationEntry, ReviewerAppointment, SentProposal, SponsoredTaskSummary } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { AcceptedWorkList } from "./accepted-work";
import { AccountPanel } from "./account-panel";
import { AdministrationPanel } from "./administration-panel";
import { TaskComposer } from "./task-composer";
import { GettingStarted } from "./getting-started";
import { RestoreNotice, WaitingList } from "./waiting-list";
import { TaskWorkbench } from "./task-workbench";
import { phaseTone, ServiceConnectionNotice, StatusIndicator, Tabs } from "./status-primitives";

type WorkspaceTab = "tasks" | "accepted" | "notifications" | "profile" | "administration" | "compose" | "task";
type FilterBucket = "all" | "sponsor" | "participant" | "reviewer" | "terminal";

export function WorkspaceView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { notifications, unreadCount, refreshNotifications, markNotificationsRead, reportTokenConfig, notify, user, wallet, walletAddress } = useVectorApp();

  const viewParam = searchParams.get("view");
  const createParam = searchParams.get("create");
  // Links from before the task page asked the reviewer: `?view=profile&appointment=ID`.
  const appointment = searchParams.get("appointment");
  const taskParam = searchParams.get("task") ?? appointment;

  const activeView: WorkspaceTab =
    createParam === "1" || viewParam === "compose"
      ? "compose"
      : (viewParam === "task" || appointment) && taskParam
        ? "task"
        : viewParam === "notifications" || viewParam === "accepted"
          ? viewParam
          : viewParam === "profile"
            ? "profile"
            : viewParam === "administration" && user?.isAdmin
              ? "administration"
              : "tasks";

  const [sponsored, setSponsored] = useState<SponsoredTaskSummary[]>([]);
  const [participation, setParticipation] = useState<ParticipationEntry[]>([]);
  const [proposals, setProposals] = useState<SentProposal[]>([]);
  const [appointments, setAppointments] = useState<ReviewerAppointment[]>([]);
  const [waiting, setWaiting] = useState<Inbox>({ items: [], incomplete: false, restored: null });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ message: string; unavailable: boolean } | null>(null);

  const [bucket, setBucket] = useState<FilterBucket>("all");
  const [query, setQuery] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  /** What needs an administrator, as the number on their tab. */
  const [problems, setProblems] = useState(0);
  const administers = Boolean(user?.isAdmin) && activeView !== "administration";
  useEffect(() => {
    if (administers) void vectorApi.operations().then(({ parts }) => setProblems(parts.filter(part => part.state === "attention").length), () => undefined);
  }, [administers]);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [sRes, pRes, aRes, inbox] = await Promise.all([
        vectorApi.listSponsoredTasks(),
        vectorApi.listParticipation(),
        vectorApi.listAppointments(),
        vectorApi.listInbox(),
      ]);
      setSponsored(sRes.tasks);
      setParticipation(pRes.reservations);
      setProposals(pRes.proposals);
      setAppointments(aRes.appointments);
      setWaiting(inbox);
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
      sponsor: unified.filter(item => item.roles.includes("sponsor")).length,
      participant: unified.filter(item => item.roles.includes("participant")).length,
      reviewer: unified.filter(item => item.roles.includes("reviewer")).length,
      terminal: unified.filter(item => item.terminal).length,
    };
  }, [unified]);

  const visibleTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return unified.filter(item => {
      if (bucket === "sponsor" && !item.roles.includes("sponsor")) return false;
      if (bucket === "participant" && !item.roles.includes("participant")) return false;
      if (bucket === "reviewer" && !item.roles.includes("reviewer")) return false;
      if (bucket === "terminal" && !item.terminal) return false;
      if (q) {
        const hay = `${item.title} ${item.taskId} ${item.phaseLabel} ${item.roles.join(" ")}`.toLowerCase();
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
        at={searchParams.get("step")}
        onBack={() => navigateView("tasks")}
      />
    );
  }

  if (activeView === "task" && taskParam) {
    return <TaskWorkbench key={`${taskParam} ${searchParams.get("tab")}`} taskId={taskParam} open={searchParams.get("tab")} onBack={() => navigateView("tasks")} />;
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

      <Tabs label="Your workspace" active={activeView} onOpen={navigateView} tabs={[
        { id: "tasks", name: "Tasks", count: counts.all || undefined },
        { id: "accepted", name: "Accepted work" },
        { id: "notifications", name: "Notifications", count: unreadCount || undefined },
        { id: "profile", name: "Account & wallet" },
        ...(user?.isAdmin ? [{ id: "administration" as const, name: "Administration", count: problems || undefined, attention: true }] : []),
      ]} />

      {activeView === "accepted" && <AcceptedWorkList />}
      {activeView === "profile" && <AccountPanel />}
      {activeView === "administration" && <AdministrationPanel onCount={setProblems} />}

      {activeView === "notifications" && (
        <div className="va-stack">
          <div className="va-toolbar">
            <div className="va-segmented">
              <button type="button" className="va-seg-btn" data-active={!unreadOnly} aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>
                All ({notifications.length})
              </button>
              <button type="button" className="va-seg-btn" data-active={unreadOnly} aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>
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
        <>
        {wallet?.change && (
          <div className="va-callout" data-tone="warn" style={{ marginBottom: 16 }}>
            <div>
              <div className="va-callout-title">Your wallet is being replaced</div>
              New agreements wait until {formatShortTimestamp(wallet.change.effectiveAt)}. <Link href="/workspace?view=profile" className="va-link">See the change, or cancel it</Link>
            </div>
          </div>
        )}
        <GettingStarted walletLinked={Boolean(walletAddress)} hasTasks={unified.length > 0} />
        </>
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
              {!loading && <RestoreNotice restored={waiting.restored} />}
              {!loading && <WaitingList items={waiting.items} incomplete={waiting.incomplete} />}
              {(loading || unified.length > 0) && <div className="va-toolbar">
                <div className="va-segmented" role="group" aria-label="Filter tasks">
                  {(
                    [
                      ["all", "All", counts.all],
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
                      aria-pressed={bucket === id}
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
                    placeholder="Filter by title or stage…"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                  />
                </div>
              </div>}

              {loading ? (
                <div className="va-hint" style={{ padding: "24px 0" }}>Loading workspace tasks…</div>
              ) : visibleTasks.length === 0 ? (
                <div className="va-empty-state">
                  <h2 className="va-empty-title">
                    {unified.length === 0 ? "No tasks yet" : "No matching tasks"}
                  </h2>
                  <p className="va-empty-body">
                    {unified.length === 0
                      ? "The tasks that you sponsor, take part in or review appear here."
                      : "Clear your current filter or search query to view all tasks."}
                  </p>
                  {unified.length > 0 && (
                    <div className="va-actions-row">
                      <button type="button" className="va-btn" onClick={() => { setBucket("all"); setQuery(""); }}>
                        Show all tasks
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="va-table-wrap">
                  <table className="va-table va-table-stack">
                    <thead>
                      <tr>
                        <th>Task</th>
                        <th>Role on task</th>
                        <th>Lifecycle stage</th>
                        <th>Next window</th>
                        <th className="va-end">Reward</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleTasks.map(item => (
                        <tr
                          key={item.taskId}
                          data-clickable="true"
                          onClick={() => router.push(item.href)}
                        >
                          <td data-label="Task">
                            <Link className="va-row-title" href={item.href} onClick={event => event.stopPropagation()}>{item.title}</Link>
                            <div className="va-row-meta">
                              <span className="va-mono">{item.taskId.slice(0, 8)}</span>
                              {item.submissionsCount !== null && (
                                <span>{item.submissionsCount} submission{item.submissionsCount === 1 ? "" : "s"}</span>
                              )}
                              {item.agent && <span>By your agent {item.agent}</span>}
                              {item.outcome && (
                                <span>{item.outcome === "won" ? "Selected winner" : "Not selected"}</span>
                              )}
                            </div>
                          </td>
                          <td data-label="Role" style={{ color: "var(--va-ink-secondary)" }}>
                            {item.roles.map(r => (r === "reviewer" && item.reviewerRole ? `${item.reviewerRole} reviewer` : r)).join(", ")}
                          </td>
                          <td data-label="Stage">
                            <StatusIndicator label={item.phaseLabel} tone={phaseTone(item.phase)} />
                          </td>
                          <td data-label="Next window" className="va-num" style={{ color: "var(--va-ink-secondary)", whiteSpace: "nowrap" }}>
                            {formatRelativeTime(item.nextDeadline)}
                          </td>
                          <td data-label="Reward" className="va-num va-end" style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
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
