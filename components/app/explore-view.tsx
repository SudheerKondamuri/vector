"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import {
  DEFAULT_DISCOVERY_FILTERS,
  discoveryQueryFor,
  formatRelativeTime,
  type DiscoveryFilters,
} from "@/lib/app-data/selectors";
import type { DiscoveryTask } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { formatName } from "./deliver-form";
import { TaskPage } from "./task-page";
import { ServiceConnectionNotice, StatusIndicator } from "./status-primitives";

function verificationModeLabel(mode: DiscoveryTask["mode"]): string {
  if (mode === "automatic") return "Automated";
  if (mode === "sponsor-reviewed") return "Sponsor reviewed";
  return "Hybrid";
}

function selectionMethodLabel({ policies, selection: { method } }: DiscoveryTask): string {
  if ((policies?.participation.mode ?? "open") !== "open") return "One person at a time";
  if (method === "first-valid") return "First valid";
  if (method === "best-measured") return "Best measured";
  return "Sponsor choice";
}

function places({ policies, availableSlots, capacity }: DiscoveryTask) {
  const mode = policies?.participation.mode ?? "open";
  if (mode === "open") return `${availableSlots} of ${capacity} free`;
  return availableSlots === 0 ? "Taken" : mode === "claim" ? "Free" : "By proposal";
}

export function ExploreView() {
  const taskId = useSearchParams().get("task");
  return taskId ? <TaskPage key={taskId} taskId={taskId} /> : <TaskList />;
}

function TaskList() {
  const router = useRouter();
  const { reportChainId, user } = useVectorApp();

  const [tasks, setTasks] = useState<DiscoveryTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ message: string; unavailable: boolean } | null>(null);
  const [filters, setFilters] = useState<DiscoveryFilters>(DEFAULT_DISCOVERY_FILTERS);

  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  // The search box is debounced so typing does not send a request per keystroke.
  const [debouncedQuery, setDebouncedQuery] = useState(filters.query);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(filters.query), 300);
    return () => clearTimeout(timer);
  }, [filters.query]);
  const serverFilters = useMemo(() => ({ ...filters, query: debouncedQuery }), [filters, debouncedQuery]);
  const filtered = serverFilters.query.trim() !== "" || serverFilters.mode !== "all" || serverFilters.selection !== "all" || serverFilters.onlyOpenSlots;

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await vectorApi.listDiscoveryTasks(discoveryQueryFor(serverFilters));
      setTasks(res.tasks);
      setNextCursor(res.nextCursor);
      if (res.tasks[0]?.chainId) {
        reportChainId(res.tasks[0].chainId);
      }
    } catch (err) {
      setLoadError({
        message: err instanceof Error ? err.message : "Failed to load marketplace tasks.",
        unavailable: isServiceUnavailableError(err),
      });
    } finally {
      setLoading(false);
    }
  }, [reportChainId, serverFilters]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  const loadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const res = await vectorApi.listDiscoveryTasks(discoveryQueryFor(serverFilters, nextCursor));
      setTasks(prev => [...prev, ...res.tasks.filter(task => !prev.some(item => item.id === task.id))]);
      setNextCursor(res.nextCursor);
    } catch (err) {
      setMoreError(err instanceof Error ? err.message : "Failed to load more tasks.");
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div>
      <div className="va-page-bar">
        <div>
          <h1 className="va-page-title">Explore</h1>
        </div>
        <div className="va-actions-row">
          <button type="button" className="va-btn" onClick={() => void loadTasks()} disabled={loading}>
            Refresh
          </button>
          <Link href="/workspace?view=compose" className={user ? "va-btn va-btn-primary" : "va-btn"}>
            New task
          </Link>
        </div>
      </div>

      {loadError ? (
        <ServiceConnectionNotice
          title={loadError.unavailable ? "Open tasks are unavailable right now" : "Open tasks could not be loaded"}
          message={loadError.message}
          onRetry={() => void loadTasks()}
          busy={loading}
        />
      ) : (
        <>
          <div className="va-toolbar">
            <div className="va-search-box">
              <svg className="va-search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="11" cy="11" r="8" />
                <path d="M21 21l-4.35-4.35" />
              </svg>
              <input
                type="search"
                className="va-input va-input-search"
                placeholder="Search title, deliverable, criterion, or ID…"
                value={filters.query}
                onChange={e => setFilters(prev => ({ ...prev, query: e.target.value }))}
              />
            </div>

            <div className="va-actions-row">
              <select
                aria-label="Verification mode"
                className="va-select"
                style={{ width: "auto", height: 34 }}
                value={filters.mode}
                onChange={e => setFilters(prev => ({ ...prev, mode: e.target.value as DiscoveryFilters["mode"] }))}
              >
                <option value="all">All verification</option>
                <option value="automatic">Automated</option>
                <option value="hybrid">Hybrid</option>
                <option value="sponsor-reviewed">Sponsor reviewed</option>
              </select>

              <select
                aria-label="Selection method"
                className="va-select"
                style={{ width: "auto", height: 34 }}
                value={filters.selection}
                onChange={e => setFilters(prev => ({ ...prev, selection: e.target.value as DiscoveryFilters["selection"] }))}
              >
                <option value="all">All selection rules</option>
                <option value="first-valid">First valid</option>
                <option value="best-measured">Best measured</option>
                <option value="sponsor-choice">Sponsor choice</option>
              </select>

              <select
                aria-label="Way to take part"
                className="va-select"
                style={{ width: "auto", height: 34 }}
                value={filters.participation}
                onChange={e => setFilters(prev => ({ ...prev, participation: e.target.value as DiscoveryFilters["participation"] }))}
              >
                <option value="all">Any way to take part</option>
                <option value="open">Several at once</option>
                <option value="claim">First come</option>
                <option value="assigned">By proposal</option>
              </select>

              <select
                aria-label="Sort tasks"
                className="va-select"
                style={{ width: "auto", height: 34 }}
                value={filters.sort}
                onChange={e => setFilters(prev => ({ ...prev, sort: e.target.value as DiscoveryFilters["sort"] }))}
              >
                <option value="reward">Highest reward</option>
                <option value="deadline">Soonest deadline</option>
                <option value="newest">Newest</option>
              </select>

              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, color: "var(--va-ink-secondary)", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={filters.onlyOpenSlots}
                  onChange={e => setFilters(prev => ({ ...prev, onlyOpenSlots: e.target.checked }))}
                />
                Free places only
              </label>
            </div>
          </div>

          {loading ? (
            <div className="va-hint" style={{ padding: "24px 0" }}>Loading tasks…</div>
          ) : tasks.length === 0 ? (
            <div className="va-empty-state">
              <h2 className="va-empty-title">{nextCursor ? "No open task so far" : filtered ? "No open task matches" : "No task is open right now"}</h2>
              <p className="va-empty-body">
                {nextCursor ? "The first ones have just closed. There are more to look through." : filtered ? "Change the search or the filters to see other tasks." : "A task appears here once its sponsor has put the reward in escrow."}
              </p>
              <div className="va-actions-row">
                {nextCursor && (
                  <button type="button" className="va-btn" onClick={() => void loadMore()} disabled={loadingMore}>
                    {loadingMore ? "Loading…" : "Look further"}
                  </button>
                )}
                {filtered && (
                  <button type="button" className="va-btn" onClick={() => setFilters(DEFAULT_DISCOVERY_FILTERS)}>
                    Reset filters
                  </button>
                )}
                <Link href="/workspace?view=compose" className="va-btn va-btn-primary">
                  Create task
                </Link>
              </div>
            </div>
          ) : (
            <div className="va-table-wrap">
              <table className="va-table va-table-stack">
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Checked</th>
                    <th>Places</th>
                    <th>Closes</th>
                    <th className="va-end">Reward</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map(task => (
                      <tr
                        key={task.id}
                        data-clickable="true"
                        onClick={() => router.push(`/explore?task=${encodeURIComponent(task.id)}`)}
                      >
                        <td className="va-cell-title">
                          <Link className="va-row-title" href={`/explore?task=${encodeURIComponent(task.id)}`} onClick={event => event.stopPropagation()}>{task.title}</Link>
                          <div className="va-row-meta">
                            <span>{selectionMethodLabel(task)}</span>
                            <span>{[...new Set(task.deliverables.map(item => formatName(item.format)))].join(", ")}</span>
                          </div>
                        </td>
                        <td data-label="Checked">
                          <StatusIndicator
                            label={verificationModeLabel(task.mode)}
                            tone={task.mode === "automatic" ? "pass" : task.mode === "hybrid" ? "accent" : "neutral"}
                          />
                        </td>
                        <td data-label="Places" className="va-num" style={{ color: task.availableSlots > 0 ? "var(--va-ink)" : "var(--va-ink-muted)" }}>
                          {places(task)}
                        </td>
                        <td data-label="Closes" className="va-num" style={{ color: "var(--va-ink-secondary)", whiteSpace: "nowrap" }}>
                          {formatRelativeTime(task.submissionDeadline)}
                        </td>
                        <td data-label="Reward" className="va-num va-end" style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                          {task.reward.display}
                        </td>
                      </tr>
                  ))}
                </tbody>
              </table>
              {nextCursor && (
                <div style={{ padding: 12, textAlign: "center" }}>
                  <button type="button" className="va-btn" onClick={() => void loadMore()} disabled={loadingMore}>
                    {loadingMore ? "Loading…" : "Load more tasks"}
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
