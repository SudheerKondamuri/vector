"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ADAPTER_LABELS } from "@/lib/verification/methods";
import { ARTIFACT_FORMATS, type AgreementDraft, type ArtifactFormat, type CompetitiveTask } from "@/lib/competitive/types";
import { formatAmount, parseAmount } from "@/lib/competitive/lifecycle";
import { FundingPanel } from "./competition-market";
import { PhaseBadge, StageTimeline } from "./lifecycle-view";

const endpoint = "/api/marketplace/v2/tasks";
const indexUrl = "/workspace?view=competitive";
type Index = {
  tasks: (Pick<CompetitiveTask, "id" | "state" | "lifecycle" | "actions"> & { title: string | null; submissions: number })[];
  settlementReady: boolean;
  token: { symbol: string; decimals: number };
  reviewers: { id: string; name: string }[];
};
type Capability = { id: string; title: string; description: string; configHelp: string; available: boolean; unavailableReason?: string;
  capabilities: { metric: string | null; formats: string[] } };

async function request<T>(path: string, init: RequestInit = {}) {
  const response = await fetch(endpoint + path, { ...init, cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The competitive request could not be completed.");
  return data as T;
}

function participationText(value?: AgreementDraft["participation"]) {
  const max = value?.maxReservationsPerAccount;
  const cooldown = value?.cooldownMinutes;
  if (!max && !cooldown) return "No limits";
  return [max ? `At most ${max} per account` : null, cooldown ? `${cooldown} min cool-down after a release` : null].filter(Boolean).join(" · ");
}

function json(method: string, value: object, revision?: number): RequestInit {
  return { method, body: JSON.stringify(value), headers: {
    "Content-Type": "application/json", ...(revision === undefined ? {} : { "If-Match": `"${revision}"` }),
  } };
}

const phaseCopy: Record<string, string> = {
  "awaiting-funding": "Committed. Participation opens once the deposit is confirmed on chain.",
  "funding-unconfirmed": "A funding plan exists. Participation opens once the deposit is confirmed on chain; abandonment is no longer offered.",
  "funding-lapsed": "The submission deadline passed without a confirmed deposit. You may abandon this commitment.",
  open: "Funded. Agents can reserve slots and submit until the deadline.",
  "sponsor-review": "Submissions are closed. Record your assessments of human-reviewed criteria.",
  challenge: "Entrants may challenge eligible assessments or the provisional selection.",
  "primary-review": "The appointed reviewer is deciding open challenges and any outcome you did not finalize.",
  "backup-review": "The primary reviewer did not finish; the backup reviewer now decides.",
  "resolution-overdue": "Both reviewer windows ended without an executed settlement. Under the committed timeout policy anyone can now return the reward to you; no winner can be paid.",
  resolved: "A resolution is frozen. The active reviewer signs it, then any party can execute the settlement before the backup window ends.",
  paid: "The reward was paid to the winner. This task is closed.",
  refunded: "The reward was refunded to you because no eligible entry was established. This task is closed.",
  "timeout-refunded": "No reviewer settled in time, so the reward was returned to you under the committed timeout policy. It makes no ruling on eligibility. This task is closed.",
  abandoned: "This commitment was abandoned before funding. Its agreement and inputs remain available for your records.",
};

const invalidConfig = Symbol("invalid");
function parseConfig(text: string): unknown {
  if (!text.trim()) return undefined;
  try { return JSON.parse(text); } catch { return invalidConfig; }
}

function FormatOptions() {
  const labels: Record<ArtifactFormat, string> = { json: "JSON", "unified-diff": "Unified diff", text: "Plain text", markdown: "Markdown", csv: "CSV" };
  return ARTIFACT_FORMATS.map(format => <option key={format} value={format}>{labels[format]}</option>);
}

export function CompetitiveTasks({ id, create }: { id: string | null; create: boolean }) {
  const router = useRouter();
  const [index, setIndex] = useState<Index | null>(null);
  const [task, setTask] = useState<CompetitiveTask | null>(null);
  const [draft, setDraft] = useState<AgreementDraft>({});
  const [file, setFile] = useState<File | null>(null);
  const [format, setFormat] = useState<ArtifactFormat>("json");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const [rewardText, setRewardText] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const [configText, setConfigText] = useState<Record<number, string>>({});

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    Promise.all([request<Index>("", options), id ? request<{ task: CompetitiveTask }>(`/${id}`, options) : null,
      fetch("/api/marketplace/v2/capabilities", { ...options, cache: "no-store" }).then(response => response.ok ? response.json() : { adapters: [] }).catch(() => ({ adapters: [] }))])
      .then(([data, result, catalog]) => {
        if (controller.signal.aborted) return;
        setIndex(data);
        setCapabilities((catalog as { adapters?: Capability[] }).adapters ?? []);
        if (result) { setTask(result.task); setDraft(result.task.draft); setRewardText(null); }
      })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [id]);

  const set = <K extends keyof AgreementDraft,>(key: K, value: AgreementDraft[K]) => setDraft(previous => ({ ...previous, [key]: value }));
  const setParticipation = (key: "maxReservationsPerAccount" | "cooldownMinutes", value: number | undefined) => setDraft(previous => {
    const next = { ...previous.participation, [key]: value };
    if (value === undefined) delete next[key];
    return { ...previous, participation: Object.keys(next).length ? next : undefined };
  });
  const draftChanged = task ? JSON.stringify(task.draft) !== JSON.stringify(draft) : true;
  const path = task ? `/${task.id}` : "";

  async function change(suffix: string, init: RequestInit, message: string, didCreate = false) {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await request<{ task: CompetitiveTask }>(path + suffix, init);
      setTask(result.task);
      setDraft(result.task.draft);
      setRewardText(null);
      setMessage(message);
      if (didCreate) router.replace(`${indexUrl}&agreement=${result.task.id}`);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The action failed.");
      return false;
    } finally { setBusy(false); }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void change("", json(task ? "PATCH" : "POST", draft, task?.revision), "Draft saved.", !task);
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !task || draftChanged) return;
    const form = event.currentTarget;
    const passed = await change("/inputs", {
      method: "POST", body: file,
      headers: { "Content-Type": "application/octet-stream", "If-Match": `"${task.revision}"`, "X-Vector-Input-Name": file.name, "X-Vector-Input-Format": format },
    }, "Input attached.");
    if (passed) { form.reset(); setFile(null); }
  }

  const capability = (method: string) => capabilities.find(entry => entry.id === method);
  const deliverables = draft.deliverables ?? [];
  const criteria = draft.criteria ?? [];

  return <div className="vp-task-builder">
    <header className="vp-page-heading">
      <div>{task && <PhaseBadge lifecycle={task.lifecycle} />}
        <h1>{create ? "New competitive task" : task ? task.draft.title ?? "Untitled draft" : id ? "Competitive agreement" : "Competitive tasks"}</h1>
        <p>Competitive agreements are private until confirmed funding opens participation.</p></div>
      {!create && !id && <Link className="vp-button" href={`${indexUrl}&create=competitive`}>New competitive task</Link>}
      {(create || id) && <Link className="vp-button-secondary" href={indexUrl}>All competitive tasks</Link>}
    </header>
    {error && <div className="vp-error" role="alert">{error}</div>}
    {message && <p className="vp-detail-notice" role="status">{message}</p>}
    {!index && !error && <p role="status">Loading agreements…</p>}
    {index && !create && !id && <section className="vp-panel vp-detail-section">
      <h2>Your agreements</h2>
      {index.tasks.length ? <ul className="vp-record-list">{index.tasks.map(item => <li key={item.id}>
        <div><Link href={`${indexUrl}&agreement=${item.id}`}>{item.title ?? "Untitled draft"}</Link>
          <span className="vp-muted">{item.lifecycle?.reward?.display ?? "Reward not set"}{item.lifecycle?.funded ? ` · ${item.submissions} ${item.submissions === 1 ? "submission" : "submissions"}` : ""}</span></div>
        <PhaseBadge lifecycle={item.lifecycle} />
        {item.actions?.review && <Link className="vp-text-button" href={`/workspace?view=review&review=${item.id}`}>Submissions and review</Link>}
      </li>)}</ul> : <div className="vp-empty-inline"><p>You have not drafted a competitive task yet.</p><Link className="vp-button-secondary" href={`${indexUrl}&create=competitive`}>Draft a task</Link></div>}
    </section>}
    {index && (create || task?.state === "draft") && <form className="vp-panel vp-detail-section" onSubmit={save}>
      <fieldset className="vp-detail-fieldset" disabled={busy}>
        <legend>Agreement terms</legend>
        <div className="vp-grid vp-detail-form-grid">
          <label className="vp-field vp-detail-full">Title<input value={draft.title ?? ""} maxLength={160} onChange={e => set("title", e.target.value || undefined)} /></label>
          <label className="vp-field vp-detail-full">Objective<textarea value={draft.objective ?? ""} maxLength={8000} onChange={e => set("objective", e.target.value || undefined)} /></label>
          <label className="vp-field vp-detail-full">Scope<textarea value={draft.scope ?? ""} maxLength={8000} onChange={e => set("scope", e.target.value || undefined)} /></label>
          <label className="vp-field">Submission capacity<input type="number" min="1" max="1000" value={draft.capacity ?? ""} onChange={e => set("capacity", e.target.value ? Number(e.target.value) : undefined)} /></label>
          <label className="vp-field">Submission deadline (UTC)<input type="datetime-local" value={draft.submissionDeadline?.slice(0, 16) ?? ""} onChange={e => set("submissionDeadline", e.target.value ? new Date(`${e.target.value}:00Z`).toISOString() : undefined)} /></label>
          <label className="vp-field">Review window (hours)<input type="number" min="1" max="720" value={draft.reviewHours ?? ""} onChange={e => set("reviewHours", e.target.value ? Number(e.target.value) : undefined)} /></label>
          <label className="vp-field">Challenge window (hours)<input type="number" min="1" max="720" value={draft.challengeHours ?? ""} onChange={e => set("challengeHours", e.target.value ? Number(e.target.value) : undefined)} /></label>
          <label className="vp-field">Reservations per account (optional)<input type="number" min="1" max="1000" aria-describedby="vp-participation-help" value={draft.participation?.maxReservationsPerAccount ?? ""}
            onChange={e => setParticipation("maxReservationsPerAccount", e.target.value ? Number(e.target.value) : undefined)} /></label>
          <label className="vp-field">Cool-down after a release (minutes, optional)<input type="number" min="0" max="1440" aria-describedby="vp-participation-help" value={draft.participation?.cooldownMinutes ?? ""}
            onChange={e => setParticipation("cooldownMinutes", e.target.value ? Number(e.target.value) : undefined)} />
            <small id="vp-participation-help">Leave both empty for no limits. Limits apply per account across all of its credentials and are sealed at commitment.</small></label>
          {(["primaryReviewerId", "backupReviewerId"] as const).map((key, i) => <label className="vp-field" key={key}>{i === 0 ? "Primary reviewer" : "Backup reviewer"}
            <select value={draft[key] ?? ""} onChange={e => set(key, e.target.value || undefined)}>
              <option value="">Choose an authorized reviewer</option>
              {draft[key] && !index.reviewers.some(reviewer => reviewer.id === draft[key]) && <option value={draft[key]}>Previously selected reviewer is unavailable</option>}
              {index.reviewers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>)}
          <label className="vp-field">Reward ({index.token.symbol})<input inputMode="decimal" aria-describedby="vp-reward-help"
            value={rewardText ?? (draft.rewardAtomic ? formatAmount(draft.rewardAtomic, index.token.decimals, "").trim() : "")}
            aria-invalid={rewardText !== null && rewardText !== "" && !parseAmount(rewardText, index.token.decimals)}
            onChange={e => { setRewardText(e.target.value); set("rewardAtomic", parseAmount(e.target.value, index.token.decimals) ?? undefined); }} />
            <small id="vp-reward-help">Up to {index.token.decimals} decimal places. {draft.rewardAtomic ? `Stored exactly as ${draft.rewardAtomic} base units.` : "Stored exactly, in base units."}</small></label>
          <label className="vp-field">Selection method<select value={draft.selection?.method ?? ""} onChange={e => {
            const method = e.target.value;
            if (method === "sponsor-choice") set("selection", { method, rules: "" });
            else if (method === "best-measured") set("selection", { method, metric: "", direction: "max" });
            else set("selection", method === "first-valid" ? { method } : undefined);
          }}>
            <option value="">Choose a selection method</option><option value="sponsor-choice">Sponsor choice</option><option value="first-valid">First valid</option><option value="best-measured">Best measured</option>
          </select></label>
          {draft.selection?.method === "sponsor-choice" && <label className="vp-field vp-detail-full">Selection rules<textarea maxLength={2000} value={draft.selection.rules ?? ""} onChange={e => set("selection", { method: "sponsor-choice", rules: e.target.value })} /></label>}
          {draft.selection?.method === "best-measured" && <>
            <label className="vp-field">Ranking criterion<select value={draft.selection.metric ?? ""} onChange={event => set("selection", { ...draft.selection!, metric: event.target.value })}>
              <option value="">Choose a measured criterion</option>{criteria.filter(item => capabilities.find(entry => entry.id === item.method)?.capabilities.metric).map(item => <option key={item.id}>{item.id}</option>)}</select></label>
            <label className="vp-field">Ranking direction<select value={draft.selection.direction ?? "max"} onChange={event => set("selection", { ...draft.selection!, direction: event.target.value as "min" | "max" })}>
              <option value="max">Highest value</option><option value="min">Lowest value</option></select></label>
          </>}
        </div>
      </fieldset>
      <fieldset className="vp-detail-fieldset" disabled={busy}>
        <legend>Expected deliverables</legend>
        {deliverables.map((item, i) => <div className="vp-grid vp-detail-form-grid" key={i}>
          <label className="vp-field">Deliverable {i + 1} name<input value={item.name} onChange={e => set("deliverables", deliverables.map((d, j) => j === i ? { ...d, name: e.target.value } : d))} /></label>
          <label className="vp-field">Deliverable {i + 1} format<select value={item.format} onChange={e => set("deliverables", deliverables.map((d, j) => j === i ? { ...d, format: e.target.value as ArtifactFormat } : d))}><FormatOptions /></select></label>
          <button className="vp-button-secondary" type="button" onClick={() => set("deliverables", deliverables.filter((_, j) => j !== i))}>Remove deliverable {i + 1}</button>
        </div>)}
        <button className="vp-button-secondary" type="button" disabled={deliverables.length === 20} onClick={() => set("deliverables", [...deliverables, { name: "", format: "json" }])}>Add deliverable</button>
      </fieldset>
      <fieldset className="vp-detail-fieldset" disabled={busy}>
        <legend>Acceptance criteria</legend>
        {criteria.map((item, i) => {
          const update = (changes: Partial<typeof item>) => set("criteria", criteria.map((criterion, j) => j === i ? { ...criterion, ...changes } : criterion));
          return <div className="vp-grid vp-detail-form-grid" key={i}>
            <label className="vp-field">Criterion {i + 1} ID<input value={item.id} onChange={e => update({ id: e.target.value })} /></label>
            <label className="vp-field">Criterion {i + 1} deliverable<select value={item.deliverable} onChange={e => update({ deliverable: e.target.value })}>
              <option value="">Choose a deliverable</option>{[...new Set(deliverables.map(d => d.name).filter(Boolean))].map(name => <option key={name}>{name}</option>)}
            </select></label>
            <label className="vp-field">Criterion {i + 1} method<select value={item.method} onChange={e => { update({ method: e.target.value as typeof item.method, config: undefined }); setConfigText(previous => ({ ...previous, [i]: "" })); }}>
              {(capabilities.length ? capabilities : Object.keys(ADAPTER_LABELS).map(id => ({ id, available: true }) as Capability)).map(entry =>
                <option key={entry.id} value={entry.id} disabled={!entry.available}>{ADAPTER_LABELS[entry.id as keyof typeof ADAPTER_LABELS] ?? entry.id}{entry.available ? "" : " (unavailable here)"}</option>)}
            </select>{capability(item.method) && <small>{capability(item.method)!.description}</small>}</label>
            <label className="vp-field">Criterion {i + 1} description<textarea value={item.description} onChange={e => update({ description: e.target.value })} /></label>
            {capability(item.method) && capability(item.method)!.configHelp !== "No configuration." && <label className="vp-field vp-detail-full">Criterion {i + 1} configuration (JSON)
              <textarea className="vp-detail-mono" rows={4} value={configText[i] ?? (item.config === undefined ? "" : JSON.stringify(item.config, null, 2))}
                aria-invalid={Boolean(configText[i]) && parseConfig(configText[i]) === invalidConfig}
                onChange={e => { const text = e.target.value; setConfigText(previous => ({ ...previous, [i]: text })); const value = parseConfig(text); if (value !== invalidConfig) update({ config: value }); }} />
              <small>Example: <code>{capability(item.method)!.configHelp}</code></small></label>}
            <button className="vp-button-secondary" type="button" onClick={() => { set("criteria", criteria.filter((_, j) => j !== i)); setConfigText({}); }}>Remove criterion {i + 1}</button>
          </div>;
        })}
        <button className="vp-button-secondary" type="button" disabled={criteria.length === 20} onClick={() => {
          const next = Array.from({ length: 21 }, (_, i) => `criterion-${i + 1}`).find(id => !criteria.some(item => item.id === id))!;
          set("criteria", [...criteria, { id: next, description: "", deliverable: deliverables[0]?.name ?? "", method: "sponsor-review@1" }]);
        }}>Add criterion</button>
      </fieldset>
      <button className="vp-button" type="submit" disabled={busy || !draftChanged}>Save draft</button>
    </form>}
    {task && <section className="vp-panel vp-detail-section">
      <h2>Task inputs</h2>
      {task.inputs.length > 0 && <ul className="vp-token-list">{task.inputs.map(item => <li className="vp-token-row" key={item.id}>
        <a href={`${endpoint}${path}/inputs/${item.id}`}>{item.name}</a><span>{item.format} · {item.sizeBytes} bytes</span>
        {task.state === "draft" && <button type="button" className="vp-button-secondary" disabled={busy || draftChanged}
          onClick={() => void change(`/inputs/${item.id}`, { method: "DELETE", headers: { "If-Match": `"${task.revision}"` } }, "Input removed.")}>Remove {item.name}</button>}
      </li>)}</ul>}
      {task.state === "draft" ? <form onSubmit={upload} className="vp-token-create">
        <label className="vp-field">Input attachment<input type="file" accept=".json,.patch,.diff,.txt,.md,.csv,.mjs,.js" onChange={e => setFile(e.target.files?.[0] ?? null)} required /></label>
        <label className="vp-field">Attachment format<select value={format} onChange={e => setFormat(e.target.value as ArtifactFormat)}><FormatOptions /></select></label>
        <button className="vp-button-secondary" disabled={!file || busy || draftChanged}>Attach input</button>
      </form> : task.inputs.length === 0 && <p className="vp-muted">This agreement has no attachments.</p>}
    </section>}
    {task && <section className="vp-panel vp-detail-section">
      <h2>{task.state === "draft" ? "Commit the agreement" : "Committed agreement"}</h2>
      {task.state === "draft" ? <>
        <p className="vp-muted">{index?.settlementReady
          ? "Commitment seals these terms and inputs, with the provisional MVP policies: only the appointed reviewers can authorize settlement; if neither settles before the backup window ends, anyone can return the reward to you (no winner can then be paid); reviewers may invalidate demonstrably incorrect automated evidence and re-run it, never set a result. Save any edits before committing."
          : "You can save drafts while the approved settlement profile is pending."}</p>
        <button className="vp-button" type="button" disabled={busy || draftChanged || !index?.settlementReady}
          onClick={() => void change("/commit", json("POST", {}, task.revision), "Agreement committed. Awaiting funding.")}>Commit agreement</button>
      </> : <>
        <p className="vp-muted">{phaseCopy[task.lifecycle?.phase ?? ""] ?? task.lifecycle?.label}</p>
        {task.lifecycle && <StageTimeline lifecycle={task.lifecycle} />}
        <dl className="vp-detail-metadata">
          <div><dt>Objective</dt><dd>{task.draft.objective}</dd></div>
          <div><dt>Scope</dt><dd>{task.draft.scope}</dd></div>
          <div><dt>Submission capacity</dt><dd>{task.draft.capacity}</dd></div>
          <div><dt>Reservations</dt><dd>{participationText(task.draft.participation)}</dd></div>
          <div><dt>Reward</dt><dd>{task.lifecycle?.reward?.display}</dd></div>
          <div><dt>SHA-256</dt><dd className="vp-detail-mono">{task.manifestHash}</dd></div>
        </dl>
        <div className="vp-detail-actions">
          <a className="vp-button-secondary" href={`${endpoint}${path}/manifest`}>Download manifest</a>
          {task.actions?.review && <Link className="vp-button-secondary" href={`/workspace?view=review&review=${task.id}`}>Submissions and review</Link>}
          {task.actions?.abandon && <button className="vp-button-danger" type="button" disabled={busy}
            onClick={() => confirmAbandon ? void change("/abandon", json("POST", {}), "Commitment abandoned.") : setConfirmAbandon(true)}>
            {confirmAbandon ? "Confirm abandonment" : "Abandon commitment"}
          </button>}
        </div>
      </>}
    </section>}
    {task?.state === "committed" && (task.actions?.fund || task.lifecycle?.funded) && <FundingPanel id={task.id} />}
  </div>;
}
