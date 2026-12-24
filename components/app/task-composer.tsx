"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { formatAmount, parseAmount } from "@/lib/competitive/lifecycle";
import { formatChainLabel, isServiceUnavailableError, vectorApi, VectorApiError } from "@/lib/app-data/client";
import { formatShortTimestamp, validateDraftReadiness } from "@/lib/app-data/selectors";
import type {
  AdapterCapability,
  AdapterId,
  AgreementDraft,
  DeliverableFormat,
  FundingStatusView,
  ReviewerOption,
  SponsoredTaskDetail,
  TokenDisplayConfig,
} from "@/lib/app-data/types";
import { isLarge } from "@/lib/work/formats";
import { useVectorApp } from "./app-provider";
import { ComposerMaterials } from "./composer-materials";
import { CheckFields, hasCheckFields, startingConfig } from "./check-fields";
import { SetupPanel, setupIssue, useSetupCheck } from "./setup-check";
import { availableTemplates, type TaskTemplate } from "@/lib/app-data/templates";
import { CopyTextButton, HashDigest, phaseTone, ServiceConnectionNotice, StatusIndicator } from "./status-primitives";

const FORMAT_OPTIONS: [DeliverableFormat, string][] = [["change-set", "Changes to the repository"], ["markdown", "Markdown document"], ["json", "JSON"], ["csv", "CSV"], ["text", "Plain text"], ["unified-diff", "Unified diff"], ["file", "File of any type"]];

function defaultFutureDeadline(days = 5): string {
  const target = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  target.setMinutes(0, 0, 0);
  return target.toISOString();
}

function toDatetimeLocalValue(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function atomicToInputText(atomic: string | undefined, decimals: number): string {
  if (!atomic || !/^\d+$/.test(atomic)) return "";
  const raw = formatAmount(atomic, decimals, "").trim();
  return raw.replaceAll(",", "");
}

function emptyDraft(): AgreementDraft {
  return {
    title: "",
    objective: "",
    scope: "",
    deliverables: [{ name: "report.md", format: "markdown" }],
    criteria: [
      {
        id: "quality-review",
        description: "Deliverable satisfies the stated objective and scope boundaries.",
        deliverable: "report.md",
        method: "sponsor-review@1",
      },
    ],
    selection: { method: "sponsor-choice", rules: "" },
    rewardAtomic: "",
    capacity: 5,
    reviewHours: 24,
    challengeHours: 24,
    submissionDeadline: defaultFutureDeadline(5),
    primaryReviewerId: "",
    backupReviewerId: "",
    work: { access: "open" },
  };
}

const FUNDING_LABELS: Record<FundingStatusView["status"], string> = {
  "awaiting-funding": "Awaiting funding",
  "awaiting-confirmation": "Deposit sent, awaiting confirmations",
  confirmed: "Funded and confirmed",
  paid: "Paid to winner",
  refunded: "Refunded to sponsor: no eligible submission",
  "timeout-refunded": "Refunded after the settlement timeout",
  "unresolved-refunded": "Refunded to sponsor: verification unresolved",
};

export function TaskComposer({
  taskId,
  onBack,
  onOpenTask,
}: {
  taskId: string | null;
  onBack: () => void;
  onOpenTask: (taskId: string) => void;
}) {
  const { notify, reportChainId, reportTokenConfig } = useVectorApp();

  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ message: string; unavailable: boolean } | null>(null);

  const [task, setTask] = useState<SponsoredTaskDetail | null>(null);
  const [draft, setDraft] = useState<AgreementDraft>(emptyDraft);
  const [rewardInput, setRewardInput] = useState("");
  const [adapters, setAdapters] = useState<AdapterCapability[]>([]);
  const [reviewers, setReviewers] = useState<ReviewerOption[]>([]);
  /** Merges participation terms, dropping cleared fields and the whole object when nothing is set. */
  const setParticipation = (patch: Partial<NonNullable<AgreementDraft["participation"]>>) =>
    setDraft(prev => {
      const merged = { ...prev.participation, ...patch };
      const kept = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined && !Number.isNaN(value)));
      return { ...prev, participation: Object.keys(kept).length ? kept : undefined };
    });
  const [appliedTemplate, setAppliedTemplate] = useState<string | null>(null);
  /** Replaces the brief, deliverables, criteria and selection of the unsaved draft; schedule, reward and reviewers are kept. */
  const applyTemplate = (template: TaskTemplate) => {
    setDraft(prev => ({ ...prev, ...structuredClone(template.draft) }));
    const configs: Record<number, string> = {};
    template.draft.criteria?.forEach((criterion, index) => {
      if (criterion.config !== undefined) configs[index] = JSON.stringify(criterion.config, null, 2);
    });
    setConfigTextByIdx(configs);
    setAppliedTemplate(template.id);
  };
  const [tokenConfig, setTokenConfig] = useState<TokenDisplayConfig>({ symbol: "TOKEN", decimals: 6 });
  const [settlementReady, setSettlementReady] = useState<boolean>(false);
  const [fundingStatus, setFundingStatus] = useState<FundingStatusView | null>(null);

  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [fundingStep, setFundingStep] = useState<string | null>(null);
  const [manifestJson, setManifestJson] = useState<string | null>(null);
  const [environments, setEnvironments] = useState<string[]>([]);
  const [configTextByIdx, setConfigTextByIdx] = useState<Record<number, string>>({});

  const loadContext = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setConflict(false);
    try {
      const [metaRes, capRes] = await Promise.all([
        vectorApi.listSponsoredTasks(),
        vectorApi.listCapabilities(),
      ]);
      setReviewers(metaRes.reviewers);
      setTokenConfig(metaRes.token);
      setSettlementReady(metaRes.settlementReady);
      reportTokenConfig(metaRes.token);
      setAdapters(capRes.adapters);
      setEnvironments(capRes.environments);

      if (taskId) {
        const detailRes = await vectorApi.getSponsoredTask(taskId);
        setTask(detailRes.task);
        setDraft(detailRes.task.draft);
        setRewardInput(atomicToInputText(detailRes.task.draft.rewardAtomic, metaRes.token.decimals));
        const cfgMap: Record<number, string> = {};
        (detailRes.task.draft.criteria ?? []).forEach((c, idx) => {
          if (c.config !== undefined) cfgMap[idx] = JSON.stringify(c.config, null, 2);
        });
        setConfigTextByIdx(cfgMap);

        if (detailRes.task.state === "committed") {
          setStep(5);
          try {
            const fStatus = await vectorApi.getFundingStatus(detailRes.task.id);
            setFundingStatus(fStatus);
            reportChainId(fStatus.chainId);
          } catch {
            // Funding endpoint may report unavailable if chain RPC is offline.
          }
        }
      }
    } catch (err) {
      setLoadError({
        message: err instanceof Error ? err.message : "Unable to load agreement composer.",
        unavailable: isServiceUnavailableError(err),
      });
    } finally {
      setLoading(false);
    }
  }, [reportChainId, reportTokenConfig, taskId]);

  useEffect(() => {
    void loadContext();
  }, [loadContext]);

  const isLocked = task !== null && task.state !== "draft";

  const handleRewardChange = (val: string) => {
    setRewardInput(val);
    const parsed = parseAmount(val, tokenConfig.decimals);
    setDraft(prev => ({ ...prev, rewardAtomic: parsed ?? "" }));
  };

  const hasRepository = task?.materials.some(item => item.kind === "repository") ?? false;
  const { setup, error: setupError, setSetup } = useSetupCheck(task);
  const runsCommands = (draft.criteria ?? []).some(item => hasCheckFields(item.method));
  const readiness = useMemo(() => {
    const { issues } = validateDraftReadiness(draft, hasRepository);
    const untried = runsCommands ? setupIssue(setup) : null;
    return { issues: untried ? [...issues, untried] : issues, ready: !issues.length && !untried };
  }, [draft, hasRepository, runsCommands, setup]);

  const parseCriteriaConfigs = (): AgreementDraft | null => {
    const nextCriteria = (draft.criteria ?? []).map((crit, idx) => {
      const raw = configTextByIdx[idx];
      if (!raw || !raw.trim()) {
        const clone = { ...crit };
        delete clone.config;
        return clone;
      }
      const parsed = JSON.parse(raw) as unknown;
      return { ...crit, config: parsed };
    });
    return { ...draft, criteria: nextCriteria };
  };

  const handleSaveDraft = async (): Promise<SponsoredTaskDetail | null> => {
    setActionError(null);
    setFieldErrors({});
    setConflict(false);
    let prepared: AgreementDraft | null = null;
    try {
      prepared = parseCriteriaConfigs();
    } catch {
      setActionError("One of the criterion JSON configuration fields contains invalid JSON.");
      return null;
    }
    if (!prepared) return null;
    // A draft may be saved at any step: fields not chosen yet (reviewers, reward) are left out, not sent empty.
    const payload: AgreementDraft = { ...prepared };
    for (const key of ["primaryReviewerId", "backupReviewerId", "rewardAtomic"] as const) {
      if (!payload[key]) delete payload[key];
    }

    setSaving(true);
    try {
      const res = task
        ? await vectorApi.updateTaskDraft(task.id, task.revision, payload)
        : await vectorApi.createTaskDraft(payload);
      setTask(res.task);
      setDraft(res.task.draft);
      notify(task ? `Draft saved (rev ${res.task.revision}).` : "Draft created.");
      return res.task;
    } catch (err) {
      if (err instanceof VectorApiError) {
        if (err.code === "revision-conflict") setConflict(true);
        setActionError(err.message);
        if (err.fields) setFieldErrors(err.fields);
      } else {
        setActionError(err instanceof Error ? err.message : "Failed to save draft.");
      }
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleSetupCheck = async () => {
    const saved = await handleSaveDraft();
    if (!saved) return;
    setSaving(true);
    try { setSetup((await vectorApi.requestSetupCheck(saved.id, saved.revision)).setup); }
    catch (err) { setActionError(err instanceof Error ? err.message : "The setup check could not be started."); }
    finally { setSaving(false); }
  };

  const handleCommit = async () => {
    setActionError(null);
    const saved = await handleSaveDraft();
    if (!saved) return;

    setSaving(true);
    try {
      const res = await vectorApi.commitTask(saved.id, saved.revision);
      setTask(res.task);
      notify("Agreement committed and locked.");
      try {
        const fStatus = await vectorApi.getFundingStatus(res.task.id);
        setFundingStatus(fStatus);
        reportChainId(fStatus.chainId);
      } catch {
        // Funding status can be checked separately once chain is ready.
      }
    } catch (err) {
      if (err instanceof VectorApiError) {
        if (err.code === "revision-conflict") setConflict(true);
        setActionError(err.message);
        if (err.fields) setFieldErrors(err.fields);
      } else {
        setActionError(err instanceof Error ? err.message : "Unable to commit agreement.");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleFund = async () => {
    if (!task) return;
    setSaving(true);
    setActionError(null);
    try {
      const res = await vectorApi.fundTask(task.id, currentStep => setFundingStep(currentStep));
      notify(`Escrow funding transaction submitted (${res.txHash.slice(0, 10)}…).`);
      const [detailRes, fStatus] = await Promise.all([
        vectorApi.getSponsoredTask(task.id),
        vectorApi.getFundingStatus(task.id),
      ]);
      setTask(detailRes.task);
      setFundingStatus(fStatus);
      reportChainId(fStatus.chainId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Escrow funding failed.");
    } finally {
      setFundingStep(null);
      setSaving(false);
    }
  };

  const handleAbandon = async () => {
    if (!task) return;
    if (!window.confirm("Abandon this committed agreement? It can never be funded, and the commitment record stays as it is.")) return;
    setSaving(true);
    setActionError(null);
    try {
      const res = await vectorApi.abandonTask(task.id);
      setTask(res.task);
      notify("Unfunded agreement abandoned.");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Unable to abandon agreement.");
    } finally {
      setSaving(false);
    }
  };

  const handleLoadManifest = async () => {
    if (!task) return;
    try {
      const res = await vectorApi.getTaskManifest(task.id);
      setManifestJson(JSON.stringify(res.manifest, null, 2));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Unable to load canonical manifest.");
    }
  };

  /** Whether a check can judge what the deliverable holds. Files of any type are judged by people. */
  const fits = (adapter: AdapterCapability, deliverable: string) => {
    const format = draft.deliverables?.find(item => item.name === deliverable)?.format;
    return !format || adapter.id === "sponsor-review@1" || (adapter.capabilities.formats as string[]).includes(format);
  };

  const isChangeSet = (deliverable: string) => draft.deliverables?.find(item => item.name === deliverable)?.format === "change-set";

  const updateDeliverable = (index: number, patch: Partial<{ name: string; format: DeliverableFormat }>) => {
    setDraft(prev => {
      const next = [...(prev.deliverables ?? [])];
      next[index] = { ...next[index], ...patch };
      return { ...prev, deliverables: next };
    });
  };

  const updateCriterion = (
    index: number,
    patch: Partial<{ id: string; description: string; deliverable: string; method: AdapterId }>,
  ) => {
    setDraft(prev => {
      const next = [...(prev.criteria ?? [])];
      next[index] = { ...next[index], ...patch };
      return { ...prev, criteria: next };
    });
  };

  if (loading) {
    return <div className="va-hint">Loading agreement composer…</div>;
  }

  if (loadError) {
    return (
      <div className="va-stack">
        <div>
          <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={onBack}>
            ← Back to workspace
          </button>
        </div>
        <ServiceConnectionNotice
          title={loadError.unavailable ? "Task creation requires competitive storage" : "Unable to open task composer"}
          message={loadError.message}
          guidance={
            loadError.unavailable
              ? "Drafting, committing, and funding agreements requires PostgreSQL (DATABASE_URL) and the configured settlement environment."
              : undefined
          }
          onRetry={() => void loadContext()}
          busy={loading}
        />
      </div>
    );
  }

  return (
    <div className="va-stack">
      <div className="va-page-bar" style={{ marginBottom: 4 }}>
        <div>
          <div style={{ marginBottom: 6 }}>
            <button type="button" className="va-btn va-btn-ghost va-btn-sm" style={{ paddingLeft: 0 }} onClick={onBack}>
              ← Workspace
            </button>
          </div>
          <h1 className="va-page-title">
            {task ? task.draft.title || "Untitled draft" : "New task"}
          </h1>
          <div className="va-row-meta" style={{ marginTop: 4 }}>
            {task ? (
              <>
                <StatusIndicator label={task.lifecycle.label} tone={phaseTone(task.lifecycle.phase)} />
                <span className="va-mono">rev {task.revision}</span>
                {task.manifestHash && <HashDigest hash={task.manifestHash} leading={10} trailing={6} />}
              </>
            ) : (
              <span>Unsaved draft</span>
            )}
          </div>
        </div>

        <div className="va-actions-row">
          {!isLocked && (
            <button type="button" className="va-btn" onClick={() => void handleSaveDraft()} disabled={saving}>
              {saving ? "Saving…" : "Save draft"}
            </button>
          )}
          {task && task.actions.review && (
            <button type="button" className="va-btn va-btn-primary" onClick={() => onOpenTask(task.id)}>
              Open workbench
            </button>
          )}
        </div>
      </div>

      {conflict && (
        <div className="va-callout" data-tone="warn" role="alert">
          <div>
            <div className="va-callout-title">Draft revision changed elsewhere</div>
            <div>Reload the latest server revision before saving or committing so no edits are overwritten.</div>
          </div>
          <button type="button" className="va-btn va-btn-sm" onClick={() => void loadContext()}>
            Reload latest revision
          </button>
        </div>
      )}

      {actionError && (
        <div className="va-callout" data-tone="fail" role="alert">
          <div>{actionError}</div>
        </div>
      )}

      {/* Steps */}
      <div className="va-steps" role="tablist">
        {(
          [
            [1, "Brief"],
            [2, "Materials"],
            [3, "Deliverables & checks"],
            [4, "Selection & schedule"],
            [5, "Reviewers, reward & commit"],
          ] as const
        ).map(([num, label]) => (
          <button
            key={num}
            type="button"
            role="tab"
            className="va-step-btn"
            data-active={step === num}
            onClick={() => setStep(num)}
          >
            <span className="va-step-num">{num}</span>
            <span style={{ fontSize: 13, fontWeight: 500 }}>{label}</span>
          </button>
        ))}
      </div>

      {/* Step 1: Brief & Deliverables */}
      {step === 1 && (
        <div className="va-pane va-pane-pad va-stack">
          {!task && (
            <div className="va-stack-sm" style={{ paddingBottom: 12, borderBottom: "1px solid var(--va-border)" }}>
              <div>
                <h2 className="va-section-title" style={{ fontSize: 14 }}>Start from a template</h2>
                <div className="va-hint">Fills this unsaved draft. Every field stays editable, and nothing is saved until you choose Save draft.</div>
              </div>
              <div className="va-grid-2">
                {availableTemplates(adapters).map(template => (
                  <button
                    key={template.id}
                    type="button"
                    className="va-pane-soft"
                    style={{ textAlign: "left", padding: 12, cursor: "pointer", border: appliedTemplate === template.id ? "1px solid var(--va-accent)" : undefined }}
                    onClick={() => applyTemplate(template)}
                  >
                    <div style={{ fontWeight: 500, fontSize: 13.5 }}>{template.name}</div>
                    <div className="va-hint">{template.summary}</div>
                    <div className="va-hint" style={{ marginTop: 4 }}>Attach: {template.inputs.join(", ")}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="va-field">
            <label className="va-label" htmlFor="draft-title">Task title</label>
            <input
              id="draft-title"
              className="va-input"
              disabled={isLocked}
              value={draft.title ?? ""}
              onChange={e => setDraft(prev => ({ ...prev, title: e.target.value }))}
              placeholder="Deterministic dependency vulnerability patch"
            />
            {fieldErrors.title && <span className="va-field-error">{fieldErrors.title}</span>}
          </div>

          <div className="va-field">
            <label className="va-label" htmlFor="draft-objective">Objective</label>
            <textarea
              id="draft-objective"
              className="va-textarea"
              disabled={isLocked}
              rows={4}
              value={draft.objective ?? ""}
              onChange={e => setDraft(prev => ({ ...prev, objective: e.target.value }))}
              placeholder="State the concrete engineering or analytical goal participants must achieve."
            />
          </div>

          <div className="va-field">
            <label className="va-label" htmlFor="draft-scope">Scope boundaries & constraints</label>
            <textarea
              id="draft-scope"
              className="va-textarea"
              disabled={isLocked}
              rows={3}
              value={draft.scope ?? ""}
              onChange={e => setDraft(prev => ({ ...prev, scope: e.target.value }))}
              placeholder="Define allowed files, external dependencies, runtime limits, and out-of-scope behavior."
            />
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="button" className="va-btn va-btn-primary" onClick={() => setStep(2)}>
              Next: Materials →
            </button>
          </div>
        </div>
      )}

      {/* Step 2: Verification Criteria & Reference Inputs */}
      {step === 2 && (
        <>
          <ComposerMaterials
            task={task}
            work={draft.work ?? { access: "open" }}
            locked={isLocked}
            ensureTask={async () => task ?? handleSaveDraft()}
            onTask={setTask}
            onWork={work => setDraft(prev => ({ ...prev, work }))}
            onConflict={() => setConflict(true)}
          />
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <button type="button" className="va-btn" onClick={() => setStep(1)}>← Back</button>
            <button type="button" className="va-btn va-btn-primary" onClick={() => setStep(3)}>Next: Deliverables & checks →</button>
          </div>
        </>
      )}

      {/* Step 3: Deliverables and how they are checked */}
      {step === 3 && (
        <div className="va-pane va-pane-pad va-stack">
          <div className="va-stack-sm" style={{ paddingBottom: 16, borderBottom: "1px solid var(--va-border)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <h2 className="va-section-title">Required deliverables</h2>
                <div className="va-hint">Every submission must contain all of these.</div>
              </div>
              {!isLocked && (
                <button
                  type="button"
                  className="va-btn va-btn-sm"
                  onClick={() =>
                    setDraft(prev => ({
                      ...prev,
                      deliverables: [
                        ...(prev.deliverables ?? []),
                        { name: `artifact-${(prev.deliverables?.length ?? 0) + 1}.json`, format: "json" },
                      ],
                    }))
                  }
                >
                  Add deliverable
                </button>
              )}
            </div>

            {(draft.deliverables ?? []).map((deliv, idx) => (
              <div key={idx} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 210px auto", gap: 10, alignItems: "center" }}>
                <input
                  className="va-input va-mono"
                  disabled={isLocked}
                  value={deliv.name}
                  onChange={e => updateDeliverable(idx, { name: e.target.value })}
                  aria-label={`Deliverable ${idx + 1} name`}
                  placeholder="report.md"
                />
                <select
                  className="va-select"
                  aria-label={`Deliverable ${idx + 1} kind`}
                  disabled={isLocked}
                  value={deliv.format}
                  onChange={e => updateDeliverable(idx, { format: e.target.value as DeliverableFormat })}
                >
                  {FORMAT_OPTIONS.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
                {!isLocked && (draft.deliverables?.length ?? 0) > 1 && (
                  <button
                    type="button"
                    className="va-btn va-btn-ghost va-btn-sm"
                    onClick={() =>
                      setDraft(prev => ({
                        ...prev,
                        deliverables: (prev.deliverables ?? []).filter((_, i) => i !== idx),
                      }))
                    }
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <h2 className="va-section-title">Acceptance criteria</h2>
              <div className="va-hint">Every criterion must pass for a submission to become eligible for winner selection.</div>
            </div>
            {!isLocked && (
              <button
                type="button"
                className="va-btn va-btn-sm"
                onClick={() =>
                  setDraft(prev => ({
                    ...prev,
                    criteria: [
                      ...(prev.criteria ?? []),
                      {
                        id: `criterion-${(prev.criteria?.length ?? 0) + 1}`,
                        description: "",
                        deliverable: prev.deliverables?.[0]?.name ?? "",
                        method: "sponsor-review@1",
                      },
                    ],
                  }))
                }
              >
                Add criterion
              </button>
            )}
          </div>

          <div className="va-stack">
            {(draft.criteria ?? []).map((crit, idx) => {
              const adapter = adapters.find(item => item.id === crit.method);
              return (
                <div key={idx} className="va-pane-soft" style={{ padding: 16 }}>
                  <div className="va-grid-3" style={{ marginBottom: 12 }}>
                    <div className="va-field">
                      <label className="va-label" htmlFor={`criterion-${idx}-id`}>Criterion ID</label>
                      <input
                        id={`criterion-${idx}-id`}
                        className="va-input va-mono"
                        disabled={isLocked}
                        value={crit.id}
                        onChange={e => updateCriterion(idx, { id: e.target.value })}
                      />
                    </div>
                    <div className="va-field">
                      <label className="va-label" htmlFor={`criterion-${idx}-deliverable`}>Target deliverable</label>
                      <select
                        id={`criterion-${idx}-deliverable`}
                        className="va-select va-mono"
                        disabled={isLocked}
                        value={crit.deliverable}
                        onChange={e => updateCriterion(idx, { deliverable: e.target.value })}
                      >
                        {(draft.deliverables ?? []).map(d => (
                          <option key={d.name} value={d.name}>{d.name}</option>
                        ))}
                      </select>
                    </div>
                    <div className="va-field">
                      <label className="va-label" htmlFor={`criterion-${idx}-method`}>Verification method</label>
                      <select
                        id={`criterion-${idx}-method`}
                        className="va-select"
                        disabled={isLocked}
                        value={crit.method}
                        onChange={e => {
                          const method = e.target.value as AdapterId;
                          updateCriterion(idx, { method });
                          // Settings of one method mean nothing to another.
                          const config = startingConfig(method, environments, isChangeSet(crit.deliverable));
                          setConfigTextByIdx(prev => ({ ...prev, [idx]: config ? JSON.stringify(config, null, 2) : "" }));
                        }}
                      >
                        {adapters.map(item => (
                          <option key={item.id} value={item.id} disabled={!item.available || !fits(item, crit.deliverable)}>
                            {item.title}{!item.available ? " (unavailable here)" : !fits(item, crit.deliverable) ? " (not for this kind of deliverable)" : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {adapter && (
                    <div className="va-hint" style={{ marginBottom: 10 }}>
                      {adapter.description} {adapter.configHelp && !hasCheckFields(adapter.id) ? `· ${adapter.configHelp}` : ""}
                      {!adapter.available && adapter.unavailableReason ? ` (${adapter.unavailableReason})` : ""}
                    </div>
                  )}

                  <div className="va-field" style={{ marginBottom: 10 }}>
                    <label className="va-label" htmlFor={`criterion-${idx}-description`}>Description</label>
                    <input
                      id={`criterion-${idx}-description`}
                      className="va-input"
                      disabled={isLocked}
                      value={crit.description}
                      onChange={e => updateCriterion(idx, { description: e.target.value })}
                      placeholder="Explain precisely what constitutes passing this check."
                    />
                  </div>

                  {hasCheckFields(crit.method) && (
                    <CheckFields id={`criterion-${idx}`} method={crit.method} changeSet={isChangeSet(crit.deliverable)} value={configTextByIdx[idx] ?? ""} environments={environments} task={task} disabled={isLocked}
                      onChange={value => setConfigTextByIdx(prev => ({ ...prev, [idx]: value }))} />
                  )}

                  {crit.method !== "sponsor-review@1" && !hasCheckFields(crit.method) && (
                    <div className="va-field">
                      <label className="va-label" htmlFor={`criterion-${idx}-config`}>Adapter configuration (JSON, optional)</label>
                      <textarea
                        id={`criterion-${idx}-config`}
                        className="va-textarea va-mono"
                        rows={3}
                        disabled={isLocked}
                        value={configTextByIdx[idx] ?? ""}
                        onChange={e => setConfigTextByIdx(prev => ({ ...prev, [idx]: e.target.value }))}
                        placeholder='{"schema": ...} or leave blank for defaults'
                      />
                    </div>
                  )}

                  {!isLocked && (draft.criteria?.length ?? 0) > 1 && (
                    <div style={{ marginTop: 10, textAlign: "right" }}>
                      <button
                        type="button"
                        className="va-btn va-btn-ghost va-btn-sm"
                        onClick={() => {
                          setDraft(prev => ({ ...prev, criteria: (prev.criteria ?? []).filter((_, i) => i !== idx) }));
                          // Settings are kept by position, so those below move up with their criteria.
                          setConfigTextByIdx(prev => Object.fromEntries(Object.entries(prev).filter(([at]) => Number(at) !== idx).map(([at, value]) => [Number(at) > idx ? Number(at) - 1 : at, value])));
                        }}
                      >
                        Remove criterion
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {runsCommands && <SetupPanel setup={setup} error={setupError} locked={isLocked} busy={saving} onRun={() => void handleSetupCheck()} />}

          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <button type="button" className="va-btn" onClick={() => setStep(2)}>← Back</button>
            <button type="button" className="va-btn va-btn-primary" onClick={() => setStep(4)}>Next: Selection & schedule →</button>
          </div>
        </div>
      )}

      {/* Step 3: Selection Rule, Capacity, Windows & Participation Limits */}
      {step === 4 && (
        <div className="va-pane va-pane-pad va-stack">
          <div className="va-grid-2">
            <div className="va-field">
              <label className="va-label" htmlFor="draft-selection">Winner selection method</label>
              <select
                id="draft-selection"
                className="va-select"
                disabled={isLocked}
                value={draft.selection?.method ?? "sponsor-choice"}
                onChange={e =>
                  setDraft(prev => ({
                    ...prev,
                    selection: {
                      ...prev.selection,
                      method: e.target.value as NonNullable<AgreementDraft["selection"]>["method"],
                    },
                  }))
                }
              >
                <option value="first-valid">First valid eligible submission</option>
                <option value="best-measured">Best measured metric</option>
                <option value="sponsor-choice">Sponsor choice among eligible submissions</option>
              </select>
            </div>

            <div className="va-field">
              <label className="va-label" htmlFor="draft-capacity">Maximum concurrent slots</label>
              <input
                id="draft-capacity"
                type="number"
                min={1}
                max={50}
                className="va-input va-num"
                disabled={isLocked}
                value={draft.capacity ?? 5}
                onChange={e => setDraft(prev => ({ ...prev, capacity: Number(e.target.value) }))}
              />
            </div>
          </div>

          {draft.selection?.method === "best-measured" && (
            <div className="va-grid-2">
              <div className="va-field">
                <label className="va-label" htmlFor="draft-metric">Metric identifier</label>
                <input
                  id="draft-metric"
                  className="va-input va-mono"
                  disabled={isLocked}
                  value={draft.selection.metric ?? ""}
                  onChange={e => setDraft(prev => ({ ...prev, selection: { ...prev.selection!, metric: e.target.value } }))}
                  placeholder="latency_ms or score"
                />
              </div>
              <div className="va-field">
                <label className="va-label" htmlFor="draft-direction">Optimization direction</label>
                <select
                  id="draft-direction"
                  className="va-select"
                  disabled={isLocked}
                  value={draft.selection.direction ?? "min"}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      selection: { ...prev.selection!, direction: e.target.value as "min" | "max" },
                    }))
                  }
                >
                  <option value="min">Lower is better (min)</option>
                  <option value="max">Higher is better (max)</option>
                </select>
              </div>
            </div>
          )}

          <div className="va-field">
            <label className="va-label" htmlFor="draft-rules">Selection tie-breaking or preference guidance (optional)</label>
            <textarea
              id="draft-rules"
              className="va-textarea"
              rows={2}
              disabled={isLocked}
              value={draft.selection?.rules ?? ""}
              onChange={e => setDraft(prev => ({ ...prev, selection: { ...prev.selection!, rules: e.target.value } }))}
            />
          </div>

          <div className="va-grid-3">
            <div className="va-field">
              <label className="va-label" htmlFor="draft-deadline">Submission deadline</label>
              <input
                id="draft-deadline"
                type="datetime-local"
                className="va-input"
                disabled={isLocked}
                value={toDatetimeLocalValue(draft.submissionDeadline)}
                onChange={e => {
                  const parsed = new Date(e.target.value);
                  if (!Number.isNaN(parsed.getTime())) {
                    setDraft(prev => ({ ...prev, submissionDeadline: parsed.toISOString() }));
                  }
                }}
              />
            </div>

            <div className="va-field">
              <label className="va-label" htmlFor="draft-review-hours">Sponsor review window (hours)</label>
              <input
                id="draft-review-hours"
                type="number"
                min={1}
                max={336}
                className="va-input va-num"
                disabled={isLocked}
                value={draft.reviewHours ?? 24}
                onChange={e => setDraft(prev => ({ ...prev, reviewHours: Number(e.target.value) }))}
              />
            </div>

            <div className="va-field">
              <label className="va-label" htmlFor="draft-challenge-hours">Challenge window (hours)</label>
              <input
                id="draft-challenge-hours"
                type="number"
                min={1}
                max={336}
                className="va-input va-num"
                disabled={isLocked}
                value={draft.challengeHours ?? 24}
                onChange={e => setDraft(prev => ({ ...prev, challengeHours: Number(e.target.value) }))}
              />
            </div>
          </div>

          <div style={{ paddingTop: 12, borderTop: "1px solid var(--va-border)" }} className="va-stack-sm">
            <div>
              <h3 className="va-section-title" style={{ fontSize: 14 }}>Taking part</h3>
              <div className="va-hint">Sealed into the agreement at commitment and applied to every credential of an account. Leave blank for the defaults.</div>
            </div>
            <div className="va-grid-3">
            <div className="va-field">
              <label className="va-label" htmlFor="draft-res-minutes">Reservation length (minutes)</label>
              <input
                id="draft-res-minutes"
                type="number"
                min={5}
                max={10080}
                className="va-input va-num"
                disabled={isLocked}
                value={draft.participation?.reservationMinutes ?? ""}
                placeholder="30"
                onChange={e => setParticipation({ reservationMinutes: e.target.value ? Number(e.target.value) : undefined })}
              />
              <span className="va-hint">How long a reserved slot is held, at most until the submission deadline.</span>
            </div>
            <div className="va-field">
              <label className="va-label" htmlFor="draft-max-res">Reservations per account</label>
              <input
                id="draft-max-res"
                type="number"
                min={1}
                max={1000}
                className="va-input va-num"
                disabled={isLocked}
                value={draft.participation?.maxReservationsPerAccount ?? ""}
                placeholder="No limit"
                onChange={e => setParticipation({ maxReservationsPerAccount: e.target.value ? Number(e.target.value) : undefined })}
              />
              <span className="va-hint">Counts released and lapsed reservations too.</span>
            </div>
            <div className="va-field">
              <label className="va-label" htmlFor="draft-cooldown">Cool-down before reserving again (minutes)</label>
              <input
                id="draft-cooldown"
                type="number"
                min={1}
                max={1440}
                className="va-input va-num"
                disabled={isLocked}
                value={draft.participation?.cooldownMinutes ?? ""}
                placeholder="None"
                onChange={e => setParticipation({ cooldownMinutes: e.target.value ? Number(e.target.value) : undefined })}
              />
              <span className="va-hint">After a released or lapsed reservation.</span>
            </div>
            <div className="va-field">
              <label className="va-label" htmlFor="draft-max-revisions">Submissions per participant</label>
              <input
                id="draft-max-revisions"
                type="number"
                min={1}
                max={10}
                className="va-input va-num"
                disabled={isLocked}
                value={draft.participation?.maxRevisions ?? ""}
                placeholder="1"
                onChange={e => setParticipation({ maxRevisions: e.target.value ? Number(e.target.value) : undefined })}
              />
              <span className="va-hint">With more than one, participants can correct their work until the deadline, and you can ask them for changes. Each attempt is checked and tells them more about hidden checks.</span>
            </div>
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <button type="button" className="va-btn" onClick={() => setStep(3)}>← Back</button>
            <button type="button" className="va-btn va-btn-primary" onClick={() => setStep(5)}>Next: Reviewers, reward & commit →</button>
          </div>
        </div>
      )}

      {/* Step 4: Reviewers, Reward, Commit & Escrow Funding */}
      {step === 5 && (
        <div className="va-split-wide">
          <div className="va-pane va-pane-pad va-stack">
            <h2 className="va-section-title">Escrow reward & independent reviewers</h2>

            <div className="va-field" style={{ maxWidth: 300 }}>
              <label className="va-label" htmlFor="draft-reward">
                Reward amount ({tokenConfig.symbol})
              </label>
              <input
                id="draft-reward"
                className="va-input va-num"
                disabled={isLocked}
                value={rewardInput}
                onChange={e => handleRewardChange(e.target.value)}
                placeholder="1500.00"
              />
              {draft.rewardAtomic && (
                <span className="va-hint va-mono">Base units: {draft.rewardAtomic}</span>
              )}
            </div>

            <div className="va-grid-2">
              <div className="va-field">
                <label className="va-label" htmlFor="draft-primary">Primary independent reviewer</label>
                <select
                  id="draft-primary"
                  className="va-select"
                  disabled={isLocked}
                  value={draft.primaryReviewerId ?? ""}
                  onChange={e => setDraft(prev => ({ ...prev, primaryReviewerId: e.target.value }))}
                >
                  <option value="">Select primary reviewer…</option>
                  {reviewers.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.name}{r.walletLinked ? "" : " (has not linked a wallet yet)"}
                    </option>
                  ))}
                </select>
              </div>
              <div className="va-field">
                <label className="va-label" htmlFor="draft-backup">Backup independent reviewer</label>
                <select
                  id="draft-backup"
                  className="va-select"
                  disabled={isLocked}
                  value={draft.backupReviewerId ?? ""}
                  onChange={e => setDraft(prev => ({ ...prev, backupReviewerId: e.target.value }))}
                >
                  <option value="">Select backup reviewer…</option>
                  {reviewers.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.name}{r.walletLinked ? "" : " (has not linked a wallet yet)"}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {reviewers.length < 2 && (
              <div className="va-callout" data-tone="warn">
                <div>At least two distinct eligible independent reviewers with linked wallets are required before committing an agreement.</div>
              </div>
            )}

            {!isLocked && (
              <div className="va-stack-sm" style={{ paddingTop: 14, borderTop: "1px solid var(--va-border)" }}>
                <div className="va-label">Commitment readiness</div>
                {readiness.ready ? (
                  <StatusIndicator label="Ready to commit immutable manifest" tone="pass" />
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 18, color: "var(--va-warn)", fontSize: 13 }}>
                    {readiness.issues.map(issue => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                )}
                <div className="va-actions-row" style={{ marginTop: 8 }}>
                  <button type="button" className="va-btn" onClick={() => setStep(4)}>← Back</button>
                  <button
                    type="button"
                    className="va-btn va-btn-primary"
                    disabled={saving || !readiness.ready}
                    onClick={() => void handleCommit()}
                  >
                    {saving ? "Committing…" : "Commit immutable agreement"}
                  </button>
                </div>
              </div>
            )}

            {task && task.state === "committed" && (
              <div className="va-stack" style={{ paddingTop: 14, borderTop: "1px solid var(--va-border)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <h3 className="va-section-title">Commitment & escrow funding</h3>
                  <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={() => void handleLoadManifest()}>
                    Inspect manifest JSON
                  </button>
                </div>

                {task.reviewerAcceptance && (
                  <div className="va-grid-2">
                    {(["primary", "backup"] as const).map(stage => {
                      const id = stage === "primary" ? task.draft.primaryReviewerId : task.draft.backupReviewerId;
                      const acceptedAt = task.reviewerAcceptance![stage];
                      return (
                        <div key={stage} className="va-pane-soft" style={{ padding: 12 }}>
                          <div className="va-kv-label">{stage === "primary" ? "Primary reviewer" : "Backup reviewer"}</div>
                          <div style={{ fontWeight: 600 }}>{reviewers.find(item => item.id === id)?.name ?? id}</div>
                          <div style={{ marginTop: 4 }}>
                            <StatusIndicator label={acceptedAt ? `Accepted ${formatShortTimestamp(acceptedAt)}` : "Pending acceptance"} tone={acceptedAt ? "pass" : "warn"} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {task.reviewerAcceptance && (!task.reviewerAcceptance.primary || !task.reviewerAcceptance.backup) && (
                  <div className="va-hint">Funding opens once both reviewers accept the appointment from their Account & wallet page.</div>
                )}

                <div className="va-pane-soft va-stack-sm" style={{ padding: 14 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span className="va-label">Escrow funding status</span>
                    <StatusIndicator
                      label={fundingStatus ? FUNDING_LABELS[fundingStatus.status] : task.lifecycle.label}
                      tone={fundingStatus ? (fundingStatus.status === "awaiting-funding" || fundingStatus.status === "awaiting-confirmation" ? "warn" : "pass") : phaseTone(task.lifecycle.phase)}
                    />
                  </div>
                  {fundingStatus && (
                    <div className="va-hint">
                      Network: {fundingStatus.label ? `${fundingStatus.label} · ` : ""}{formatChainLabel(fundingStatus.chainId)}
                      {fundingStatus.escrowKey ? ` · Key ${fundingStatus.escrowKey.slice(0, 12)}…` : ""}
                    </div>
                  )}
                  {!settlementReady && (
                    <div className="va-callout" data-tone="warn">
                      <div>On-chain settlement profile is not configured on this server. Funding transactions require a live settlement configuration.</div>
                    </div>
                  )}
                  {fundingStep && (
                    <div className="va-callout" data-tone="infra">
                      <div>Wallet funding step in progress: <strong>{fundingStep}</strong></div>
                    </div>
                  )}
                  <div className="va-actions-row">
                    {task.actions.fund && (
                      <button
                        type="button"
                        className="va-btn va-btn-primary"
                        disabled={saving || !settlementReady}
                        onClick={() => void handleFund()}
                      >
                        {saving ? "Processing wallet transaction…" : "Approve & fund escrow"}
                      </button>
                    )}
                    {task.actions.abandon && (
                      <button
                        type="button"
                        className="va-btn va-btn-danger"
                        disabled={saving}
                        onClick={() => void handleAbandon()}
                      >
                        Abandon unfunded agreement
                      </button>
                    )}
                  </div>
                </div>

                {manifestJson && (
                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                      <span className="va-label">Committed canonical manifest</span>
                      <CopyTextButton value={manifestJson} label="Copy JSON" />
                    </div>
                    <pre className="va-code-block" style={{ maxHeight: 280 }}>{manifestJson}</pre>
                  </div>
                )}
              </div>
            )}
          </div>

          <aside className="va-pane-soft va-pane-pad va-stack-sm va-sticky">
            <h3 className="va-section-title">Agreement summary</h3>
            <div className="va-kv-list">
              <div>
                <div className="va-kv-label">Deliverables</div>
                <div className="va-kv-val va-num">{draft.deliverables?.length ?? 0}</div>
              </div>
              <div>
                <div className="va-kv-label">Criteria</div>
                <div className="va-kv-val va-num">{draft.criteria?.length ?? 0}</div>
              </div>
              <div>
                <div className="va-kv-label">Slots</div>
                <div className="va-kv-val va-num">{draft.capacity ?? "—"}</div>
              </div>
              <div>
                <div className="va-kv-label">Deadline</div>
                <div className="va-kv-val va-num">{formatShortTimestamp(draft.submissionDeadline)}</div>
              </div>
            </div>
            {task?.committedAt && (
              <div className="va-hint">Committed at {formatShortTimestamp(task.committedAt)}. Terms are immutable after commitment.</div>
            )}
            {task?.policies && (
              <div className="va-hint" style={{ paddingTop: 8, borderTop: "1px solid var(--va-border)" }}>
                Policy set <span className="va-mono">{task.policies.set}</span>: {task.policies.settlement.summary}
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
