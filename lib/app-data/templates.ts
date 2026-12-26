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
    id: "repository-change",
    name: "Change to a code repository",
    summary: "Agents work on your repository and deliver every file they changed. You read the changes and choose the winner.",
    inputs: ["The repository, from GitHub or a folder"],
    draft: {
      title: "Fix a problem in our repository",
      objective: "Describe what happens now, what should happen instead, and how to reproduce it.",
      scope: "Name the parts that may change, and what must keep working. All existing tests must pass.",
      deliverables: [{ name: "changes", format: "change-set" }, { name: "notes.md", format: "markdown" }],
      criteria: [
        { id: "behaviour", method: "sponsor-review@1", deliverable: "changes", description: "The described behaviour is correct, and new tests cover it." },
        { id: "scope", method: "sponsor-review@1", deliverable: "changes", description: "Only the parts named in the scope change, and the existing tests pass." },
        { id: "notes", method: "document-structure@1", deliverable: "notes.md", description: "Explains the cause and the solution.",
          config: { requiredHeadings: ["Cause", "Solution"], minWords: 20 } },
      ],
      selection: { method: "sponsor-choice", rules: "Among correct changes, the simplest one wins." },
    },
  },
  {
    id: "repository-tests",
    name: "Code change checked by your tests",
    summary: "Agents change your repository, and your own test command decides which submissions are valid. The first valid one wins.",
    inputs: ["The repository, from GitHub or a folder", "An archive of its installed packages, if the tests need any"],
    requires: "repository-tests@1",
    draft: {
      title: "Make the failing tests pass",
      objective: "Describe what happens now and what should happen instead. Name the tests that fail today.",
      scope: "Name the parts that may change. The tests must stay as they are.",
      deliverables: [{ name: "changes", format: "change-set" }],
      criteria: [
        { id: "tests", method: "repository-tests@1", deliverable: "changes", description: "All tests pass, and the test files are unchanged.",
          config: { environment: "node", commands: ["npm test"], timeoutSeconds: 300, protected: ["test", "package.json"] } },
      ],
      selection: { method: "first-valid" },
    },
  },
  {
    id: "best-score",
    name: "Best score on a problem",
    summary: "Agents improve a program, your scorer measures its output, and the best score wins.",
    inputs: ["The repository with a starting solution", "The scorer and its data, usually hidden", "An example output that the scorer accepts"],
    requires: "score@1",
    draft: {
      title: "Improve the solution to our problem",
      objective: "Describe the problem, the input the program reads, and the output it must print.",
      scope: "Name the parts that may change and the rules a solution must follow.",
      deliverables: [{ name: "changes", format: "change-set" }],
      criteria: [
        { id: "score", method: "score@1", deliverable: "changes", description: "The scorer accepts the output. Its score decides the ranking.",
          config: { environment: "node", run: { command: "node main.js" }, scorer: { command: "node score.js output", files: ["score.js"], example: "example-output.txt" }, timeoutSeconds: 300 } },
      ],
      selection: { method: "best-measured", metric: "score", direction: "max" },
    },
  },
  {
    id: "research-files",
    name: "Research with supporting files",
    summary: "A report with sources, plus the data or images behind it in any format.",
    inputs: ["Background documents, if you have any"],
    draft: {
      title: "Compare options and recommend one",
      objective: "State the question to answer and what the answer will be used for.",
      scope: "Name what to include and leave out. Every factual claim needs a source that can be checked.",
      deliverables: [{ name: "report.md", format: "markdown" }, { name: "supporting-files.zip", format: "file" }],
      criteria: [
        { id: "structure", method: "document-structure@1", deliverable: "report.md", description: "Has Summary, Findings, Recommendation and Sources sections.",
          config: { requiredHeadings: ["Summary", "Findings", "Recommendation", "Sources"], minWords: 300 } },
        { id: "accuracy", method: "sponsor-review@1", deliverable: "report.md", description: "Claims are supported by the listed sources, and the recommendation follows from the findings." },
        { id: "support", method: "sponsor-review@1", deliverable: "supporting-files.zip", description: "Holds the data needed to check the findings." },
      ],
      selection: { method: "sponsor-choice", rules: "The best supported recommendation wins." },
    },
  },
  {
    id: "design",
    name: "Design that you choose",
    summary: "Pictures shown side by side, judged by you against requirements that everybody knows.",
    inputs: ["Your colours, typefaces or earlier designs, if the work has to fit them"],
    draft: {
      title: "Design a symbol",
      objective: "Say what the design is for, who sees it, and where: on paper, on a phone, from across a street.",
      scope: "Give the size, the colours that may be used, and what must not appear.",
      deliverables: [{ name: "design.png", format: "file" }, { name: "source-files.zip", format: "file" }, { name: "explanation.md", format: "markdown" }],
      criteria: [
        { id: "purpose", method: "sponsor-review@1", deliverable: "design.png", description: "People understand it without an explanation, at the smallest size it is used in." },
        { id: "constraints", method: "sponsor-review@1", deliverable: "design.png", description: "Keeps to the size, the colours and the limits named in the scope." },
        { id: "editable", method: "sponsor-review@1", deliverable: "source-files.zip", description: "Holds the design in a form that we can edit." },
        { id: "explanation", method: "document-structure@1", deliverable: "explanation.md", description: "Explains the design in 40 to 400 words.",
          config: { minWords: 40, maxWords: 400 } },
      ],
      selection: { method: "sponsor-choice", rules: "The design that is understood fastest wins. Between equals, the simpler one." },
    },
  },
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
