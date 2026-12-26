"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TERM_LIMITS } from "@/lib/competitive/policies";
import { formatAmount, parseAmount } from "@/lib/competitive/lifecycle";
import { isServiceUnavailableError, vectorApi, VectorApiError } from "@/lib/app-data/client";
import { draftToSave, formatShortTimestamp, renameCriterion, renameDeliverable, validateDraftReadiness } from "@/lib/app-data/selectors";
import type {
  AdapterCapability,
  AdapterId,
  AgreementDraft,
  DeliverableFormat,
  ReviewerOption,
  SponsoredTaskDetail,
  TokenDisplayConfig,
} from "@/lib/app-data/types";
import { isLarge } from "@/lib/work/formats";
import { useVectorApp } from "./app-provider";
import { ComposerMaterials } from "./composer-materials";
import { CheckFields, hasCheckFields, runsCommands, startingConfig } from "./check-fields";
import { CopyTerms, FundingStep } from "./funding-step";
import { ModeField, TimeAndTries, withMode } from "./participation-fields";
import { PaymentTerms, SettlingFields } from "./settling-fields";
import { SetupPanel, setupIssue, useSetupCheck } from "./setup-check";
import { availableTemplates, TASK_TEMPLATES, type TaskTemplate } from "@/lib/app-data/templates";
import { phaseTone, ServiceConnectionNotice, StatusIndicator } from "./status-primitives";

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

/** A name for a new row that none of the others has. */
function free(name: (number: number) => string, taken: string[] = []) {
  let number = taken.length + 1;
  while (taken.includes(name(number))) number++;
  return name(number);
}

/** What the checks measure, by the name that the server gives it. */
const MEASURED: Record<string, string> = {
  elements: "number of entries", rows: "number of rows", value: "the measured value", words: "number of words", "changed-lines": "number of changed lines", "passed-tests": "number of tests passed",
  mismatches: "number of differences", "passed-commands": "number of commands that succeed", "passed-cases": "number of cases that match", score: "the score",
};

/** A follow-up task that has not been written yet: its materials are there, and everything else starts like a new task. */
const unwritten = (task: SponsoredTaskDetail | null) => task?.state === "draft" && Boolean(task.continues) && !task.draft.deliverables;
function followUpDraft(task: SponsoredTaskDetail): AgreementDraft {
  const change = task.materials.some(item => item.kind === "repository") && TASK_TEMPLATES.find(item => item.id === "repository-change")!.draft;
  return { ...emptyDraft(), ...(change ? structuredClone(change) : {}), objective: "", scope: "", ...task.draft };
}

/** `at`: the part that a link opens. Without one, a draft opens at its start. */
export function TaskComposer({ taskId, at, onBack }: { taskId: string | null; at?: string | null; onBack: () => void }) {
  const { notify, reportTokenConfig } = useVectorApp();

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
  const mode = draft.participation?.mode ?? "open";
  const [appliedTemplate, setAppliedTemplate] = useState<string | null>(null);
  /** Replaces the brief, deliverables, criteria and selection of the unsaved draft; schedule, reward and reviewers are kept. */
  const applyTemplate = (template: TaskTemplate) => {
    setDraft(prev => {
      const next = { ...prev, ...structuredClone(template.draft), ...(task ? { title: prev.title } : {}) };
      // A template that ranks results or lets the sponsor choose needs several participants.
      return next.selection?.method === "first-valid" || !prev.participation?.mode ? next : withMode(next, "open");
    });
    const configs: Record<number, string> = {};
    template.draft.criteria?.forEach((criterion, index) => {
      if (criterion.config !== undefined) configs[index] = JSON.stringify(criterion.config, null, 2);
    });
    setConfigTextByIdx(configs);
    setAppliedTemplate(template.id);
  };
  const [tokenConfig, setTokenConfig] = useState<TokenDisplayConfig>({ symbol: "TOKEN", decimals: 6 });
  const [settlementReady, setSettlementReady] = useState<boolean>(false);
  const [attestor, setAttestor] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [environments, setEnvironments] = useState<string[]>([]);
  const [publicTasks, setPublicTasks] = useState(false);
  const [configTextByIdx, setConfigTextByIdx] = useState<Record<number, string>>({});

  // The same function for every render: the funding step loads again whenever this changes.
  const showTask = useCallback((next: SponsoredTaskDetail) => setTask(shown => shown?.id === next.id ? next : shown), []);

  const loadContext = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    setConflict(false);
    try {
      const [metaRes, capRes] = await Promise.all([
        vectorApi.listSponsoredTasks(),
        vectorApi.listCapabilities(),
      ]);
      setReviewers(metaRes.reviewers);
      setTokenConfig(metaRes.token);
      setSettlementReady(metaRes.settlementReady);
      setAttestor(metaRes.attestor);
      reportTokenConfig(metaRes.token);
      setAdapters(capRes.adapters);
      setEnvironments(capRes.environments);
      setPublicTasks(capRes.publicBrowsing);

      if (taskId) {
        const detailRes = await vectorApi.getSponsoredTask(taskId);
        setTask(detailRes.task);
        const loaded = unwritten(detailRes.task) ? followUpDraft(detailRes.task) : detailRes.task.draft;
        setDraft(loaded);
        setRewardInput(atomicToInputText(detailRes.task.draft.rewardAtomic, metaRes.token.decimals));
        const cfgMap: Record<number, string> = {};
        (loaded.criteria ?? []).forEach((c, idx) => {
          if (c.config !== undefined) cfgMap[idx] = JSON.stringify(c.config, null, 2);
        });
        setConfigTextByIdx(cfgMap);

        if (detailRes.task.state === "committed") setStep(5);
      }
    } catch (err) {
      setLoadError({
        message: err instanceof Error ? err.message : "The draft could not be loaded.",
        unavailable: isServiceUnavailableError(err),
      });
    } finally {
      setLoading(false);
    }
  }, [reportTokenConfig, taskId]);

  /** The draft that this page created. Its address changes with it, but there is nothing to load again. */
  const created = useRef<string | null>(null);
  useEffect(() => {
    if (taskId && created.current === taskId) return;
    setStep(at === "reviewers" ? 5 : 1);
    void loadContext();
  }, [at, loadContext, taskId]);

  const isLocked = task !== null && task.state !== "draft";

  const handleRewardChange = (val: string) => {
    setRewardInput(val);
    const parsed = parseAmount(val, tokenConfig.decimals);
    setDraft(prev => ({ ...prev, rewardAtomic: parsed ?? "" }));
  };

  const hasRepository = task?.materials.some(item => item.kind === "repository") ?? false;
  const { setup, error: setupError, setSetup } = useSetupCheck(task);
  // Only checks that run commands can be tried on the original repository.
  const triable = (draft.criteria ?? []).some(item => runsCommands(item.method));
  const readiness = useMemo(() => {
    const { issues } = validateDraftReadiness(draft, hasRepository, attestor !== null, adapters);
    const untried = triable ? setupIssue(setup) : null;
    return { issues: untried ? [...issues, untried] : issues, ready: !issues.length && !untried };
  }, [draft, hasRepository, attestor, triable, setup, adapters]);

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

  /** `forFiles`: a file needs a saved draft to belong to. A check may still wait for that very file, so it can be saved later. */
  const handleSaveDraft = async (forFiles = false): Promise<SponsoredTaskDetail | null> => {
    setActionError(null);
    setFieldErrors({});
    setConflict(false);
    let prepared: AgreementDraft | null = null;
    try {
      prepared = parseCriteriaConfigs();
    } catch {
      if (!forFiles) {
        setActionError("The settings of one of the checks are not valid JSON. See step 3.");
        return null;
      }
    }

    setSaving(true);
    let unfinished = prepared === null;
    try {
      const create = async () => {
        if (prepared) try { return await vectorApi.createTaskDraft(draftToSave(prepared)); }
        catch (err) { if (!forFiles || !(err instanceof VectorApiError) || err.status !== 400) throw err; }
        unfinished = true;
        return vectorApi.createTaskDraft(draftToSave({ ...draft, criteria: undefined }));
      };
      const res = task ? await vectorApi.updateTaskDraft(task.id, task.revision, draftToSave(prepared!)) : await create();
      if (!task) {
        // Reloading or sharing the page then leads back to this draft.
        created.current = res.task.id;
        window.history.replaceState(null, "", `/workspace?view=compose&task=${encodeURIComponent(res.task.id)}`);
      }
      setTask(res.task);
      if (!unfinished) setDraft(res.task.draft);
      notify(task ? `Draft saved (rev ${res.task.revision}).` : unfinished ? "Draft created. The checks are not saved yet." : "Draft created.");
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

  const handleDelete = async () => {
    if (!task || !window.confirm("Delete this draft? Its text and its files cannot be brought back.")) return;
    setActionError(null);
    setSaving(true);
    try {
      await vectorApi.deleteDraft(task.id, task.revision);
      notify("Draft deleted.");
      onBack();
    } catch (err) {
      if (err instanceof VectorApiError && err.code === "revision-conflict") setConflict(true);
      setActionError(err instanceof Error ? err.message : "The draft could not be deleted.");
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
      notify("The terms are fixed.");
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

  /** Whether a check can judge what the deliverable holds. Files of any type are judged by people. */
  const fits = (adapter: AdapterCapability, deliverable: string) => {
    const format = draft.deliverables?.find(item => item.name === deliverable)?.format;
    return !format || adapter.id === "sponsor-review@1" || (adapter.capabilities.formats as string[]).includes(format);
  };

  const formatOf = (deliverable: string) => draft.deliverables?.find(item => item.name === deliverable)?.format;
  /** What a check produces as a number, which can decide who wins. */
  const measured = (method: string) => adapters.find(item => item.id === method)?.capabilities.metric;
  const candidates = (draft.criteria ?? []).filter(item => measured(item.method));

  const updateCriterion = (
    index: number,
    patch: Partial<{ description: string; deliverable: string; method: AdapterId }>,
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
          title={loadError.unavailable ? "Tasks are unavailable right now" : "This draft cannot be opened"}
          message={loadError.message}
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
            {task ? <StatusIndicator label={task.lifecycle.label} tone={phaseTone(task.lifecycle.phase)} /> : <span>Unsaved draft</span>}
          </div>
        </div>

        <div className="va-actions-row">
          {!isLocked && task && (
            <button type="button" className="va-btn va-btn-ghost" onClick={() => void handleDelete()} disabled={saving}>
              Delete draft
            </button>
          )}
          {!isLocked && (
            <button type="button" className="va-btn" onClick={() => void handleSaveDraft()} disabled={saving}>
              {saving ? "Saving…" : "Save draft"}
            </button>
          )}
        </div>
      </div>

      {conflict && (
        <div className="va-callout" data-tone="warn" role="alert">
          <div>
            <div className="va-callout-title">This draft was changed somewhere else</div>
            <div>Load the saved version before you go on. What you typed here since then is lost.</div>
          </div>
          <button type="button" className="va-btn va-btn-sm" onClick={() => void loadContext()}>
            Load the saved version
          </button>
        </div>
      )}

      {actionError && !conflict && (
        <div className="va-callout" data-tone="fail" role="alert">
          <div>{actionError}</div>
        </div>
      )}

      {task?.state === "abandoned" && (
        <section className="va-pane va-pane-pad va-stack-sm">
          <h2 className="va-section-title">You cancelled this task</h2>
          <p className="va-hint" style={{ margin: 0, maxWidth: "68ch" }}>Nobody can take part in it. The terms below stay on record. To use them again, copy them into a new draft.</p>
          <div><CopyTerms task={task} label="Copy into a new draft" onError={setActionError} /></div>
        </section>
      )}

      {task?.state === "committed" && (
        <>
          <FundingStep task={task} reviewers={reviewers} settlementReady={settlementReady} onTask={showTask} />
          <h2 className="va-section-title" style={{ marginTop: 16 }}>The terms</h2>
        </>
      )}

      {/* Steps */}
      <nav className="va-steps" aria-label="Steps">
        {(
          [
            [1, "Brief"],
            [2, "Materials"],
            [3, "Deliverables & checks"],
            [4, "Selection & schedule"],
            [5, "Reward and reviewers"],
          ] as const
        ).map(([num, label]) => (
          <button
            key={num}
            type="button"
            className="va-step-btn"
            aria-current={step === num ? "step" : undefined}
            onClick={() => setStep(num)}
          >
            <span className="va-step-num">{num}</span>
            <span style={{ fontSize: 13, fontWeight: 500 }}>{label}</span>
          </button>
        ))}
      </nav>

      {step === 1 && (
        <div className="va-pane va-pane-pad va-stack">
          {(!task || unwritten(task)) && (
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
              placeholder="What should be done, in one line"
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
              placeholder="What is wrong or missing today, and what should be true when the work is done."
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
              placeholder="What participants may change or use, and what they should leave alone."
            />
            <span className="va-hint">{publicTasks ? "Anyone on the internet" : "Anyone with an account"} can read this page of your task while it is open. Put confidential details in files that only participants can read.</span>
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="button" className="va-btn va-btn-primary" onClick={() => setStep(2)}>
              Next: Materials →
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <>
          <ComposerMaterials
            task={task}
            work={draft.work ?? { access: "open" }}
            locked={isLocked}
            ensureTask={async () => task ?? handleSaveDraft(true)}
            onTask={setTask}
            onWork={work => setDraft(prev => ({ ...prev, work }))}
            onConflict={() => setConflict(true)}
          />
          <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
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
                        { name: free(number => `artifact-${number}.json`, prev.deliverables?.map(item => item.name)), format: "json" },
                      ],
                    }))
                  }
                >
                  Add deliverable
                </button>
              )}
            </div>

            {(draft.deliverables ?? []).map((deliv, idx) => (
              <div key={idx} className="va-deliverable-fields">
                <input
                  className="va-input va-mono"
                  disabled={isLocked}
                  value={deliv.name}
                  onChange={e => setDraft(prev => renameDeliverable(prev, idx, e.target.value))}
                  aria-label={`Deliverable ${idx + 1} name`}
                  placeholder="report.md"
                />
                <select
                  className="va-select"
                  aria-label={`Deliverable ${idx + 1} kind`}
                  disabled={isLocked}
                  value={deliv.format}
                  onChange={e => setDraft(prev => ({ ...prev, deliverables: prev.deliverables!.map((item, i) => i === idx ? { ...item, format: e.target.value as DeliverableFormat } : item) }))}
                >
                  {FORMAT_OPTIONS.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
                {!isLocked && (draft.deliverables?.length ?? 0) > 1 && (
                  <button
                    type="button"
                    className="va-btn va-btn-ghost va-btn-sm"
                    aria-label={`Remove deliverable ${idx + 1}`}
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
                        id: free(number => `criterion-${number}`, prev.criteria?.map(item => item.id)),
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
                <div key={idx} className="va-pane-soft" style={{ padding: 16 }} role="group" aria-label={`Criterion ${idx + 1}`}>
                  <div className="va-grid-3" style={{ marginBottom: 12 }}>
                    <div className="va-field">
                      <label className="va-label" htmlFor={`criterion-${idx}-id`}>Criterion ID</label>
                      <input
                        id={`criterion-${idx}-id`}
                        className="va-input va-mono"
                        disabled={isLocked}
                        value={crit.id}
                        onChange={e => setDraft(prev => renameCriterion(prev, idx, e.target.value))}
                      />
                    </div>
                    <div className="va-field">
                      <label className="va-label" htmlFor={`criterion-${idx}-deliverable`}>Target deliverable</label>
                      <select
                        id={`criterion-${idx}-deliverable`}
                        className="va-select va-mono"
                        disabled={isLocked}
                        value={formatOf(crit.deliverable) ? crit.deliverable : ""}
                        onChange={e => updateCriterion(idx, { deliverable: e.target.value })}
                      >
                        {!formatOf(crit.deliverable) && <option value="" disabled>Choose a deliverable</option>}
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
                          const config = startingConfig(method, environments, formatOf(crit.deliverable) === "change-set");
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
                      {adapter.description}
                      {!adapter.available && adapter.unavailableReason ? ` (${adapter.unavailableReason})` : ""}
                    </div>
                  )}

                  <div className="va-field" style={{ marginBottom: 10 }}>
                    <label className="va-label" htmlFor={`criterion-${idx}-description`}>Description</label>
                    <textarea
                      id={`criterion-${idx}-description`}
                      className="va-textarea"
                      style={{ minHeight: 62 }}
                      rows={2}
                      disabled={isLocked}
                      value={crit.description}
                      onChange={e => updateCriterion(idx, { description: e.target.value.replace(/\n+/g, " ") })}
                      placeholder="Explain precisely what constitutes passing this check."
                    />
                  </div>

                  {hasCheckFields(crit.method) && (
                    <CheckFields id={`criterion-${idx}`} method={crit.method} format={formatOf(crit.deliverable)} value={configTextByIdx[idx] ?? ""} environments={environments} task={task} disabled={isLocked}
                      onChange={value => setConfigTextByIdx(prev => ({ ...prev, [idx]: value }))} />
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

          {triable && <SetupPanel setup={setup} error={setupError} locked={isLocked} busy={saving} onRun={() => void handleSetupCheck()} />}

          <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <button type="button" className="va-btn" onClick={() => setStep(2)}>← Back</button>
            <button type="button" className="va-btn va-btn-primary" onClick={() => setStep(4)}>Next: Selection & schedule →</button>
          </div>
        </div>
      )}

      {/* Step 3: Selection Rule, Capacity, Windows & Participation Limits */}
      {step === 4 && (
        <div className="va-pane va-pane-pad va-stack">
          <ModeField mode={mode} disabled={isLocked} onChange={next => setDraft(prev => withMode(prev, next))} />
          {mode !== "open" && <p className="va-hint" style={{ margin: 0 }}>The first submission that meets every requirement receives the reward. Requirements that you judge yourself count too.</p>}

          {mode === "open" && <>
          <div className="va-grid-2">
            <div className="va-field">
              <label className="va-label" htmlFor="draft-selection">Who wins</label>
              <select
                id="draft-selection"
                className="va-select"
                disabled={isLocked}
                value={draft.selection?.method ?? ""}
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
                {!draft.selection?.method && <option value="" disabled>Choose</option>}
                <option value="first-valid">The first submission that meets every requirement</option>
                <option value="best-measured">The best measured result</option>
                <option value="sponsor-choice">My choice among those that meet every requirement</option>
              </select>
            </div>

            <div className="va-field">
              <label className="va-label" htmlFor="draft-capacity">Participants at once</label>
              <input
                id="draft-capacity"
                type="number"
                min={1}
                max={TERM_LIMITS.capacity[1]}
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
                <label className="va-label" htmlFor="draft-metric">Result that decides</label>
                <select
                  id="draft-metric"
                  className="va-select"
                  disabled={isLocked}
                  value={candidates.some(item => item.id === draft.selection!.metric) ? draft.selection.metric : ""}
                  onChange={e => setDraft(prev => ({ ...prev, selection: { ...prev.selection!, metric: e.target.value } }))}
                >
                  <option value="">{candidates.length ? "Choose a check" : "No check in step 3 measures anything yet"}</option>
                  {candidates.map(item => <option key={item.id} value={item.id}>{item.id}: {MEASURED[measured(item.method)!] ?? "its result"}</option>)}
                </select>
              </div>
              <div className="va-field">
                <label className="va-label" htmlFor="draft-direction">Which result is best</label>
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
                  <option value="min">The lowest</option>
                  <option value="max">The highest</option>
                </select>
              </div>
            </div>
          )}

          {draft.selection?.method === "sponsor-choice" && <div className="va-field">
            <label className="va-label" htmlFor="draft-rules">How you will choose</label>
            <textarea
              id="draft-rules"
              className="va-textarea"
              rows={2}
              disabled={isLocked}
              value={draft.selection?.rules ?? ""}
              onChange={e => setDraft(prev => ({ ...prev, selection: { ...prev.selection!, rules: e.target.value } }))}
            />
            <div className="va-hint">Participants read this before they start, and can contest a choice that does not follow it.</div>
          </div>}
          </>}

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
                max={TERM_LIMITS.reviewHours[1]}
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
                max={TERM_LIMITS.challengeHours[1]}
                className="va-input va-num"
                disabled={isLocked}
                value={draft.challengeHours ?? 24}
                onChange={e => setDraft(prev => ({ ...prev, challengeHours: Number(e.target.value) }))}
              />
            </div>
          </div>

          <div style={{ paddingTop: 12, borderTop: "1px solid var(--va-border)" }} className="va-stack-sm">
            <div>
              <h3 className="va-section-title" style={{ fontSize: 14 }}>Time and attempts</h3>
              <div className="va-hint">Fixed when you commit the agreement, and the same for everybody.</div>
            </div>
            <TimeAndTries terms={draft.participation ?? {}} disabled={isLocked} onChange={setParticipation} />
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <button type="button" className="va-btn" onClick={() => setStep(3)}>← Back</button>
            <button type="button" className="va-btn va-btn-primary" onClick={() => setStep(5)}>Next: Reward and reviewers →</button>
          </div>
        </div>
      )}

      {/* Step 4: Reviewers, Reward, Commit & Escrow Funding */}
      {step === 5 && (
        <div className="va-split-wide">
          <div className="va-pane va-pane-pad va-stack">
            <h2 className="va-section-title">Reward and reviewers</h2>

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

            <SettlingFields draft={draft} reviewers={reviewers} attestor={attestor} disabled={isLocked} onChange={value => setDraft(prev => ({ ...prev, ...value }))} />
            {!isLocked && <PaymentTerms draft={draft} attestor={attestor} />}

            {!isLocked && (
              <div className="va-stack-sm" style={{ paddingTop: 14, borderTop: "1px solid var(--va-border)" }}>
                <div className="va-label">Before you commit</div>
                {readiness.ready ? (
                  <p style={{ margin: 0, color: "var(--va-pass)", fontSize: 13 }}>Everything is there. After this, the terms cannot change.</p>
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
                    {saving ? "Committing…" : "Commit the agreement"}
                  </button>
                </div>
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
                <div className="va-kv-label">Who does it</div>
                <div className="va-kv-val va-num">{mode === "open" ? `Up to ${draft.capacity ?? "—"} at once` : mode === "claim" ? "One, first come" : "One, chosen by you"}</div>
              </div>
              <div>
                <div className="va-kv-label">Deadline</div>
                <div className="va-kv-val va-num">{formatShortTimestamp(draft.submissionDeadline)}</div>
              </div>
            </div>
            {task?.committedAt && (
              <div className="va-hint">Fixed on {formatShortTimestamp(task.committedAt)}. The terms cannot change any more.</div>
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
