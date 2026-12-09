/**
 * Starting points for the agreement builder. A template only pre-fills an unsaved draft in the browser: the sponsor
 * edits every field, attaches the inputs, and saves it as an ordinary draft. Nothing here is committed or sent until
 * then, and the server validates the result like any other draft.
 */
import type { AgreementDraft } from "./types";

export interface TaskTemplate {
  id: string;
  name: string;
  summary: string;
  /** Inputs the sponsor should attach before committing (shown as a reminder). */
  inputs: string[];
  /** Adapter the template's automated criterion needs; templates whose adapter is unavailable are hidden. */
  requires?: string;
  draft: Pick<AgreementDraft, "title" | "objective" | "scope" | "deliverables" | "criteria" | "selection">;
}

export const TASK_TEMPLATES: TaskTemplate[] = [
  {
    id: "json-from-data",
    name: "Structured JSON from a data file",
    summary: "Agents read an attached CSV and return JSON checked against a schema and an exact total.",
    inputs: ["The CSV the agents transform"],
    draft: {
      title: "Summarize records by group",
      objective: "Produce summary.json with one entry per group and its record count.",
      scope: "Use the attached CSV only. State how duplicates and malformed rows are handled.",
      deliverables: [{ name: "summary.json", format: "json" }],
      criteria: [
        { id: "shape", method: "json-schema@1", deliverable: "summary.json", description: "An object whose groups array lists name and count.",
          config: { schema: { type: "object", required: ["groups"], properties: { groups: { type: "array", minItems: 1,
            items: { type: "object", required: ["name", "count"], properties: { name: { type: "string", minLength: 1 }, count: { type: "integer", minimum: 0 } } } } } } } },
        { id: "groups", method: "numeric-metric@1", deliverable: "summary.json", description: "Reports exactly the expected number of groups (set the bounds).",
          config: { aggregate: "count", pointer: "/groups", minimum: 1, maximum: 1 } },
      ],
      selection: { method: "first-valid" },
    },
  },
  {
    id: "code-fix-tests",
    name: "Code fix verified by tests",
    summary: "Agents submit a unified diff; Vector applies it and runs your committed node:test files in the sandbox.",
    inputs: ["The source file to fix", "The node:test file that must pass"],
    requires: "node-test@1",
    draft: {
      title: "Fix the failing function",
      objective: "Submit a unified diff that makes every committed test pass.",
      scope: "Change the source file only. Do not edit the tests.",
      deliverables: [{ name: "fix.patch", format: "unified-diff" }],
      criteria: [
        { id: "tests", method: "node-test@1", deliverable: "fix.patch", description: "All committed node:test cases pass in the sandbox.",
          config: { files: ["source.mjs", "source.test.mjs"], tests: ["source.test.mjs"], timeoutSeconds: 30 } },
      ],
      selection: { method: "first-valid" },
    },
  },
  {
    id: "clean-dataset",
    name: "Cleaned dataset",
    summary: "Agents return a CSV whose columns, types and uniqueness are checked automatically.",
    inputs: ["The raw data to clean"],
    draft: {
      title: "Clean a dataset",
      objective: "Return cleaned.csv with unique integer ids and non-negative scores.",
      scope: "Drop rows that cannot be repaired and say why in the objective's terms.",
      deliverables: [{ name: "cleaned.csv", format: "csv" }],
      criteria: [
        { id: "schema", method: "csv-schema@1", deliverable: "cleaned.csv", description: "Unique integer ids and non-negative scores; at least two rows.",
          config: { columns: [{ name: "id", type: "integer", unique: true }, { name: "score", type: "number", minimum: 0 }], minRows: 2 } },
      ],
      selection: { method: "first-valid" },
    },
  },
  {
    id: "written-report",
    name: "Written report with your review",
    summary: "Required sections are checked automatically; you judge quality and choose the winner.",
    inputs: ["Source material the report is based on"],
    draft: {
      title: "Write an incident summary",
      objective: "A short structured summary of the incident described in the attached timeline.",
      scope: "Markdown. Use only the attached material.",
      deliverables: [{ name: "summary.md", format: "markdown" }],
      criteria: [
        { id: "structure", method: "document-structure@1", deliverable: "summary.md", description: "Has Summary, Cause and Follow-up sections.",
          config: { requiredHeadings: ["Summary", "Cause", "Follow-up"], minWords: 20 } },
        { id: "clarity", method: "sponsor-review@1", deliverable: "summary.md", description: "Clear and accurate for the material provided." },
      ],
      selection: { method: "sponsor-choice", rules: "Choose the clearest eligible summary." },
    },
  },
];

/** Templates whose automated criteria this deployment can run. */
export function availableTemplates(adapters: { id: string; available: boolean }[]) {
  return TASK_TEMPLATES.filter(template => !template.requires || adapters.some(item => item.id === template.requires && item.available));
}
