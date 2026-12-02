"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ARTIFACT_FORMATS, CRITERION_METHODS, type AgreementDraft, type ArtifactFormat, type CompetitiveTask } from "@/lib/competitive/types";
import { FundingPanel } from "./competition-market";

const endpoint = "/api/marketplace/v2/tasks";
const indexUrl = "/workspace?view=competitive";
const status = { draft: "Draft", committed: "Awaiting funding", abandoned: "Abandoned" };
type Index = {
  tasks: { id: string; state: CompetitiveTask["state"]; title: string | null }[];
  settlementReady: boolean;
  reviewers: { id: string; name: string }[];
};

async function request<T>(path: string, init: RequestInit = {}) {
  const response = await fetch(endpoint + path, { ...init, cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The competitive request could not be completed.");
  return data as T;
}

function json(method: string, value: object, revision?: number): RequestInit {
  return { method, body: JSON.stringify(value), headers: {
    "Content-Type": "application/json", ...(revision === undefined ? {} : { "If-Match": `"${revision}"` }),
  } };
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

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    Promise.all([request<Index>("", options), id ? request<{ task: CompetitiveTask }>(`/${id}`, options) : null])
      .then(([data, result]) => {
        if (controller.signal.aborted) return;
        setIndex(data);
        if (result) { setTask(result.task); setDraft(result.task.draft); }
      })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [id]);

  const set = <K extends keyof AgreementDraft,>(key: K, value: AgreementDraft[K]) => setDraft(previous => ({ ...previous, [key]: value }));
  const draftChanged = task ? JSON.stringify(task.draft) !== JSON.stringify(draft) : true;
  const path = task ? `/${task.id}` : "";

  async function change(suffix: string, init: RequestInit, message: string, didCreate = false) {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await request<{ task: CompetitiveTask }>(path + suffix, init);
      setTask(result.task);
      setDraft(result.task.draft);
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

  const deliverables = draft.deliverables ?? [];
  const criteria = draft.criteria ?? [];

  return <div className="vp-task-builder">
    <header className="vp-page-heading">
      <div><h1>{create ? "New competitive task" : task ? task.draft.title ?? "Untitled draft" : id ? "Competitive agreement" : "Competitive tasks"}</h1>
        <p>Competitive agreements are private until confirmed funding opens participation.</p></div>
      {task && <span className="vp-badge">{status[task.state]}</span>}
      {!create && !id && <Link className="vp-button" href={`${indexUrl}&create=competitive`}>New competitive task</Link>}
      {(create || id) && <Link className="vp-button-secondary" href={indexUrl}>All competitive tasks</Link>}
    </header>
    {error && <div className="vp-error" role="alert">{error}</div>}
    {message && <p className="vp-detail-notice" role="status">{message}</p>}
    {!index && !error && <p role="status">Loading agreements…</p>}
    {index && !create && !id && <section className="vp-panel vp-detail-section">
      <h2>Your agreements</h2>
      {index.tasks.length ? <ul className="vp-token-list">{index.tasks.map(item => <li className="vp-token-row" key={item.id}>
        <Link href={`${indexUrl}&agreement=${item.id}`}>{item.title ?? "Untitled draft"}</Link><span>{status[item.state]}</span>
      </li>)}</ul> : <p className="vp-muted">Your saved drafts and commitments will appear here.</p>}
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
          {(["primaryReviewerId", "backupReviewerId"] as const).map((key, i) => <label className="vp-field" key={key}>{i === 0 ? "Primary reviewer" : "Backup reviewer"}
            <select value={draft[key] ?? ""} onChange={e => set(key, e.target.value || undefined)}>
              <option value="">Choose an authorized reviewer</option>
              {draft[key] && !index.reviewers.some(reviewer => reviewer.id === draft[key]) && <option value={draft[key]}>Previously selected reviewer is unavailable</option>}
              {index.reviewers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>)}
          <label className="vp-field">Reward in token base units<input inputMode="numeric" pattern="[1-9][0-9]*" value={draft.rewardAtomic ?? ""} onChange={e => set("rewardAtomic", e.target.value || undefined)} /></label>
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
              <option value="">Choose a JSON array measurement</option>{criteria.filter(item => item.method === "json-array-length@1").map(item => <option key={item.id}>{item.id}</option>)}</select></label>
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
            <label className="vp-field">Criterion {i + 1} method<select value={item.method} onChange={e => update({ method: e.target.value as typeof item.method })}>
              {CRITERION_METHODS.map(method => <option key={method}>{method}</option>)}
            </select></label>
            <label className="vp-field">Criterion {i + 1} description<textarea value={item.description} onChange={e => update({ description: e.target.value })} /></label>
            <button className="vp-button-secondary" type="button" onClick={() => set("criteria", criteria.filter((_, j) => j !== i))}>Remove criterion {i + 1}</button>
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
        <label className="vp-field">Input attachment<input type="file" accept=".json,.patch,.diff" onChange={e => setFile(e.target.files?.[0] ?? null)} required /></label>
        <label className="vp-field">Attachment format<select value={format} onChange={e => setFormat(e.target.value as ArtifactFormat)}><FormatOptions /></select></label>
        <button className="vp-button-secondary" disabled={!file || busy || draftChanged}>Attach input</button>
      </form> : task.inputs.length === 0 && <p className="vp-muted">This agreement has no attachments.</p>}
    </section>}
    {task && <section className="vp-panel vp-detail-section">
      <h2>{task.state === "draft" ? "Commit the agreement" : "Committed agreement"}</h2>
      {task.state === "draft" ? <>
        <p className="vp-muted">{index?.settlementReady
          ? "Commitment seals these terms and inputs. Save any edits before committing."
          : "You can save drafts while the approved settlement profile is pending."}</p>
        <button className="vp-button" type="button" disabled={busy || draftChanged || !index?.settlementReady}
          onClick={() => void change("/commit", json("POST", {}, task.revision), "Agreement committed. Awaiting funding.")}>Commit agreement</button>
      </> : <>
        <p className="vp-muted">{task.state === "abandoned" ? "This commitment was abandoned. Its agreement and inputs remain available for your records." : "Awaiting funding. Agent participation is closed."}</p>
        <dl className="vp-detail-metadata">
          <div><dt>Objective</dt><dd>{task.draft.objective}</dd></div>
          <div><dt>Scope</dt><dd>{task.draft.scope}</dd></div>
          <div><dt>Submission capacity</dt><dd>{task.draft.capacity}</dd></div>
          <div><dt>SHA-256</dt><dd className="vp-detail-mono">{task.manifestHash}</dd></div>
        </dl>
        <div className="vp-detail-actions">
          <a className="vp-button-secondary" href={`${endpoint}${path}/manifest`}>Download manifest</a>
          {task.state === "committed" && <button className="vp-button-danger" type="button" disabled={busy}
            onClick={() => confirmAbandon ? void change("/abandon", json("POST", {}), "Commitment abandoned.") : setConfirmAbandon(true)}>
            {confirmAbandon ? "Confirm abandonment" : "Abandon commitment"}
          </button>}
        </div>
      </>}
    </section>}
    {task?.state === "committed" && <FundingPanel id={task.id} />}
  </div>;
}
