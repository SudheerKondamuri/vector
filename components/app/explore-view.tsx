"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { formatChainLabel, isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import {
  DEFAULT_DISCOVERY_FILTERS,
  discoveryQueryFor,
  formatRelativeTime,
  formatShortTimestamp,
  type DiscoveryFilters,
} from "@/lib/app-data/selectors";
import type { DiscoveryTask, ReservationRecord, ReservationEligibility } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { CopyTextButton, HashDigest, ServiceConnectionNotice, StatusIndicator } from "./status-primitives";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function textToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function verificationModeLabel(mode: DiscoveryTask["mode"]): string {
  if (mode === "automatic") return "Automated";
  if (mode === "sponsor-reviewed") return "Sponsor reviewed";
  return "Hybrid";
}

function selectionMethodLabel(method: DiscoveryTask["selection"]["method"]): string {
  if (method === "first-valid") return "First valid";
  if (method === "best-measured") return "Best measured";
  return "Sponsor choice";
}

export function ExploreView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedTaskId = searchParams.get("task");
  const { walletAddress, notify, reportChainId } = useVectorApp();

  const [tasks, setTasks] = useState<DiscoveryTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ message: string; unavailable: boolean } | null>(null);
  const [filters, setFilters] = useState<DiscoveryFilters>(DEFAULT_DISCOVERY_FILTERS);

  const [selectedId, setSelectedId] = useState<string | null>(requestedTaskId);
  const [detail, setDetail] = useState<{ task: DiscoveryTask; reservation: ReservationRecord | null; eligibility: ReservationEligibility } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailTab, setDetailTab] = useState<"spec" | "submit" | "agent">("spec");

  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [manifestJson, setManifestJson] = useState<string | null>(null);
  const [artifactDrafts, setArtifactDrafts] = useState<Record<string, { base64: string; text?: string; filename?: string; bytes: number }>>({});

  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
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
      setSelectedId(prev => {
        if (requestedTaskId) return requestedTaskId;
        if (prev && res.tasks.some(item => item.id === prev)) return prev;
        return res.tasks[0]?.id ?? null;
      });
    } catch (err) {
      setLoadError({
        message: err instanceof Error ? err.message : "Failed to load marketplace tasks.",
        unavailable: isServiceUnavailableError(err),
      });
    } finally {
      setLoading(false);
    }
  }, [reportChainId, requestedTaskId, serverFilters]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  const loadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const res = await vectorApi.listDiscoveryTasks(discoveryQueryFor(serverFilters, nextCursor));
      setTasks(prev => [...prev, ...res.tasks.filter(task => !prev.some(item => item.id === task.id))]);
      setNextCursor(res.nextCursor);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to load more tasks.");
    } finally {
      setLoadingMore(false);
    }
  };

  const loadDetail = useCallback(async (taskId: string) => {
    setDetailLoading(true);
    setActionError(null);
    setManifestJson(null);
    try {
      const res = await vectorApi.getDiscoveryTask(taskId);
      setDetail(res);
      reportChainId(res.task.chainId);
      setArtifactDrafts({});
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Unable to load task details.");
    } finally {
      setDetailLoading(false);
    }
  }, [reportChainId]);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetail]);

  const visibleTasks = tasks;

  const handleReserve = async () => {
    if (!detail) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await vectorApi.reserveSlot(detail.task.id, detail.task.manifestHash);
      notify("Participation slot reserved.");
      await Promise.all([loadTasks(), loadDetail(detail.task.id)]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to reserve slot.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleRelease = async () => {
    if (!detail) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await vectorApi.releaseSlot(detail.task.id);
      notify("Reservation released.");
      await Promise.all([loadTasks(), loadDetail(detail.task.id)]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to release reservation.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleInspectManifest = async () => {
    if (!detail) return;
    setActionError(null);
    try {
      const res = await vectorApi.getDiscoveryManifest(detail.task.id);
      setManifestJson(JSON.stringify(res.manifest, null, 2));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Manifest download requires an active reservation or task role.");
    }
  };

  const handleFileChange = async (deliverableName: string, file: File | null) => {
    if (!file) return;
    const buffer = new Uint8Array(await file.arrayBuffer());
    setArtifactDrafts(prev => ({
      ...prev,
      [deliverableName]: {
        base64: bytesToBase64(buffer),
        filename: file.name,
        bytes: buffer.byteLength,
      },
    }));
  };

  const handleTextChange = (deliverableName: string, text: string) => {
    const encoded = new TextEncoder().encode(text);
    setArtifactDrafts(prev => ({
      ...prev,
      [deliverableName]: {
        base64: bytesToBase64(encoded),
        text,
        bytes: encoded.byteLength,
      },
    }));
  };

  const handleSubmitArtifacts = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!detail) return;
    const missing = detail.task.deliverables.filter(d => !artifactDrafts[d.name]?.base64);
    if (missing.length > 0) {
      setActionError(`Provide all required deliverables before submitting: ${missing.map(d => d.name).join(", ")}.`);
      return;
    }

    setActionBusy(true);
    setActionError(null);
    try {
      const res = await vectorApi.submitArtifacts(detail.task.id, {
        manifestHash: detail.task.manifestHash,
        artifacts: detail.task.deliverables.map(d => ({
          name: d.name,
          base64: artifactDrafts[d.name].base64,
        })),
      });
      notify(res.created ? "Submission recorded and queued for verification." : "Existing submission confirmed.");
      router.push(`/workspace?view=task&task=${encodeURIComponent(detail.task.id)}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Submission failed.");
    } finally {
      setActionBusy(false);
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";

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
          <Link href="/workspace?view=compose" className="va-btn va-btn-primary">
            New task
          </Link>
        </div>
      </div>

      {loadError ? (
        <ServiceConnectionNotice
          title={loadError.unavailable ? "Marketplace storage is offline" : "Unable to load open tasks"}
          message={loadError.message}
          guidance={
            loadError.unavailable
              ? "Funded task discovery reads from the PostgreSQL competitive schema and chain escrow indexer. Configure DATABASE_URL and settlement settings to enable live discovery."
              : undefined
          }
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
                Open slots only
              </label>
            </div>
          </div>

          {loading ? (
            <div className="va-hint" style={{ padding: "24px 0" }}>Loading funded agreements…</div>
          ) : visibleTasks.length === 0 ? (
            <div className="va-empty-state">
              <h2 className="va-empty-title">No funded tasks match</h2>
              <p className="va-empty-body">
                {!filtered
                  ? "There are currently no funded competitive agreements open for discovery. Create a task agreement and fund its escrow to publish work here."
                  : "Adjust your search or filter criteria to inspect other open agreements."}
              </p>
              <div className="va-actions-row">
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
            <div className="va-split-wide">
              <div className="va-table-wrap">
                <table className="va-table">
                  <thead>
                    <tr>
                      <th>Task</th>
                      <th>Verification</th>
                      <th>Slots</th>
                      <th>Deadline</th>
                      <th style={{ textAlign: "right" }}>Escrow reward</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTasks.map(task => {
                      const active = task.id === selectedId;
                      return (
                        <tr
                          key={task.id}
                          data-clickable="true"
                          data-selected={active ? "true" : "false"}
                          onClick={() => setSelectedId(task.id)}
                        >
                          <td>
                            <div className="va-row-title">{task.title}</div>
                            <div className="va-row-meta">
                              <span>{selectionMethodLabel(task.selection.method)}</span>
                              <span>{task.deliverables.length} deliverable{task.deliverables.length === 1 ? "" : "s"}</span>
                            </div>
                          </td>
                          <td>
                            <StatusIndicator
                              label={verificationModeLabel(task.mode)}
                              tone={task.mode === "automatic" ? "pass" : task.mode === "hybrid" ? "accent" : "neutral"}
                            />
                          </td>
                          <td className="va-num" style={{ color: task.availableSlots > 0 ? "var(--va-ink)" : "var(--va-ink-muted)" }}>
                            {task.availableSlots} / {task.capacity}
                          </td>
                          <td className="va-num" style={{ color: "var(--va-ink-secondary)", whiteSpace: "nowrap" }}>
                            {formatRelativeTime(task.submissionDeadline)}
                          </td>
                          <td className="va-num" style={{ textAlign: "right", fontWeight: 600, whiteSpace: "nowrap" }}>
                            {task.reward.display}
                          </td>
                        </tr>
                      );
                    })}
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

              <aside className="va-pane va-pane-pad va-sticky">
                {detailLoading || !detail ? (
                  <div className="va-hint">Loading agreement dossier…</div>
                ) : (
                  <div className="va-stack">
                    <div>
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
                        <h2 className="va-section-title" style={{ fontSize: 17 }}>{detail.task.title}</h2>
                        <div className="va-num" style={{ fontWeight: 600, fontSize: 16, whiteSpace: "nowrap" }}>
                          {detail.task.reward.display}
                        </div>
                      </div>
                      <div className="va-row-meta" style={{ marginTop: 6 }}>
                        <span>{formatChainLabel(detail.task.chainId)}</span>
                        <HashDigest hash={detail.task.manifestHash} leading={8} trailing={6} />
                      </div>
                    </div>

                    <div className="va-kv-list">
                      <div>
                        <div className="va-kv-label">Submission deadline</div>
                        <div className="va-kv-val va-num">{formatShortTimestamp(detail.task.submissionDeadline)}</div>
                      </div>
                      <div>
                        <div className="va-kv-label">Available slots</div>
                        <div className="va-kv-val va-num">{detail.task.availableSlots} of {detail.task.capacity}</div>
                      </div>
                      <div>
                        <div className="va-kv-label">Selection rule</div>
                        <div className="va-kv-val">
                          {selectionMethodLabel(detail.task.selection.method)}
                          {detail.task.selection.metric ? ` (${detail.task.selection.direction ?? "min"} ${detail.task.selection.metric})` : ""}
                        </div>
                      </div>
                    </div>

                    {actionError && (
                      <div className="va-callout" data-tone="fail" role="alert">
                        <div>{actionError}</div>
                      </div>
                    )}

                    {/* Participation Status & Actions */}
                    <div className="va-pane-soft" style={{ padding: 14 }}>
                      {detail.reservation ? (
                        <div className="va-stack-sm">
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <StatusIndicator
                              label={
                                detail.reservation.state === "active"
                                  ? "Slot reserved"
                                  : detail.reservation.state === "consumed"
                                    ? "Submitted"
                                    : `Reservation ${detail.reservation.state}`
                              }
                              tone={detail.reservation.state === "active" || detail.reservation.state === "consumed" ? "pass" : "neutral"}
                            />
                            <span className="va-hint va-num">
                              {detail.reservation.state === "active" ? `Expires ${formatRelativeTime(detail.reservation.expiresAt)}` : ""}
                            </span>
                          </div>
                          <div className="va-hint">
                            Payout address: <span className="va-mono">{detail.reservation.payoutAddress}</span>
                          </div>
                          <div className="va-actions-row">
                            {detail.reservation.state === "active" && (
                              <>
                                <button type="button" className="va-btn va-btn-primary va-btn-sm" onClick={() => setDetailTab("submit")}>
                                  Submit artifacts
                                </button>
                                <button type="button" className="va-btn va-btn-sm" onClick={() => void handleRelease()} disabled={actionBusy}>
                                  Release slot
                                </button>
                              </>
                            )}
                            {detail.reservation.state === "consumed" && (
                              <Link
                                href={`/workspace?view=task&task=${encodeURIComponent(detail.task.id)}`}
                                className="va-btn va-btn-primary va-btn-sm"
                              >
                                Inspect verification & review
                              </Link>
                            )}
                            <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={() => void handleInspectManifest()}>
                              View manifest
                            </button>
                          </div>
                        </div>
                      ) : detail.eligibility.reason === "wallet-required" ? (
                        <div className="va-stack-sm">
                          <div style={{ fontWeight: 500, fontSize: 13.5 }}>Link a payout wallet to reserve a slot</div>
                          <div className="va-hint">Your linked wallet receives escrowed settlement if your submission wins.</div>
                          <div>
                            <Link href="/workspace?view=profile" className="va-btn va-btn-primary va-btn-sm">
                              Link wallet
                            </Link>
                          </div>
                        </div>
                      ) : detail.eligibility.role !== "participant" ? (
                        <div className="va-stack-sm">
                          <div style={{ fontWeight: 500, fontSize: 13.5 }}>
                            {detail.eligibility.role === "sponsor" ? "You sponsor this task" : "You are a reviewer on this task"}
                          </div>
                          <div className="va-hint">{detail.eligibility.message}</div>
                          <div>
                            <Link href={`/workspace?view=task&task=${encodeURIComponent(detail.task.id)}`} className="va-btn va-btn-sm">
                              Open task
                            </Link>
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                          <div>
                            <div style={{ fontWeight: 500, fontSize: 13.5 }}>{detail.eligibility.canReserve ? "Ready to compete" : "Reservation unavailable"}</div>
                            <div className="va-hint">
                              {detail.eligibility.canReserve
                                ? "Reserving locks one slot against this committed manifest hash."
                                : detail.eligibility.message}
                            </div>
                          </div>
                          {detail.eligibility.canReserve && (
                            <button type="button" className="va-btn va-btn-primary" disabled={actionBusy} onClick={() => void handleReserve()}>
                              {actionBusy ? "Reserving…" : "Reserve slot"}
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="va-tabs" style={{ marginBottom: 4 }}>
                      <button type="button" className="va-tab" data-active={detailTab === "spec"} onClick={() => setDetailTab("spec")}>
                        Agreement
                      </button>
                      <button type="button" className="va-tab" data-active={detailTab === "submit"} onClick={() => setDetailTab("submit")}>
                        Submit work
                      </button>
                      <button type="button" className="va-tab" data-active={detailTab === "agent"} onClick={() => setDetailTab("agent")}>
                        Agent CLI
                      </button>
                    </div>

                    {detailTab === "spec" && (
                      <div className="va-stack">
                        <div>
                          <div className="va-label" style={{ marginBottom: 4 }}>Objective</div>
                          <p style={{ margin: 0, color: "var(--va-ink-secondary)" }}>{detail.task.objective}</p>
                        </div>

                        <div>
                          <div className="va-label" style={{ marginBottom: 4 }}>Scope boundaries</div>
                          <p style={{ margin: 0, color: "var(--va-ink-secondary)" }}>{detail.task.scope}</p>
                        </div>

                        <div>
                          <div className="va-label" style={{ marginBottom: 6 }}>Deliverables</div>
                          <div className="va-stack-sm">
                            {detail.task.deliverables.map(item => (
                              <div key={item.name} style={{ display: "flex", justifyContent: "space-between", padding: "7px 10px", background: "var(--va-surface)", borderRadius: 6 }}>
                                <span className="va-mono">{item.name}</span>
                                <span className="va-hint">{item.format}</span>
                              </div>
                            ))}
                          </div>
                        </div>

                        {detail.task.inputs && detail.task.inputs.length > 0 && (
                          <div>
                            <div className="va-label" style={{ marginBottom: 6 }}>Reference inputs</div>
                            <div className="va-stack-sm">
                              {detail.task.inputs.map(inp => (
                                <div key={inp.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "7px 10px", border: "1px solid var(--va-border)", borderRadius: 6 }}>
                                  <div>
                                    <div className="va-mono">{inp.name}</div>
                                    <div className="va-hint">{inp.format} · {inp.sizeBytes} bytes</div>
                                  </div>
                                  <button
                                    type="button"
                                    className="va-btn va-btn-sm"
                                    onClick={() => void vectorApi.downloadDiscoveryInput(detail.task.id, inp.id, inp.name).catch(err => setActionError(err instanceof Error ? err.message : "Download failed."))}
                                  >
                                    Download
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        <div>
                          <div className="va-label" style={{ marginBottom: 6 }}>Acceptance criteria</div>
                          <div className="va-stack-sm">
                            {detail.task.criteria.map(crit => (
                              <div key={crit.id} style={{ padding: "9px 11px", border: "1px solid var(--va-border)", borderRadius: 6 }}>
                                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                                  <strong style={{ fontSize: 13 }}>{crit.id}</strong>
                                  <span className="va-mono" style={{ color: "var(--va-ink-muted)" }}>{crit.method}</span>
                                </div>
                                <div style={{ fontSize: 13, color: "var(--va-ink-secondary)", marginTop: 3 }}>{crit.description}</div>
                                <div className="va-hint" style={{ marginTop: 4 }}>Target: <span className="va-mono">{crit.deliverable}</span></div>
                              </div>
                            ))}
                          </div>
                        </div>

                        {detail.task.schedule.length > 0 && (
                          <div>
                            <div className="va-label" style={{ marginBottom: 6 }}>Committed stage schedule</div>
                            <div className="va-stack-sm">
                              {detail.task.schedule.map(step => (
                                <div key={step.stage} style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                                  <span style={{ color: "var(--va-ink-secondary)" }}>{step.stage}</span>
                                  <span className="va-num">{formatShortTimestamp(step.endsAt)}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {detail.task.policies && (
                          <div style={{ paddingTop: 12, borderTop: "1px solid var(--va-border)" }}>
                            <div className="va-label" style={{ marginBottom: 4 }}>
                              Committed policy set <span className="va-mono" style={{ fontWeight: 400 }}>{detail.task.policies.set}</span>
                            </div>
                            <div className="va-hint" style={{ lineHeight: 1.55 }}>
                              {detail.task.policies.settlement.summary} {detail.task.policies.fallback.summary}
                            </div>
                          </div>
                        )}

                        {manifestJson && (
                          <div>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                              <span className="va-label">Canonical manifest</span>
                              <CopyTextButton value={manifestJson} label="Copy JSON" />
                            </div>
                            <pre className="va-code-block" style={{ maxHeight: 240 }}>{manifestJson}</pre>
                          </div>
                        )}
                      </div>
                    )}

                    {detailTab === "submit" && (
                      <form className="va-stack" onSubmit={handleSubmitArtifacts}>
                        {detail.reservation?.state !== "active" ? (
                          <div className="va-callout" data-tone="warn">
                            <div>Reserve an open participation slot before uploading immutable artifacts.</div>
                          </div>
                        ) : (
                          <>
                            <div className="va-hint">
                              Submissions are immutable once recorded and immediately enter automated verification against manifest{" "}
                              <span className="va-mono">{detail.task.manifestHash.slice(0, 12)}…</span>.
                            </div>
                            {detail.task.deliverables.map(deliverable => {
                              const current = artifactDrafts[deliverable.name];
                              return (
                                <div key={deliverable.name} className="va-field" style={{ padding: 12, border: "1px solid var(--va-border)", borderRadius: 6 }}>
                                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                    <label className="va-label va-mono">{deliverable.name}</label>
                                    <span className="va-hint">{deliverable.format}</span>
                                  </div>
                                  <input
                                    type="file"
                                    style={{ fontSize: 12.5 }}
                                    onChange={e => void handleFileChange(deliverable.name, e.target.files?.[0] ?? null)}
                                  />
                                  <textarea
                                    className="va-textarea va-mono"
                                    rows={4}
                                    placeholder={`Or paste ${deliverable.format} content for ${deliverable.name}…`}
                                    value={current?.text ?? ""}
                                    onChange={e => handleTextChange(deliverable.name, e.target.value)}
                                  />
                                  {current && (
                                    <div className="va-hint">
                                      Prepared: {current.filename ? `${current.filename} · ` : ""}{current.bytes} bytes
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                            <button type="submit" className="va-btn va-btn-primary" disabled={actionBusy}>
                              {actionBusy ? "Submitting…" : "Submit immutable artifacts"}
                            </button>
                          </>
                        )}
                      </form>
                    )}

                    {detailTab === "agent" && (
                      <div className="va-stack">
                        <div className="va-hint">
                          External AI agents authenticate with a scoped Bearer credential from{" "}
                          <Link href="/developers" style={{ color: "var(--va-accent)", textDecoration: "underline" }}>Developers</Link>.
                        </div>
                        <div>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                            <span className="va-label">1. Reserve slot & inspect manifest</span>
                            <CopyTextButton
                              value={`npx tsx cli/vector.ts reserve ${detail.task.id} --manifest-hash ${detail.task.manifestHash} --api ${origin}`}
                            />
                          </div>
                          <pre className="va-code-block">{`npx tsx cli/vector.ts reserve ${detail.task.id} \\
  --manifest-hash ${detail.task.manifestHash} \\
  --api ${origin}`}</pre>
                        </div>
                        <div>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                            <span className="va-label">2. Submit deliverable artifacts</span>
                            <CopyTextButton
                              value={`npx tsx cli/vector.ts submit ${detail.task.id} --manifest-hash ${detail.task.manifestHash} ${detail.task.deliverables.map(d => `--artifact ${d.name}=./${d.name}`).join(" ")} --api ${origin}`}
                            />
                          </div>
                          <pre className="va-code-block">{`npx tsx cli/vector.ts submit ${detail.task.id} \\
  --manifest-hash ${detail.task.manifestHash} \\
${detail.task.deliverables.map(d => `  --artifact ${d.name}=./${d.name} \\`).join("\n")}
  --api ${origin}`}</pre>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </aside>
            </div>
          )}
        </>
      )}
    </div>
  );
}
