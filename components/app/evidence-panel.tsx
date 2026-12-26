"use client";

import React from "react";
import type { SubmissionEvidenceView } from "@/lib/app-data/types";
import { replayCommands } from "@/lib/app-data/cli-commands";
import { correctionText } from "./disputes";
import { CodeBlock, CopyTextButton, HashDigest } from "./status-primitives";

/** The checks ended without a result: whose problem that is, what comes next, and the details for whoever runs the server. */
export function UnfinishedChecks({ verification, superseded, reviewed, busy, onRetry }: { verification: NonNullable<SubmissionEvidenceView["verification"]>; superseded: boolean; reviewed: boolean; busy: boolean; onRetry: () => void }) {
  const { status, unrecoverable, retriesRemaining, round, maxRounds, roundAttempts, maxRoundAttempts, lastError, guidance } = verification;
  const again = status === "unresolved" && Boolean(retriesRemaining) && !unrecoverable && !superseded;
  const next = unrecoverable ? "A reviewer decided that no correct evidence can be made, so this submission stays without a result."
    : superseded ? "A newer submission replaced this one, so it does not need a result."
    : again ? `The checks can run again on the same files, ${retriesRemaining === 1 ? "one more time" : `${retriesRemaining} more times`}.`
    : status === "unresolved" ? reviewed ? "They were repeated as often as this server allows. A reviewer can have them repeated once more, or leave the submission without a result." : "They were repeated as often as this server allows, so the submission stays without a result."
    : "They start again by themselves.";
  return (
    <div className="va-callout" data-tone="infra" role="alert">
      <div className="va-stack-sm" style={{ width: "100%" }}>
        <div className="va-callout-title">The checks could not finish</div>
        <div style={{ maxWidth: "76ch" }}>A technical problem on this server stopped them. That is not a fault of the work, and it does not count against it. {next}</div>
        {again && <button type="button" className="va-btn va-btn-primary va-btn-sm" style={{ alignSelf: "flex-start" }} disabled={busy} onClick={onRetry}>Run the checks again</button>}
        {(lastError || guidance) && (
          <details className="va-details">
            <summary>For whoever runs this server</summary>
            <p className="va-hint" style={{ margin: 0, maxWidth: "76ch" }}>{guidance} {lastError && <span className="va-mono">{lastError}</span>} Attempt {roundAttempts} of {maxRoundAttempts} in round {round} of {maxRounds}.</p>
          </details>
        )}
      </div>
    </div>
  );
}

/** How the automatic results came about, for whoever wants to check them. The results themselves are shown with the requirements. */
export function EvidencePanel({ submission, onExport }: { submission: SubmissionEvidenceView; onExport: () => void }) {
  const { verification } = submission;
  const fact = (label: string, value: React.ReactNode) => <div><dt className="va-kv-label">{label}</dt><dd className="va-kv-val" style={{ margin: 0 }}>{value}</dd></div>;
  return (
    <details className="va-details va-pane va-pane-pad">
      <summary>Evidence, and how to repeat the checks yourself</summary>
      <div className="va-stack-sm">
        <p className="va-hint" style={{ margin: 0, maxWidth: "72ch" }}>The bundle has the agreement, the work and every recorded result. With it, the command line repeats the automatic checks on your own computer.</p>
        <CodeBlock label="Commands to check the evidence again">{replayCommands(submission.submission.id)}</CodeBlock>
        <div className="va-actions-row">
          <button type="button" className="va-btn va-btn-sm" onClick={onExport}>Download the bundle</button>
          <CopyTextButton value={replayCommands(submission.submission.id)} label="Copy the commands" />
        </div>
        <dl className="va-kv-list" style={{ margin: 0 }}>
          {fact("Submission", <HashDigest hash={submission.submission.id} leading={8} trailing={6} />)}
          {fact("Agreement fingerprint", <HashDigest hash={submission.manifestHash} leading={8} trailing={6} />)}
          {fact("Evidence fingerprint", <HashDigest hash={verification?.currentEvidence ?? null} leading={8} trailing={6} />)}
        </dl>
        {Boolean(verification?.attempts?.length) && (
          <div className="va-table-wrap">
            <table className="va-table va-table-stack">
              <thead><tr><th>Check run</th><th>Result</th><th>Evidence</th></tr></thead>
              <tbody>
                {verification!.attempts!.map((item, index) => (
                  <tr key={`${item.round}-${item.attempt}-${index}`}>
                    <td data-label="Check run" className="va-num">{item.round}.{item.attempt}</td>
                    <td data-label="Result">{item.invalidated ? "Set aside" : item.current ? "Counts" : item.outcome}{item.diagnostic && <span className="va-hint" style={{ display: "block" }}>{item.diagnostic}</span>}</td>
                    <td data-label="Evidence">{item.evidenceHash ? <HashDigest hash={item.evidenceHash} leading={8} trailing={6} /> : "None"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {verification?.corrections?.map(item => (
          <p key={item.sequence} className="va-hint" style={{ margin: 0 }}>{correctionText(item)} {item.reason}</p>
        ))}
      </div>
    </details>
  );
}
