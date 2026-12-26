import React from "react";
import type { DiscoveryCriterion, OriginalResult, SubmissionEvidenceView } from "@/lib/app-data/types";
import { checkSettings } from "@/lib/work/settings";
import { runsCommands } from "./check-fields";
import { CodeBlock } from "./status-primitives";

type Settings = { environment?: string; timeoutSeconds?: number; protected?: string[]; dependencies?: string[]; commands?: string[]; tests?: { path: string }[]; build?: string; cases?: { command: string }[];
  format?: string; absoluteTolerance?: number; ignoreOrder?: boolean; run?: { command: string }; scorer?: { environment?: string; command: string }; minimum?: number; maximum?: number };

const duration = (seconds: number) => seconds % 60 ? `${seconds} seconds` : seconds === 60 ? "1 minute" : `${seconds / 60} minutes`;

/** What a check runs, asks for and does not allow, for whoever has to pass it. `format`: of the deliverable. */
export function CheckTerms({ criterion, format, original }: { criterion: DiscoveryCriterion; format?: string; original?: OriginalResult }) {
  if (!runsCommands(criterion.method)) {
    const { lines, schema } = checkSettings(criterion.method, criterion.config, format);
    if (!lines.length) return null;
    return (
      <div className="va-check-terms">
        <ul>{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
        {schema !== undefined && <details className="va-details"><summary>JSON Schema</summary><CodeBlock label="JSON Schema">{JSON.stringify(schema, null, 2)}</CodeBlock></details>}
      </div>
    );
  }
  const check = (criterion.config ?? {}) as Settings;
  const commands = check.commands ?? (check.cases ? [...(check.build ? [check.build] : []), ...new Set(check.cases.map(item => item.command))] : check.run ? [check.run.command] : []);
  const ends = [check.minimum !== undefined ? `at least ${check.minimum}` : "", check.maximum !== undefined ? `at most ${check.maximum}` : ""].filter(Boolean).join(" and ");
  return (
    <div className="va-check-terms">
      {commands.length > 0 && <CodeBlock label="Commands">{commands.join("\n")}</CodeBlock>}
      <ul>
        {check.environment && <li>Runs in the <span className="va-mono">{check.run || !check.scorer ? check.environment : check.scorer.environment ?? check.environment}</span> environment without a network, for at most {duration(check.timeoutSeconds ?? 300)}.</li>}
        {check.cases && <li>{check.cases.length === 1 ? "One case is" : `${check.cases.length} cases are`} compared with the expected output{check.format !== "text" && check.absoluteTolerance ? `, allowing a difference of ${check.absoluteTolerance}` : ""}{check.ignoreOrder ? ", in any order" : ""}.</li>}
        {check.scorer && <li>{check.run ? "What it prints is" : "Your deliverable is"} scored by the sponsor&apos;s scorer, which runs separately.{ends ? ` It must score ${ends}.` : ""}</li>}
        {check.tests?.length ? <li>Added before the commands run: {check.tests.map(item => item.path).join(", ")}.</li> : null}
        {check.protected?.length ? <li>Do not change <span className="va-mono">{check.protected.join(", ")}</span>. A submission that does fails.</li> : null}
        {original && <li>{original.score !== undefined ? `The original repository scores ${original.score}${original.status === "passed" ? "." : ", which is not enough."}` : original.status === "passed" ? "The original repository passes this. Keep it that way." : "The original repository fails this."}</li>}
        {check.dependencies?.length ? <li>Unpacked into the repository first: <span className="va-mono">{check.dependencies.join(", ")}</span>.</li> : null}
      </ul>
    </div>
  );
}

/** Output of a check that ran commands. For hidden checks only those who may see it receive any. */
export function CheckOutput({ criterion, submission }: { criterion: DiscoveryCriterion; submission: SubmissionEvidenceView }) {
  if (!runsCommands(criterion.method)) return null;
  const [receipt] = submission.receipts;
  if (!receipt) return null;
  const restricted = submission.restricted?.find(item => item.attempt === receipt.attempt);
  const start = `${criterion.id}: `;
  const lines = [...(restricted?.logs ?? []), ...(receipt.logs ?? [])].filter(line => line.startsWith(start)).map(line => line.slice(start.length)).filter(line => !line.startsWith("sandbox: "));
  if (!lines.length) return null;
  const failed = receipt.results.find(item => item.criterion === criterion.id)?.status !== "passed";
  return (
    <details className="va-details" open={failed} style={{ marginTop: 8 }}>
      <summary>Output{restricted?.logs?.some(line => line.startsWith(start)) ? " (hidden from the participant)" : ""}</summary>
      <CodeBlock output label={`Output of ${criterion.id}`}>{lines.join("\n")}</CodeBlock>
    </details>
  );
}
