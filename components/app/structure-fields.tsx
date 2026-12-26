"use client";

import React, { useState } from "react";
import { Entries, Lines, record, strings, type Config, type Controls } from "./setting-controls";

const COLUMN_TYPES = [["string", "Text"], ["integer", "Whole number"], ["number", "Number"], ["boolean", "true or false"], ["date", "Date (2027-03-28)"]] as const;
const MEASURES = [["count", "Number of entries"], ["sum", "Sum"], ["mean", "Average"], ["min", "Lowest value"], ["max", "Highest value"], ["value", "One value"]] as const;
export const STRUCTURE_METHODS = ["json-schema@1", "csv-schema@1", "numeric-metric@1", "document-structure@1", "output-match@1", "patch-applies@1", "node-test@1"];

/** Settings of the checks that read the delivered file. `format`: of the deliverable. `files`: names of the task's input files. */
export function StructureFields({ id, method, format, config, files, disabled, set, controls }: {
  id: string; method: string; format?: string; config: Config; files: string[]; disabled: boolean; set: (patch: Config) => void; controls: Controls;
}) {
  const { text, number, file, checks, choice, flag, rows } = controls;
  if (method === "document-structure@1") return (
    <>
      <Lines id={`${id}-headings`} label="Headings that must be there" value={strings(config.requiredHeadings)} disabled={disabled} placeholder={"Summary\nFindings\nSources"} hint="One per line, written exactly as in the document. Only for Markdown."
        onChange={requiredHeadings => set({ requiredHeadings })} />
      <div className="va-grid-2">
        {number("min-words", "Fewest words", config.minWords, minWords => set({ minWords }))}
        {number("max-words", "Most words", config.maxWords, maxWords => set({ maxWords }))}
      </div>
    </>
  );
  if (method === "csv-schema@1") return (
    <>
      <div>
        <div className="va-label" style={{ marginBottom: 8 }}>Columns</div>
        {rows("columns", (Array.isArray(config.columns) ? config.columns : []).map(record), { name: "", type: "string" }, "Add a column", 1, (item, update, index) => <>
          {text(`column-${index}-name`, "Column name", item.name, name => update({ name }))}
          {choice(`column-${index}-type`, "Kind of value", COLUMN_TYPES, String(item.type), type => update({ type, ...(["integer", "number"].includes(type) ? {} : { minimum: undefined, maximum: undefined }) }))}
          {["integer", "number"].includes(String(item.type)) && <>
            {number(`column-${index}-minimum`, "Lowest value", item.minimum, minimum => update({ minimum }))}
            {number(`column-${index}-maximum`, "Highest value", item.maximum, maximum => update({ maximum }))}
          </>}
          {item.type === "string" && <Entries id={`${id}-column-${index}-enum`} label="Allowed values, if only some" value={strings(item.enum)} disabled={disabled} placeholder="open, closed" onChange={allowed => update({ enum: allowed.length ? allowed : undefined })} />}
          {flag("May be empty", item.required === false, empty => update({ required: empty ? false : undefined }))}
          {flag("Each value only once", item.unique === true, unique => update({ unique: unique || undefined }))}
        </>)}
      </div>
      <div className="va-grid-3">
        {number("min-rows", "Fewest rows, without the header", config.minRows, minRows => set({ minRows }))}
        {number("max-rows", "Most rows", config.maxRows, maxRows => set({ maxRows }))}
        {flag("Other columns are allowed", config.allowExtraColumns === true, allowed => set({ allowExtraColumns: allowed || undefined }))}
      </div>
    </>
  );
  if (method === "output-match@1") return (
    <>
      <div className="va-grid-2">
        {file("expected", "Expected output", config.expected, expected => set({ expected }))}
        {flag("The order does not matter", config.ignoreOrder === true, ignoreOrder => set({ ignoreOrder: ignoreOrder || undefined }))}
      </div>
      <div className="va-hint">Add the file under Materials, in the format of the deliverable. Hide it there if participants should not see it.</div>
      {format === "text" ? flag("Spaces at the start and the end of a line count", config.trimWhitespace === false, count => set({ trimWhitespace: count ? false : undefined })) : (
        <div className="va-grid-2">
          {number("absolute", "Allowed difference in numbers", config.absoluteTolerance, absoluteTolerance => set({ absoluteTolerance }))}
          {number("relative", "Allowed difference as a share", config.relativeTolerance, relativeTolerance => set({ relativeTolerance }), "0.01 is one percent of the expected number. The larger of the two differences counts.")}
        </div>
      )}
    </>
  );
  if (method === "numeric-metric@1") return (
    <>
      <div className="va-grid-3">
        {choice("aggregate", "What is measured", MEASURES, String(config.aggregate), aggregate => set({ aggregate }))}
        {format !== "csv" && text("pointer", "Where it is in the JSON", config.pointer, pointer => set({ pointer }), { placeholder: "/results", hint: "Leave it empty for the whole document." })}
        {text("field", format === "csv" ? "Column" : "Field of each entry", config.field, field => set({ field }), { placeholder: "amount" })}
      </div>
      <div className="va-grid-2">
        {number("minimum", "Lowest result that passes (optional)", config.minimum, minimum => set({ minimum }))}
        {number("maximum", "Highest result that passes (optional)", config.maximum, maximum => set({ maximum }))}
      </div>
    </>
  );
  return (
    <>
      {checks("Files the patch is applied to", files, strings(config.files), chosen => set({ files: chosen, ...(method === "node-test@1" ? { tests: strings(config.tests).filter(name => chosen.includes(name)) } : {}) }), "Add the files under Materials.")}
      {method === "node-test@1" && <>
        {checks("Tests that must pass", strings(config.files).filter(name => /\.[cm]?js$/.test(name)), strings(config.tests), tests => set({ tests }), "Choose the test files above first.")}
        {number("timeout", "Time limit in seconds", config.timeoutSeconds, timeoutSeconds => set({ timeoutSeconds }), "5 to 120.")}
      </>}
    </>
  );
}

const wrapped = (schema: string) => `{"schema": ${schema.trim() || "null"}}`;
/** A schema is written as JSON. `value` is the whole configuration, which is not valid while the schema is not. */
export function SchemaField({ id, value, config, disabled, onChange }: { id: string; value: string; config: Config | null; disabled: boolean; onChange: (value: string) => void }) {
  const [text, setText] = useState("");
  return (
    <div className="va-field">
      <label className="va-label" htmlFor={`${id}-schema`}>JSON Schema</label>
      <textarea id={`${id}-schema`} className="va-textarea va-mono" rows={12} disabled={disabled} value={wrapped(text) === value ? text : config ? JSON.stringify(config.schema ?? {}, null, 2) : value} aria-describedby={`${id}-schema-hint`}
        onChange={event => { setText(event.target.value); onChange(wrapped(event.target.value)); }} />
      {!config && <div className="va-field-error" role="alert">This is not valid JSON.</div>}
      <div className="va-hint" id={`${id}-schema-hint`}>Types, required fields, lengths, ranges and allowed values. References and patterns are not supported.</div>
    </div>
  );
}
