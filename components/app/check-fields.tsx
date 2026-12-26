"use client";

import React, { useState } from "react";
import type { SponsoredTaskDetail } from "@/lib/app-data/types";
import { controls, Lines, record, strings, type Config } from "./setting-controls";
import { SchemaField, STRUCTURE_METHODS, StructureFields } from "./structure-fields";

const COMMAND_METHODS = ["repository-tests@1", "program-output@1", "score@1"];
/** Whether a check runs commands of the agreement. */
export const runsCommands = (method: string) => COMMAND_METHODS.includes(method);
/** Whether a check has settings. */
export const hasCheckFields = (method: string) => runsCommands(method) || STRUCTURE_METHODS.includes(method);

/** A usable first version of a check, so the form never starts from an empty object. */
export function startingConfig(method: string, environments: string[], changeSet: boolean): Config | undefined {
  const environment = environments[0] ?? "node";
  if (method === "repository-tests@1") return { environment, commands: [], timeoutSeconds: 300 };
  if (method === "program-output@1") return { environment, cases: [{ command: "", expected: "" }], format: "json", timeoutSeconds: 300 };
  if (method === "score@1") return { environment, ...(changeSet ? { run: { command: "" } } : {}), scorer: { command: "", files: [], example: "" }, timeoutSeconds: 300 };
  return { "json-schema@1": { schema: { type: "object", required: [], properties: {} } }, "csv-schema@1": { columns: [{ name: "", type: "string" }] }, "numeric-metric@1": { aggregate: "count" }, "document-structure@1": {},
    "output-match@1": {}, "patch-applies@1": {}, "node-test@1": { timeoutSeconds: 30 } }[method];
}

const parse = (text: string): Config | null => { try { const value: unknown = JSON.parse(text || "{}"); return value && typeof value === "object" && !Array.isArray(value) ? value as Config : null; } catch { return null; } };

/** The settings of a check. `value` is the criterion's configuration as JSON text, `format` the kind of its deliverable. */
export function CheckFields({ id, method, format, value, environments, task, disabled, onChange }: {
  id: string; method: string; format?: string; value: string; environments: string[]; task: SponsoredTaskDetail | null; disabled: boolean; onChange: (value: string) => void;
}) {
  const [raw, setRaw] = useState(false);
  const config = parse(value);
  const set = (patch: Config) => {
    const next = { ...config, ...patch };
    // Absent and empty mean the same here, and the agreement should not carry empty settings.
    for (const [key, item] of Object.entries(next)) if (item === undefined || item === "" || (Array.isArray(item) && !item.length && key !== "commands" && key !== "cases")) delete next[key];
    onChange(JSON.stringify(next, null, 2));
  };
  if (method === "json-schema@1") return <SchemaField id={id} value={value} config={config} disabled={disabled} onChange={onChange} />;
  const changeSet = format === "change-set";
  const inputs = task?.inputs ?? [];
  const archives = (task?.materials ?? []).filter(item => item.kind === "file" && /\.(tar|tar\.gz|tgz)$/i.test(item.name)).map(item => item.name);
  const toggle = <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={() => setRaw(!raw)}>{raw ? "Back to the form" : "Edit as JSON"}</button>;
  if (raw || !config) {
    return (
      <div className="va-stack-sm">
        <div className="va-field">
          <label className="va-label" htmlFor={`${id}-config`}>Settings as JSON</label>
          <textarea id={`${id}-config`} className="va-textarea va-mono" rows={12} disabled={disabled} value={value} onChange={event => onChange(event.target.value)} />
          {!config && <div className="va-field-error" role="alert">This is not valid JSON.</div>}
        </div>
        {config && <div>{toggle}</div>}
      </div>
    );
  }
  const fields = controls({ id, disabled, inputs, set });
  if (!runsCommands(method)) return (
    <div className="va-stack-sm">
      <StructureFields id={id} method={method} format={format} config={config} files={inputs.map(item => item.name)} disabled={disabled} set={set} controls={fields} />
      <div>{toggle}</div>
    </div>
  );
  const { text, number, file, checks, choice, flag, rows } = fields;
  const environment = (field: string, label: string, current: unknown, update: (value: string) => void) => {
    const chosen = typeof current === "string" ? current : "";
    return choice(field, label, [...(environments.includes(chosen) ? [] : [[chosen, chosen ? `${chosen} (not offered here)` : "Choose"] as const]), ...environments.map(name => [name, name] as const)], chosen, update);
  };
  const [run, scorer] = [record(config.run), record(config.scorer)];
  const cases = (Array.isArray(config.cases) ? config.cases : []).map(record);
  const tests = (Array.isArray(config.tests) ? config.tests : []).map(record);
  const runsSubmission = method !== "score@1" || changeSet;

  return (
    <div className="va-stack-sm">
      {method === "repository-tests@1" && (
        <>
          <Lines id={`${id}-commands`} label="Commands" value={strings(config.commands)} disabled={disabled} placeholder={"npm run build\nnpm test"} hint="One per line, run in order from the top folder of the repository. Every command must succeed. There is no network, so packages must come with the task." onChange={commands => set({ commands })} />
          <div>
            <div className="va-label">Test files added after delivery</div>
            <div className="va-hint" style={{ marginBottom: 8 }}>Replaces whatever a participant put at that path. Mark the file hidden under Materials to keep participants from reading it. Submitted code runs beside these files and could read them while the check runs.</div>
            {rows("tests", tests, { input: "", path: "" }, "Add a test file", 0, (item, update, index) => <>
              {file(`test-${index}-input`, "File", item.input, input => update({ input: input ?? "" }))}
              {text(`test-${index}-path`, "Path in the repository", item.path, path => update({ path }), { placeholder: "test/hidden.test.js", wide: true })}
            </>)}
          </div>
        </>
      )}
      {method === "program-output@1" && (
        <>
          {text("build", "Build command (optional)", config.build, build => set({ build }), { placeholder: "npm run build" })}
          <div>
            <div className="va-label">Cases</div>
            <div className="va-hint" style={{ marginBottom: 8 }}>Each command runs in the repository. What it prints must match the expected file, which submitted code never sees.</div>
            {rows("cases", cases, { command: "", expected: "" }, "Add a case", 1, (item, update, index) => <>
              {text(`case-${index}-command`, "Command", item.command, command => update({ command }), { placeholder: "node main.js", wide: true })}
              {file(`case-${index}-stdin`, "Standard input", item.stdin, stdin => update({ stdin }), "None")}
              {file(`case-${index}-expected`, "Expected output", item.expected, expected => update({ expected: expected ?? "" }))}
            </>)}
          </div>
          <div className="va-grid-3">
            <div className="va-field">
              <label className="va-label" htmlFor={`${id}-format`}>Compare as</label>
              <select id={`${id}-format`} className="va-select" disabled={disabled} value={typeof config.format === "string" ? config.format : "text"} onChange={event => set({ format: event.target.value })}>
                <option value="json">JSON values</option><option value="csv">CSV rows</option><option value="text">Text</option>
              </select>
            </div>
            {config.format !== "text" && config.format !== undefined && number("tolerance", "Allowed difference in numbers", config.absoluteTolerance, absoluteTolerance => set({ absoluteTolerance }))}
            {config.format !== "text" && config.format !== undefined && flag("Order does not matter", config.ignoreOrder === true, ignoreOrder => set({ ignoreOrder: ignoreOrder || undefined }))}
          </div>
        </>
      )}
      {method === "score@1" && (
        <>
          {changeSet && (
            <div className="va-grid-2">
              {text("run-command", "Command that produces the output", run.command, command => set({ run: { ...run, command } }), { placeholder: "python -m solver", hint: "Runs in the delivered repository. What it prints is scored." })}
              {file("run-stdin", "Standard input", run.stdin, stdin => { const next = { ...run }; if (stdin) next.stdin = stdin; else delete next.stdin; set({ run: next }); }, "None")}
            </div>
          )}
          <div className="va-grid-2">
            {text("scorer-command", "Scorer command", scorer.command, command => set({ scorer: { ...scorer, command } }), { placeholder: "python score.py output", hint: `Runs in a sandbox of its own. ${changeSet ? "The printed output" : "The deliverable"} is the file "output" there. Its last printed line must be the score; exit code 1 rejects the work.` })}
            {environment("scorer-environment", "Scorer runs in", scorer.environment ?? config.environment, name => set({ scorer: { ...scorer, environment: name } }))}
          </div>
          {checks("Files the scorer needs", inputs.map(item => item.name), strings(scorer.files), files => set({ scorer: { ...scorer, files } }), "Add the scorer and its data under Materials. Mark them hidden to keep them from participants.")}
          {file("scorer-example", "Example output", scorer.example, example => set({ scorer: { ...scorer, example: example ?? "" } }))}
          <div className="va-hint">An output the scorer accepts. If the scorer breaks on a submission but still scores this file, the submission fails. Without that, nobody could tell whose fault it is.</div>
          <div className="va-grid-2">
            {number("minimum", "Lowest score that passes (optional)", config.minimum, minimum => set({ minimum }))}
            {number("maximum", "Highest score that passes (optional)", config.maximum, maximum => set({ maximum }))}
          </div>
        </>
      )}
      <div className="va-grid-2">
        {runsSubmission && environment("environment", "Runs in", config.environment, name => set({ environment: name }))}
        {number("timeout", "Time limit in seconds", config.timeoutSeconds, timeoutSeconds => set({ timeoutSeconds }), "For the whole check, 10 to 1,800. Work that takes longer fails.")}
      </div>
      {runsSubmission && (
        <div className="va-grid-2">
          <Lines id={`${id}-protected`} label="Protected files and folders" value={strings(config.protected)} disabled={disabled} placeholder={"test\npackage.json"} hint="One per line. A delivery that changes any of them fails. Include the file that says what your command runs, such as package.json for npm test." onChange={paths => set({ protected: paths })} />
          {checks("Packages to unpack first", archives, strings(config.dependencies), dependencies => set({ dependencies }), "For installed packages, add an archive (.tar or .tar.gz) of, for example, node_modules under Materials.")}
        </div>
      )}
      <div>{toggle}</div>
    </div>
  );
}
