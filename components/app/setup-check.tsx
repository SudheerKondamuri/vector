"use client";

import React, { useCallback, useEffect, useState } from "react";
import { vectorApi } from "@/lib/app-data/client";
import type { SetupCheck, SetupOutcome, SponsoredTaskDetail } from "@/lib/app-data/types";
import { StatusIndicator } from "./status-primitives";

/** The setup check of the saved draft, followed while it runs. */
export function useSetupCheck(task: SponsoredTaskDetail | null) {
  const [setup, setSetup] = useState<SetupCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = task?.id;
  const revision = task?.revision;
  const refresh = useCallback(async () => {
    if (!id) return;
    try { setSetup((await vectorApi.getSetupCheck(id)).setup); setError(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The setup check could not be loaded."); }
  }, [id]);
  useEffect(() => { void refresh(); }, [refresh, revision]);
  const active = setup?.state === "queued" || setup?.state === "running";
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [active, refresh]);
  return { setup, error, setSetup };
}

/** Why the agreement cannot be committed yet, or null. */
export function setupIssue(setup: SetupCheck | null) {
  if (setup?.state === "done") return setup.problems.length ? "The setup check found a problem with the checks. See step 3." : null;
  return setup?.state === "queued" || setup?.state === "running" ? "The setup check is still running. See step 3." : "Run the setup check in step 3.";
}

const outcome = (result: SetupOutcome) => result.status === "passed" ? "Passes on the original repository" : result.status === "failed" ? "Fails on the original repository" : "Could not be run";

export function SetupPanel({ setup, error, locked, busy, onRun }: { setup: SetupCheck | null; error: string | null; locked: boolean; busy: boolean; onRun: () => void }) {
  const state = setup?.state ?? "needed";
  if (locked && state !== "done") return null;
  const running = state === "queued" || state === "running";
  return (
    <section className="va-stack-sm va-setup" aria-labelledby="setup-check-title">
      <div className="va-setup-head">
        <div>
          <h3 className="va-section-title" id="setup-check-title">Try the checks</h3>
          <div className="va-hint">Vector runs them on the original repository, exactly as it will for submissions. It shows whether they work, and whether they fail until the work is done. You need this before you can commit.</div>
        </div>
        {!locked && <button type="button" className="va-btn" disabled={busy || running} onClick={onRun}>{running ? "Running…" : state === "done" ? "Run again" : "Run setup check"}</button>}
      </div>
      <div role="status">
        {state === "queued" && <StatusIndicator label="Waiting for the verifier" tone="accent" />}
        {state === "running" && <StatusIndicator label="Running your checks" tone="accent" />}
        {state === "done" && !setup!.problems.length && <StatusIndicator label={setup!.notices.length ? "The checks work. Read the notes below." : "The checks work"} tone="pass" />}
      </div>
      {error && <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>}
      {setup && setup.problems.length > 0 && (
        <div className="va-callout" data-tone="fail" role="alert"><div>
          <div className="va-callout-title">This cannot be committed yet</div>
          {setup.problems.map(text => <p key={text}>{text}</p>)}
        </div></div>
      )}
      {setup && setup.notices.length > 0 && <div className="va-callout" data-tone="warn"><div>{setup.notices.map(text => <p key={text}>{text}</p>)}</div></div>}
      {setup && setup.results.length > 0 && (
        <ul className="va-item-list">
          {setup.results.map(({ criterion, baseline, example }) => {
            const lines = setup.logs.filter(line => line.startsWith(`${criterion}: `)).map(line => line.slice(criterion.length + 2)).filter(line => !line.startsWith("sandbox: "));
            return (
              <li key={criterion} style={{ display: "block" }}>
                <div className="va-mono">{criterion}</div>
                {baseline && <div className="va-hint">{outcome(baseline)}. {baseline.summary}</div>}
                {example && <div className="va-hint">{example.status === "passed" ? "The scorer accepts its example." : "The scorer does not accept its example."} {example.summary}</div>}
                {lines.length > 0 && (
                  <details className="va-details" style={{ marginTop: 8 }}>
                    <summary>Output</summary>
                    <pre className="va-code-block va-check-output" tabIndex={0} aria-label={`Output of ${criterion}`}>{lines.join("\n")}</pre>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
