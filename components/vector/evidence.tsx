"use client";

import { useId, useRef, useState } from "react";
import { CheckCircle2, CircleAlert, Download, FileCode2, RefreshCw, Search, ShieldCheck, Terminal, XCircle } from "lucide-react";
import type { EvidenceDiagnosis } from "@/lib/vector/evidence";
import type { VectorRunResult } from "@/lib/vector/runner";
import type { VectorReplayComparison, VectorTaskDetail } from "@/lib/vector/types";
import { Badge, Busy, CopyButton, Empty, Notice, RequestError, date, message, request } from "./ui";
import styles from "./evidence.module.css";

type Comparison = { diagnosis: EvidenceDiagnosis; matches: boolean; differences: string[] };
type ComparisonResponse = Comparison & { record: VectorReplayComparison; duplicate: boolean };
type ImportedReplay = { filename: string; result: VectorRunResult; comparison: Comparison; comparedAt: string; record: VectorReplayComparison };
type EvidenceProps = { detail: VectorTaskDetail; onRefresh?: () => void | Promise<void> };

const diagnoses: { id: EvidenceDiagnosis; title: string; explanation: string; next: string }[] = [
  { id: "input-policy-mismatch", title: "Inputs and policy", explanation: "Manifest, artifact or source commitments differ.", next: "Obtain the bundle for this exact submission and verify its externally recorded root before replaying." },
  { id: "missing-material", title: "Required materials", explanation: "The replay reports unavailable inputs or dependencies.", next: "Restore the committed inputs and prepare the exact dependency installation or image. Keep the incomplete result for review." },
  { id: "environment-mismatch", title: "Execution environment", explanation: "The recorded environments differ.", next: "Compare architecture, compiler, seed, locale, timezone and image digest. Recreate the committed environment before replaying." },
  { id: "inconclusive", title: "Completed execution", explanation: "At least one execution did not establish a conclusive result.", next: "Inspect both execution reasons and raw logs. Resolve the reported infrastructure issue; if the review deadline arrives, use the committed adjudication policy." },
  { id: "check-disagreement", title: "Checks, metrics and outputs", explanation: "Verdicts, check records, deterministic metrics or significant raw outputs disagree.", next: "Compare the original and replayed result files. Preserve differing outputs and link any objection to a funded acceptance criterion in Review." },
];

function tone(outcome?: string): "good" | "bad" | "warn" {
  return outcome === "passed" ? "good" : outcome === "failed" ? "bad" : "warn";
}

function saveFile(content: string, filename: string, type = "application/json;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function saveJson(value: unknown, filename: string) { saveFile(JSON.stringify(value, null, 2), filename); }
function shellArgument(value: string) { return `'${value.replaceAll("'", "'\\''")}'`; }

/** Each final commitment starts a fresh local import session; saved records come from task history. */
export function VectorEvidence(props: EvidenceProps) {
  const { task } = props.detail;
  return <EvidenceWorkspace key={`${task.id}:${task.submission?.id ?? "empty"}:${task.submission?.evidenceRoot ?? "pending"}`} {...props} />;
}

function EvidenceWorkspace({ detail, onRefresh }: EvidenceProps) {
  const { task, role } = detail;
  const submission = task.submission;
  const latest = submission?.runs.at(-1);
  const [selectedAttempt, setSelectedAttempt] = useState<number | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [permissionError, setPermissionError] = useState(false);
  const [notice, setNotice] = useState("");
  const [imported, setImported] = useState<ImportedReplay | null>(null);
  const [sessionRecords, setSessionRecords] = useState<VectorReplayComparison[]>([]);
  const [importError, setImportError] = useState("");
  const activeRequest = useRef(false);
  const fieldId = useId();
  const finalAvailable = Boolean(submission?.evidenceRoot && latest && submission.job.status === "complete");
  const committed = Boolean(task.chain?.submitted && !task.syncError);
  const selectedIndex = Math.min(selectedAttempt ?? (submission?.runs.length ?? 0) - 1, (submission?.runs.length ?? 0) - 1);
  const selected = submission?.runs[selectedIndex];
  const recordsById = new Map<string, VectorReplayComparison>();
  for (const record of [...(task.replayComparisons ?? []), ...sessionRecords]) {
    if (record.submissionId === submission?.id && record.evidenceRoot === submission?.evidenceRoot) recordsById.set(record.id, record);
  }
  const savedComparisons = [...recordsById.values()].sort((a, b) => b.at.localeCompare(a.at));
  const currentComparison = imported?.comparison ?? savedComparisons[0];

  async function perform(name: string, run: () => Promise<void>) {
    if (activeRequest.current) return;
    activeRequest.current = true;
    setBusy(name); setError(""); setNotice(""); setPermissionError(false);
    try { await run(); }
    catch (cause) {
      setError(message(cause));
      setPermissionError(cause instanceof RequestError && [401, 403].includes(cause.status));
    } finally { activeRequest.current = false; setBusy(""); }
  }

  async function download(path: string, filename: string, label: string) {
    await perform(label, async () => {
      // Download the authenticated response bytes, preserving the immutable envelope.
      const response = await fetch(`/api/vector${path}`, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new RequestError(body.error || "This export could not be downloaded. Try again.", response.status);
      }
      saveFile(await response.text(), filename);
      setNotice(`${label} download prepared.`);
    });
  }

  async function compareFile(file: File) {
    setImportError("");
    setImported(null);
    await perform("compare", async () => {
      try {
        if (file.size > 1024 * 1024 - 16) throw new Error("Choose a replay result smaller than 1 MiB. Export result.json, not the complete evidence bundle.");
        const raw = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
        let parsed: unknown;
        try { parsed = JSON.parse(raw); } catch { throw new Error("The file is not valid JSON. Choose the result file produced by the replay command."); }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !("outcome" in parsed)) throw new Error("Choose an execution result JSON file, not an evidence bundle or CLI status response.");
        // Keep duplicate keys and numeric spellings intact for the server's strict parser.
        const comparison = await request<ComparisonResponse>(`/submissions/${submission!.id}/compare`, undefined, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: `{"replayed":${raw}}`,
        });
        if (!["matching", ...diagnoses.map(item => item.id)].includes(comparison.diagnosis) || typeof comparison.matches !== "boolean" || !Array.isArray(comparison.differences) || !comparison.differences.every(item => typeof item === "string")) throw new Error("The comparison response is incomplete. Retry or contact the workspace operator.");
        if (!comparison.record || comparison.record.submissionId !== submission!.id || comparison.record.evidenceRoot !== submission!.evidenceRoot || comparison.record.source !== "participant-import") throw new Error("The comparison could not be confirmed in this task’s history. Refresh evidence before retrying.");
        setSessionRecords(previous => [...previous.filter(record => record.id !== comparison.record.id), comparison.record]);
        setImported({ filename: file.name, result: parsed as VectorRunResult, comparison: { diagnosis: comparison.diagnosis, matches: comparison.matches, differences: comparison.differences }, comparedAt: new Date().toISOString(), record: comparison.record });
        setNotice(comparison.duplicate ? "This participant’s identical result is already recorded. Its existing comparison is shown below." : "Replay comparison saved to the task’s review history.");
      } catch (cause) { setImportError(message(cause)); throw cause; }
    });
  }

  const refreshButton = onRefresh && <button type="button" className="vx-button vx-button-quiet" disabled={!!busy} onClick={() => void perform("refresh", async () => { await onRefresh(); setNotice("Evidence status refreshed."); })}>{busy === "refresh" ? <Busy text="Refreshing…" /> : <><RefreshCw size={15} aria-hidden="true" />Refresh evidence</>}</button>;

  if (!submission) return <div className={styles.workspace}>
    {error && <Notice error>{error}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    <Empty title="Waiting for the final artifact" action={refreshButton}>
      {role === "agent" ? "Upload your final patch from Overview. The worker will record checks, metrics and logs here before you commit the submission on chain." : "The assigned agent has not uploaded a final patch. Its verification attempts and evidence commitment will appear here."}
    </Empty>
    <p className="vx-fineprint">Baseline preflight: {task.preflight.status}. Preflight is a publication check; it does not establish acceptance of the agent’s final artifact.</p>
  </div>;

  const bundleName = `vector-evidence-${submission.id}.json`;
  const replayCommand = submission.evidenceRoot ? `npm run vector -- evidence replay ${shellArgument(bundleName)} --expected-root ${shellArgument(submission.evidenceRoot)} --output replay-result.json${task.manifest.adapter.imageDigest === "development-reference" ? " --development-reference" : ""}` : "";
  const development = task.manifest.adapter.imageDigest === "development-reference";
  const executionLabel = submission.job.status === "complete" ? latest?.outcome ?? "inconclusive" : submission.job.status === "running" ? "Running" : "Queued";
  const commitmentLabel = task.syncError ? "Confirmation unavailable" : committed ? "Confirmed on chain" : submission.evidenceRoot ? "Ready to commit" : "Waiting for evidence";

  return <div className={styles.workspace}>
    <div className={styles.toolbar}><p className="vx-fineprint">Submission <code>{submission.id}</code> · Uploaded {date(submission.createdAt)}</p>{refreshButton}</div>
    {error && <Notice error>{error}{permissionError && <p>Sign in with an assigned task participant’s account, then retry. Evidence is private to this task.</p>}</Notice>}
    {notice && <Notice>{notice}</Notice>}
    <ol className={styles.progress} aria-label="Evidence review progress">
      <li><span className={styles.step}>01</span><div><strong>Recorded verification</strong><Badge tone={submission.job.status === "complete" ? tone(latest?.outcome) : "warn"}>{executionLabel}</Badge><small>{submission.runs.length} recorded {submission.runs.length === 1 ? "attempt" : "attempts"}</small></div></li>
      <li><span className={styles.step}>02</span><div><strong>Evidence commitment</strong><Badge tone={committed ? "good" : "warn"}>{commitmentLabel}</Badge><small>{task.syncError ? "Refresh the chain state in Settlement." : committed ? `Observed at block ${task.chain?.blockNumber}` : "An upload alone is not an on-chain submission."}</small></div></li>
      <li><span className={styles.step}>03</span><div><strong>Replay comparison</strong><Badge tone={currentComparison ? currentComparison.matches ? "good" : "warn" : "neutral"}>{busy === "compare" ? "Comparing" : currentComparison ? currentComparison.matches ? "Matching results" : "Needs review" : "No result imported"}</Badge><small>{currentComparison ? `${savedComparisons.length} saved participant ${savedComparisons.length === 1 ? "report" : "reports"}; independent operation unverified.` : "Replay on a prepared clean worker."}</small></div></li>
    </ol>

    <div className={styles.columns}>
      <div>
        <section className="vx-panel" aria-labelledby={`${fieldId}-execution`}>
          <div className="vx-panel-header"><div><h2 id={`${fieldId}-execution`}>Recorded execution</h2><p>{latest?.reason || "The worker has not produced a completed execution record yet."}</p></div><Badge tone={submission.job.status === "complete" ? tone(latest?.outcome) : "warn"}>{executionLabel}</Badge></div>
          {submission.job.status !== "complete" && <div className={styles.status} role="status"><CircleAlert size={18} aria-hidden="true" /><div><strong>{submission.job.status === "running" ? "Verification is in progress" : submission.runs.length ? "Infrastructure retry is queued" : "Waiting for a verification worker"}</strong><p>{submission.job.status === "running" ? `Attempt ${submission.job.attempts} started ${date(submission.job.lockedAt)}.` : `Next eligible attempt: ${date(submission.job.availableAt)}.`} A final bundle appears after verification completes. Refresh to check progress.</p></div></div>}
          {latest?.outcome === "inconclusive" && <p className={styles.advice}>This execution did not establish a pass or an ordinary test failure. Inspect its reason and logs; unresolved verification follows the funded review policy.</p>}
          {selected ? <>
            <div className={styles.attemptPicker}><div className="vx-field"><label htmlFor={`${fieldId}-attempt`}>Inspect verification attempt</label><select id={`${fieldId}-attempt`} value={selectedIndex} onChange={event => setSelectedAttempt(Number(event.target.value))}>{submission.runs.map((run, index) => <option key={`${run.generatedAt}-${index}`} value={index}>Attempt {index + 1} · {run.outcome}{index === submission.runs.length - 1 ? submission.job.status === "complete" ? " · final result" : " · latest recorded" : ""}</option>)}</select></div><button type="button" className="vx-button vx-button-quiet" onClick={() => saveJson(selected, `${submission.id}-run-${selectedIndex + 1}.json`)}><Download size={14} aria-hidden="true" />Export this result</button></div>
            <RunInspector key={`${selected.generatedAt}-${selectedIndex}`} run={selected} attempt={selectedIndex + 1} />
          </> : <p className={styles.empty}>Checks, deterministic metrics and raw logs are not available yet. No verification outcome has been recorded.</p>}
        </section>

        <section className="vx-panel" aria-labelledby={`${fieldId}-artifact`}>
          <div className="vx-panel-header"><div><h2 id={`${fieldId}-artifact`}>Submitted artifact</h2><p className="vx-detail-description">{submission.method}</p></div><FileCode2 size={21} aria-hidden="true" /></div>
          <dl className={styles.commitments}><div><dt>Artifact SHA-256</dt><dd>{submission.artifactHash}</dd></div><div><dt>Manifest commitment</dt><dd>{task.manifestHash}</dd></div><div><dt>Input source SHA-256</dt><dd>sha256:{task.manifest.inputs.sourceSha256}</dd></div></dl>
          <details className={styles.details}><summary>Inspect original unified diff</summary><pre className={`vx-pre ${styles.logs}`}>{submission.patch}</pre></details>
          <button type="button" className="vx-button vx-button-quiet" onClick={() => saveFile(submission.patch, `${submission.id}.patch`, "text/x-diff;charset=utf-8")}><Download size={14} aria-hidden="true" />Download original patch</button>
        </section>
      </div>

      <aside>
        <section className="vx-panel" aria-labelledby={`${fieldId}-export`}>
          <div className="vx-panel-header"><div><h2 id={`${fieldId}-export`}>Portable evidence</h2><p>The frozen bundle includes the artifact, manifest, execution attempts, replay materials and integrity index.</p></div><ShieldCheck size={22} aria-hidden="true" /></div>
          {submission.evidenceRoot ? <>
            <h3>{committed ? "Committed evidence root" : "Generated evidence root"}</h3>
            <p className={styles.root}>{submission.evidenceRoot}</p>
            <CopyButton value={submission.evidenceRoot} label="Copy evidence root" />
            <p className="vx-fineprint">{task.syncError ? "This root is available from the task record, but its current chain confirmation could not be established." : committed ? "This workspace records a confirmed submission. Retain this root separately and check the contract commitment before trusting a replay bundle." : "This root is not yet confirmed on chain. The assigned agent must commit the artifact and evidence before the submission cutoff."}</p>
            {task.syncError && <p className={styles.advice}>Chain synchronization needs attention. Resolve the error in Settlement before treating the commitment as confirmed.</p>}
            <button type="button" className="vx-button" disabled={!!busy} onClick={() => void download(`/submissions/${submission.id}/evidence`, bundleName, "Evidence bundle")}><Download size={15} aria-hidden="true" />{busy === "Evidence bundle" ? "Preparing export…" : "Export immutable evidence"}</button>
          </> : <p className={styles.empty}>The root and bundle become available when the bounded verification job finishes.</p>}
          <hr className="vx-divider" />
          <h3>Review and settlement history</h3><p className="vx-fineprint">Later proposals, objections, reviewer decisions and transactions have a separate authenticated export. They do not change the frozen evidence.</p>
          <button type="button" className="vx-button vx-button-quiet" disabled={!!busy} onClick={() => void download(`/tasks/${task.id}/history`, `vector-history-${task.id}.json`, "Review history")}><Download size={14} aria-hidden="true" />{busy === "Review history" ? "Preparing export…" : "Export review history"}</button>
        </section>

        <section className="vx-panel" aria-labelledby={`${fieldId}-replay`}>
          <div className="vx-panel-header"><div><h2 id={`${fieldId}-replay`}>Replay on a clean worker</h2><p>Export the bundle, run the committed verifier, then import its result below.</p></div><Terminal size={22} aria-hidden="true" /></div>
          {replayCommand ? <><pre className={`vx-pre ${styles.command}`}>{replayCommand}</pre><CopyButton value={replayCommand} label="Copy replay command" /></> : <p className={styles.empty}>The replay command will be ready when the final evidence root is available.</p>}
          <ol className={styles.instructions}>
            <li>Use a prepared Vector checkout on a clean Linux worker of the committed architecture. Place the downloaded bundle in that directory.</li>
            <li>Check the expected root against a separate trusted submission or review record. A bundle’s own root cannot establish authenticity.</li>
            <li>Prepare the exact committed image and dependencies before going offline. Use a new output filename for every run.</li>
          </ol>
          {development ? <div className={styles.advice}><strong>Development execution</strong><p>This manifest uses a bounded local process without an operating-system sandbox. Its explicit development flag does not establish restricted-container replay.</p></div> : <p className="vx-fineprint">The CLI uses the manifest’s immutable image with networking disabled, a read-only filesystem, a non-root user and fixed resource limits. Execution occurs on that worker.</p>}
          <details className={styles.details}><summary>Committed execution environment</summary><pre className="vx-pre">{JSON.stringify({ adapter: task.manifest.adapter, environment: task.manifest.environment, limits: task.manifest.limits }, null, 2)}</pre></details>
        </section>
      </aside>
    </div>

    <section className="vx-panel" aria-labelledby={`${fieldId}-compare`}>
      <div className="vx-panel-header"><div><h2 id={`${fieldId}-compare`}>Compare a replay result</h2><p>Compare an uploaded execution record with the final recorded attempt. Changed checks and metrics remain significant.</p></div><Badge tone={currentComparison ? currentComparison.matches ? "good" : "warn" : "neutral"}>{currentComparison ? currentComparison.matches ? "Matching" : "Review required" : "Awaiting import"}</Badge></div>
      {!finalAvailable ? <p className={styles.empty}>Comparison opens when final verification and its immutable bundle are available.</p> : <>
        <div className={styles.importRow}><div className="vx-field"><label htmlFor={`${fieldId}-result`}>Replayed result JSON</label><input id={`${fieldId}-result`} type="file" accept=".json,application/json" disabled={!!busy} aria-invalid={!!importError} aria-describedby={`${fieldId}-result-help${importError ? ` ${fieldId}-result-error` : ""}`} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void compareFile(file); }} /><small id={`${fieldId}-result-help`}>Choose replay-result.json from the CLI. Maximum request size: 1 MiB. Only the result is uploaded; no code executes in this browser.</small>{importError && <span className={styles.error} id={`${fieldId}-result-error`}>{importError}</span>}</div>{busy === "compare" && <p className={styles.inlineBusy} role="status"><Busy text="Comparing recorded results…" /></p>}</div>
        {imported ? <ComparisonReport imported={imported} original={latest!} submissionId={submission.id} /> : <div className={styles.noReplay}><CircleAlert size={18} aria-hidden="true" /><p>{savedComparisons.length ? "Saved participant reports are listed below. Import another result to inspect its complete execution record and comparison." : "No replay result has been imported for this evidence commitment. Recorded verification alone does not establish independent replay."}</p></div>}
      </>}
      <p className="vx-fineprint">An imported result is a participant’s claim about execution. This comparison cannot establish who operated the host, whether execution was independent or whether the task’s requirements were complete. The task retains the comparison summary and result digest; export the complete report to retain the imported execution details.</p>
      {savedComparisons.length > 0 && <SavedComparisons records={savedComparisons} />}
    </section>
  </div>;
}

function SavedComparisons({ records }: { records: VectorReplayComparison[] }) {
  return <div className={styles.savedComparisons}>
    <h3>Saved replay comparisons</h3>
    <p className="vx-fineprint">Participant imports, newest first. These records remain available after reload and in the review-history export. A matching report can reproduce a failing artifact.</p>
    {records.map(record => <details key={record.id} className={styles.savedRecord}>
      <summary><span className={styles.savedActor}>{record.actorName}<span> · {date(record.at)}</span></span><Badge tone={record.matches ? "good" : "warn"}>{record.matches ? "Matching results" : record.diagnosis.replaceAll("-", " ")}</Badge></summary>
      <dl className={styles.commitments}>
        <div><dt>Source</dt><dd>Participant-imported execution claim; independent operation unverified</dd></div>
        <div><dt>Imported outcome</dt><dd><Badge tone={tone(record.outcome)}>{record.outcome}</Badge></dd></div>
        <div><dt>Participant account</dt><dd>{record.actorId}</dd></div>
        <div><dt>Evidence root being compared</dt><dd>{record.evidenceRoot}</dd></div>
        <div><dt>Canonical imported result digest</dt><dd>{record.resultDigest}</dd></div>
      </dl>
      {!!record.differences.length && <ul className={styles.differences}>{record.differences.map((difference, index) => <li key={`${record.id}-${index}`}>{difference}</li>)}</ul>}
      <p className="vx-fineprint">The saved record contains a diagnostic summary, not the imported logs or full result. Retain the original replay file to inspect or reproduce the claim.</p>
      <button type="button" className="vx-button vx-button-quiet" onClick={() => saveJson(record, `vector-comparison-${record.id}.json`)}><Download size={14} aria-hidden="true" />Export saved comparison</button>
    </details>)}
  </div>;
}

function RunInspector({ run, attempt }: { run: VectorRunResult; attempt: number }) {
  const id = useId();
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const passed = run.checks.filter(check => check.passed).length;
  const checks = run.checks.filter(check => (filter === "all" || check.passed === (filter === "passed")) && `${check.name} ${check.id} ${check.detail}`.toLowerCase().includes(query.toLowerCase()));
  return <div>
    <dl className={styles.runStats}><div><dt>Recorded result</dt><dd><Badge tone={tone(run.outcome)}>{run.outcome}</Badge></dd></div><div><dt>Checks passed</dt><dd>{passed} / {run.checks.length}</dd></div><div><dt>Elapsed</dt><dd>{run.resources.elapsedMs.toLocaleString()} ms</dd></div><div><dt>Output</dt><dd>{run.resources.outputBytes.toLocaleString()} bytes</dd></div></dl>
    <p className="vx-fineprint">Attempt {attempt} · {date(run.generatedAt)} · {run.reason}</p>
    <h3>Executed checks</h3>
    {run.checks.length ? <>
      <div className={styles.checkToolbar}><div className={styles.search}><Search size={15} aria-hidden="true" /><label className="vx-sr-only" htmlFor={`${id}-search`}>Search checks</label><input id={`${id}-search`} type="search" placeholder="Search names, IDs or details" value={query} onChange={event => setQuery(event.target.value)} /></div><label className="vx-sr-only" htmlFor={`${id}-filter`}>Filter check outcomes</label><select id={`${id}-filter`} value={filter} onChange={event => setFilter(event.target.value)}><option value="all">All checks ({run.checks.length})</option><option value="failed">Failed ({run.checks.length - passed})</option><option value="passed">Passed ({passed})</option></select></div>
      <p className="vx-fineprint" role="status">{checks.length} of {run.checks.length} checks shown</p>
      {checks.length ? <ul className={styles.checks} tabIndex={0} aria-label={`Attempt ${attempt} executed checks; scroll to inspect all results`}>{checks.map(check => <li key={check.id}>{check.passed ? <CheckCircle2 className={styles.good} size={17} aria-hidden="true" /> : <XCircle className={styles.bad} size={17} aria-hidden="true" />}<div><strong><span className="vx-sr-only">{check.passed ? "Passed: " : "Failed: "}</span>{check.name}</strong><code>{check.id}</code><p>{check.detail}</p></div></li>)}</ul> : <p className={styles.empty}>No checks match this search and outcome filter.</p>}
    </> : <p className={styles.empty}>No check results were recorded for this attempt. Inspect the execution reason and logs.</p>}
    <h3 className={styles.sectionTitle}>Deterministic gas metrics</h3>
    {run.metrics.length ? <div className={`vx-table-wrap ${styles.metrics}`} tabIndex={0} role="region" aria-label={`Attempt ${attempt} gas metrics; scroll horizontally if needed`}><table className="vx-table"><caption className="vx-sr-only">Attempt {attempt} measured baseline and candidate gas. Positive improvement means lower candidate gas.</caption><thead><tr><th scope="col">Measurement</th><th scope="col">Baseline</th><th scope="col">Candidate</th><th scope="col">Improvement</th></tr></thead><tbody>{run.metrics.map(metric => <tr key={metric.name}><th scope="row">{metric.name}</th><td>{metric.baseline.toLocaleString()}</td><td>{metric.candidate.toLocaleString()}</td><td>{metric.improvementPct.toFixed(2)}%</td></tr>)}</tbody></table></div> : <p className={styles.empty}>No deterministic metrics were recorded for this attempt.</p>}
    <p className="vx-fineprint">Displayed percentages are rounded. Replay comparison requires exact stored metric equality.</p>
    <details className={styles.details}><summary>Raw execution logs ({run.logs.length})</summary>{run.logs.length ? run.logs.map((log, index) => <div key={index}><h4>Log {index + 1}</h4><pre className={`vx-pre ${styles.logs}`} tabIndex={0} aria-label={`Attempt ${attempt}, raw log ${index + 1}`}>{log || "(Empty log)"}</pre></div>) : <p className={styles.empty}>No raw logs were captured.</p>}</details>
    <details className={styles.details}><summary>Runner, environment and resource limits</summary><p className="vx-fineprint">{run.runner.isolation}</p><pre className="vx-pre">{JSON.stringify({ runner: run.runner, environment: run.environment, resources: run.resources }, null, 2)}</pre></details>
  </div>;
}

function ComparisonReport({ imported, original, submissionId }: { imported: ImportedReplay; original: VectorRunResult; submissionId: string }) {
  const { comparison, result } = imported;
  const active = diagnoses.find(item => item.id === comparison.diagnosis);
  const activeIndex = diagnoses.findIndex(item => item.id === comparison.diagnosis);
  return <div className={styles.comparison}>
    <div className={styles.comparisonHeading} role="status"><div>{comparison.matches ? <CheckCircle2 className={styles.good} size={23} aria-hidden="true" /> : <CircleAlert size={23} aria-hidden="true" />}<div><h3>{comparison.matches ? "Recorded and replayed results match" : active ? active.explanation : "Comparison needs review"}</h3><p>{imported.filename} · Compared {date(imported.comparedAt)}</p></div></div><button type="button" className="vx-button vx-button-quiet" onClick={() => saveJson({ schemaVersion: 1, submissionId, originalGeneratedAt: original.generatedAt, originalManifestHash: original.manifestHash, originalArtifactHash: original.artifactHash, ...imported, independentOperationVerified: false }, `${submissionId}-replay-comparison.json`)}><Download size={14} aria-hidden="true" />Export comparison report</button></div>
    <div className={styles.verdicts}><p>Final recorded attempt <Badge tone={tone(original.outcome)}>{original.outcome}</Badge></p><p>Imported replay <Badge tone={tone(result.outcome)}>{result.outcome}</Badge></p></div>
    {comparison.matches && <p className={styles.advice}>{original.outcome === "failed" ? "Both executions recorded the same failure. Matching results do not establish a passing artifact." : "The recorded checks, verdict, deterministic metrics and significant raw outputs agree under the declared environment."}</p>}
    {!!comparison.differences.length && <ul className={styles.differences}>{comparison.differences.map((difference, index) => <li key={`${index}-${difference}`}>{difference}</li>)}</ul>}
    <dl className={styles.diagnoses}>{diagnoses.map((item, index) => <div key={item.id}><dt>{item.title}</dt><dd>{comparison.matches || index < activeIndex ? <span className={styles.good}>No mismatch detected</span> : index === activeIndex ? <strong className={styles.bad}>{item.id === "inconclusive" ? "Inconclusive" : "Difference detected"}</strong> : <span>Not evaluated after the earlier diagnosis</span>}</dd></div>)}</dl>
    {active && <p className={styles.advice}><strong>Next action:</strong> {active.next}</p>}
    <p className="vx-fineprint">The server reports the first applicable diagnosis. Later categories remain unevaluated until earlier differences are resolved. Runner identity, timestamps and declared timing observations do not establish independent execution.</p>
    <details className={styles.details}><summary>Inspect imported execution result</summary><pre className={`vx-pre ${styles.logs}`}>{JSON.stringify(result, null, 2)}</pre></details>
  </div>;
}
