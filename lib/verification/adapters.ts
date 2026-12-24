/**
 * Versioned verification adapters. Each adapter declares the artifact formats it accepts, whether it
 * produces a verdict and/or a ranking metric, whether it needs committed task inputs, whether it executes
 * submitted code (and therefore needs the isolated sandbox), and its execution limits. Configuration is
 * validated when the agreement is drafted and frozen into the manifest with the criterion, so a result
 * can be reproduced from the manifest, the committed inputs and the artifact bytes alone.
 *
 * Pure adapters are deterministic functions of (config, artifact bytes, committed inputs). They never
 * execute submitted content. The `node-test@1` adapter executes code and is run only by the worker,
 * through the sandbox in sandbox.ts.
 */
import { parseStrictJson } from "../platform/canonical.ts";
import { checkSchema, validateSchema, type Schema } from "./json-schema.ts";
import { CSV_TYPES, csvValue, parseCsv, validateCsv, type CsvSchema } from "./csv.ts";
import { applyPatch, parsePatch } from "./patch.ts";

import { ADAPTER_IDS, ARTIFACT_FORMATS, type AdapterId, type ArtifactFormat } from "./methods.ts";
import { pathProblem } from "../work/tar.ts";

export { ADAPTER_IDS, ARTIFACT_FORMATS, type AdapterId, type ArtifactFormat };

export type CriterionStatus = "passed" | "failed" | "inconclusive" | "execution-error" | "pending-human-review" | "not-evaluated";
export interface AdapterResult {
  status: "passed" | "failed" | "inconclusive";
  summary: string;
  metric?: number;
  /** Bounded, deterministic observations (violations, counts). Never wall-clock timing. */
  details?: Record<string, unknown>;
  /** For a failed result: the submission broke the rules (default) or exceeded a committed resource limit. */
  cause?: "participant-invalid" | "resource-limit";
}

export interface Capabilities {
  category: "human" | "integrity" | "structured-data" | "document" | "metric" | "software";
  /** `change-set` is a delivery of repository changes, which only the methods that run a repository accept. */
  formats: readonly (ArtifactFormat | "change-set")[];
  verdict: boolean;
  metric: string | null;
  usesInputs: boolean;
  executesSubmission: boolean;
  deterministic: boolean;
}

export interface EvaluationContext<C> { content: Buffer; text: string; format: ArtifactFormat; config: C; inputs: Map<string, string> }

export interface AdapterDefinition<C = unknown> {
  id: AdapterId;
  title: string;
  description: string;
  capabilities: Capabilities;
  limits: { maxArtifactBytes: number; timeoutMs: number };
  configHelp: string;
  /** Parses committed configuration. Throws an Error with a user-facing message. */
  config(raw: unknown): C;
  /** Committed input file names the configuration depends on. */
  inputNames?(config: C): string[];
  /**
   * The subset of inputNames that is evaluation material (tests, expected outputs) rather than working material the
   * participant builds on. Only evaluation material may be committed as hidden.
   */
  evaluationInputs?(config: C): string[];
  /** Set by the methods that run committed commands through launcher.ts (repository.ts evaluates them). */
  check?(config: C): CheckNeeds;
  /** Checks committed evaluation material when the agreement is committed. Throws an Error with a sponsor-facing message. */
  /** Commit-time check of the committed material against the criterion's deliverable format; throws to refuse commitment. */
  checkMaterial?(config: C, inputs: Map<string, string>, format: ArtifactFormat): void;
  evaluate?(context: EvaluationContext<C>): AdapterResult;
}

const MiB = 1024 * 1024;
const pass = (summary: string, extra: Partial<AdapterResult> = {}): AdapterResult => ({ status: "passed", summary, ...extra });
const fail = (summary: string, extra: Partial<AdapterResult> = {}): AdapterResult => ({ status: "failed", summary, ...extra });

function isObject(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function keys(raw: Record<string, unknown>, allowed: string[]) {
  const extra = Object.keys(raw).filter(key => !allowed.includes(key));
  if (extra.length) throw new Error(`Unsupported configuration field "${extra[0]}".`);
}
function noConfig(raw: unknown) {
  if (raw !== undefined && !(isObject(raw) && !Object.keys(raw).length)) throw new Error("This method takes no configuration.");
  return undefined;
}
function finite(value: unknown, field: string) {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${field} must be a finite number.`);
  return value;
}
function natural(value: unknown, field: string, max: number) {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > max) throw new Error(`${field} must be an integer from 0 to ${max}.`);
  return value as number;
}
function label(value: unknown, field: string, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) throw new Error(`${field} must be a short single-line string.`);
  return value;
}
const fileName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
function fileList(value: unknown, field: string, max = 16) {
  if (!Array.isArray(value) || !value.length || value.length > max || value.some(item => typeof item !== "string" || !fileName.test(item))) {
    throw new Error(`${field} must list 1 to ${max} committed input file names.`);
  }
  if (new Set(value).size !== value.length) throw new Error(`${field} must not repeat a file.`);
  return value as string[];
}

/** Lightweight CSV well-formedness check retained byte-for-byte from artifact-format@1. */
/**
 * The CSV structure check of artifact-format@1, kept byte-for-byte as first released. A versioned adapter must keep its
 * verdicts so recorded receipts replay: this check has no row cap and accepts an empty file, unlike parseCsv (used by
 * csv-schema@1 and numeric-metric@1). A differential test pins the two to the same verdicts otherwise.
 */
export function csvShape(text: string) {
  let fields = 1;
  let width = 0;
  let rows = 0;
  let mode: "start" | "bare" | "quoted" | "closed" = "start";
  function finishRow() {
    if (width && width !== fields) throw new Error("CSV rows have different widths.");
    width = fields;
    fields = 1;
    rows++;
  }
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (mode === "quoted") {
      if (character === '"' && text[index + 1] === '"') index++;
      else if (character === '"') mode = "closed";
      continue;
    }
    if (character === ",") { fields++; mode = "start"; }
    else if (character === "\n" || (character === "\r" && text[index + 1] === "\n")) {
      if (character === "\r") index++;
      finishRow(); mode = "start";
    } else if (character === '"' && mode === "start") mode = "quoted";
    else if (character === '"' || character === "\r" || mode === "closed") throw new Error("CSV quoting is malformed.");
    else mode = "bare";
  }
  if (mode === "quoted") throw new Error("CSV has an unclosed quoted field.");
  if (!text.endsWith("\n")) finishRow();
  if (!rows) throw new Error("CSV has no rows.");
  return rows;
}

const humanReview: AdapterDefinition<undefined> = {
  id: "sponsor-review@1", title: "Structured human review",
  description: "The sponsor records a reasoned pass or fail. Challenges go to the appointed independent reviewer.",
  capabilities: { category: "human", formats: ARTIFACT_FORMATS, verdict: true, metric: null, usesInputs: false, executesSubmission: false, deterministic: false },
  limits: { maxArtifactBytes: MiB, timeoutMs: 0 }, configHelp: "No configuration.", config: noConfig,
};

const artifactFormat: AdapterDefinition<undefined> = {
  id: "artifact-format@1", title: "Artifact format and integrity",
  description: "Checks UTF-8 safety, the SHA-256 binding and the declared structure (strict JSON, RFC 4180 CSV, a unified-diff hunk).",
  capabilities: { category: "integrity", formats: ARTIFACT_FORMATS, verdict: true, metric: null, usesInputs: false, executesSubmission: false, deterministic: true },
  limits: { maxArtifactBytes: MiB, timeoutMs: 1000 }, configHelp: "No configuration.", config: noConfig,
  evaluate({ text, format }) {
    try {
      if (format === "json") parseStrictJson(text);
      if (format === "csv") csvShape(text);
      if (format === "unified-diff" && !/^--- [^\r\n]+\r?\n\+\+\+ [^\r\n]+\r?\n@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(text)) return fail("The file has no recognizable unified diff hunk.");
      return pass(`Passed the declared ${format} format check. Contents were treated as inert text.`);
    } catch { return fail(`The bytes do not satisfy the declared ${format} structure.`); }
  },
};

const arrayLength: AdapterDefinition<undefined> = {
  id: "json-array-length@1", title: "JSON array length",
  description: "Measures the number of elements in a top-level strict JSON array.",
  capabilities: { category: "metric", formats: ["json"], verdict: true, metric: "elements", usesInputs: false, executesSubmission: false, deterministic: true },
  limits: { maxArtifactBytes: MiB, timeoutMs: 1000 }, configHelp: "No configuration.", config: noConfig,
  evaluate({ text, format }) {
    try {
      const array = parseStrictJson(text);
      if (format !== "json" || !Array.isArray(array)) return fail("The artifact must be a top-level JSON array.");
      return pass("Measured the number of elements in a strict JSON array.", { metric: array.length });
    } catch { return fail("The bytes do not satisfy the declared json structure."); }
  },
};

const jsonSchema: AdapterDefinition<{ schema: Schema }> = {
  id: "json-schema@1", title: "JSON Schema",
  description: "Validates strict JSON against a committed schema (a deterministic JSON Schema subset without regular expressions or references).",
  capabilities: { category: "structured-data", formats: ["json"], verdict: true, metric: null, usesInputs: false, executesSubmission: false, deterministic: true },
  limits: { maxArtifactBytes: MiB, timeoutMs: 2000 },
  configHelp: '{"schema": {"type": "object", "required": ["id"], "properties": {"id": {"type": "string"}}}}',
  config(raw) {
    if (!isObject(raw)) throw new Error('Provide {"schema": {...}}.');
    keys(raw, ["schema"]);
    checkSchema(raw.schema);
    if (JSON.stringify(raw.schema).length > 32768) throw new Error("The committed schema may be at most 32 KiB.");
    return { schema: raw.schema };
  },
  evaluate({ text, config }) {
    let value: unknown;
    try { value = parseStrictJson(text); } catch (error) { return fail(`The artifact is not strict JSON: ${(error as Error).message}`); }
    const violations = validateSchema(config.schema, value);
    return violations.length ? fail(`Found ${violations.length}${violations.length === 20 ? "+" : ""} schema violation(s); first at ${violations[0].path}: ${violations[0].message}`, { details: { violations } })
      : pass("The artifact satisfies the committed JSON Schema.");
  },
};

const csvSchema: AdapterDefinition<CsvSchema> = {
  id: "csv-schema@1", title: "CSV schema and constraints",
  description: "Checks the header, column types, required values, ranges, allowed values, uniqueness and row-count bounds of an RFC 4180 CSV file.",
  capabilities: { category: "structured-data", formats: ["csv"], verdict: true, metric: "rows", usesInputs: false, executesSubmission: false, deterministic: true },
  limits: { maxArtifactBytes: MiB, timeoutMs: 2000 },
  configHelp: '{"columns": [{"name": "id", "type": "integer", "unique": true}, {"name": "score", "type": "number", "minimum": 0}], "minRows": 1}',
  config(raw) {
    if (!isObject(raw)) throw new Error("Provide a CSV schema object.");
    keys(raw, ["columns", "minRows", "maxRows", "allowExtraColumns"]);
    if (!Array.isArray(raw.columns) || !raw.columns.length || raw.columns.length > 100) throw new Error("columns must list 1 to 100 columns.");
    const columns = raw.columns.map((item, index) => {
      if (!isObject(item)) throw new Error(`columns[${index}] must be an object.`);
      keys(item, ["name", "type", "required", "unique", "minimum", "maximum", "enum", "maxLength"]);
      if (!CSV_TYPES.includes(item.type as typeof CSV_TYPES[number])) throw new Error(`columns[${index}].type must be one of ${CSV_TYPES.join(", ")}.`);
      for (const flag of ["required", "unique"] as const) if (item[flag] !== undefined && typeof item[flag] !== "boolean") throw new Error(`columns[${index}].${flag} must be true or false.`);
      if (item.enum !== undefined && (!Array.isArray(item.enum) || !item.enum.length || item.enum.length > 200 || item.enum.some(value => typeof value !== "string"))) throw new Error(`columns[${index}].enum must list strings.`);
      return { name: label(item.name, `columns[${index}].name`, 100), type: item.type as typeof CSV_TYPES[number],
        ...(item.required === undefined ? {} : { required: item.required as boolean }), ...(item.unique === undefined ? {} : { unique: item.unique as boolean }),
        ...(item.minimum === undefined ? {} : { minimum: finite(item.minimum, "minimum") }), ...(item.maximum === undefined ? {} : { maximum: finite(item.maximum, "maximum") }),
        ...(item.enum === undefined ? {} : { enum: item.enum as string[] }), ...(item.maxLength === undefined ? {} : { maxLength: natural(item.maxLength, "maxLength", 100000) }) };
    });
    if (new Set(columns.map(column => column.name)).size !== columns.length) throw new Error("Column names must be unique.");
    if (raw.allowExtraColumns !== undefined && typeof raw.allowExtraColumns !== "boolean") throw new Error("allowExtraColumns must be true or false.");
    const minRows = natural(raw.minRows, "minRows", 200000);
    const maxRows = natural(raw.maxRows, "maxRows", 200000);
    if (minRows !== undefined && maxRows !== undefined && minRows > maxRows) throw new Error("minRows cannot exceed maxRows.");
    return { columns, ...(minRows === undefined ? {} : { minRows }), ...(maxRows === undefined ? {} : { maxRows }),
      ...(raw.allowExtraColumns === undefined ? {} : { allowExtraColumns: raw.allowExtraColumns }) };
  },
  evaluate({ text, config }) {
    let rows: string[][];
    try { rows = parseCsv(text); } catch (error) { return fail(`The CSV is malformed: ${(error as Error).message}`); }
    const { violations, dataRows } = validateCsv(rows, config);
    return violations.length ? fail(`Found ${violations.length}${violations.length === 20 ? "+" : ""} constraint violation(s); first at row ${violations[0].row}${violations[0].column ? `, column ${violations[0].column}` : ""}: ${violations[0].message}`, { metric: dataRows, details: { violations } })
      : pass(`All ${dataRows} data rows satisfy the committed CSV schema.`, { metric: dataRows });
  },
};

type MetricConfig = { aggregate: "count" | "sum" | "mean" | "min" | "max" | "value"; pointer?: string; field?: string; minimum?: number; maximum?: number };
const AGGREGATES = ["count", "sum", "mean", "min", "max", "value"] as const;

function resolvePointer(value: unknown, pointer: string) {
  if (pointer === "") return value;
  let current = value;
  for (const raw of pointer.slice(1).split("/")) {
    const token = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(current) && /^(0|[1-9]\d*)$/.test(token) && Number(token) < current.length) current = current[Number(token)];
    else if (isObject(current) && Object.hasOwn(current, token)) current = current[token];
    else throw new Error(`Nothing exists at ${pointer}.`);
  }
  return current;
}

function aggregate(kind: MetricConfig["aggregate"], values: number[]) {
  if (kind === "count") return values.length;
  if (!values.length) throw new Error("There are no values to aggregate.");
  if (kind === "sum" || kind === "mean") {
    const total = values.reduce((sum, value) => sum + value, 0);
    return kind === "sum" ? total : total / values.length;
  }
  return kind === "min" ? Math.min(...values) : Math.max(...values);
}

const numericMetric: AdapterDefinition<MetricConfig> = {
  id: "numeric-metric@1", title: "Configurable numeric metric",
  description: "Computes count, sum, mean, min, max or a single value from a JSON pointer or a CSV column, with optional committed bounds.",
  capabilities: { category: "metric", formats: ["json", "csv"], verdict: true, metric: "value", usesInputs: false, executesSubmission: false, deterministic: true },
  limits: { maxArtifactBytes: MiB, timeoutMs: 2000 },
  configHelp: 'JSON: {"aggregate": "mean", "pointer": "/results", "field": "latencyMs", "maximum": 250}. CSV: {"aggregate": "sum", "field": "amount"}.',
  config(raw) {
    if (!isObject(raw)) throw new Error("Provide a metric configuration object.");
    keys(raw, ["aggregate", "pointer", "field", "minimum", "maximum"]);
    if (!AGGREGATES.includes(raw.aggregate as MetricConfig["aggregate"])) throw new Error(`aggregate must be one of ${AGGREGATES.join(", ")}.`);
    if (raw.pointer !== undefined && (typeof raw.pointer !== "string" || raw.pointer.length > 500 || (raw.pointer !== "" && !raw.pointer.startsWith("/")))) throw new Error("pointer must be an RFC 6901 JSON pointer.");
    const minimum = finite(raw.minimum, "minimum");
    const maximum = finite(raw.maximum, "maximum");
    if (minimum !== undefined && maximum !== undefined && minimum > maximum) throw new Error("minimum cannot exceed maximum.");
    return { aggregate: raw.aggregate as MetricConfig["aggregate"], ...(raw.pointer === undefined ? {} : { pointer: raw.pointer as string }),
      ...(raw.field === undefined ? {} : { field: label(raw.field, "field", 100) }), ...(minimum === undefined ? {} : { minimum }), ...(maximum === undefined ? {} : { maximum }) };
  },
  evaluate({ text, format, config }) {
    let values: number[];
    try {
      if (format === "csv") {
        const [header, ...rows] = parseCsv(text);
        if (config.aggregate === "count" && !config.field) values = rows.map(() => 0);
        else {
          const index = header.indexOf(config.field ?? "");
          if (index < 0) throw new Error(`The CSV has no "${config.field}" column.`);
          values = rows.map((row, offset) => {
            const value = csvValue("number", row[index]);
            if (typeof value !== "number") throw new Error(`Row ${offset + 2} of "${config.field}" is not a number.`);
            return value;
          });
        }
        if (config.aggregate === "value") {
          if (values.length !== 1) throw new Error("The value aggregate needs exactly one data row.");
        }
      } else {
        const target = resolvePointer(parseStrictJson(text), config.pointer ?? "");
        if (config.aggregate === "value") {
          const value = config.field && isObject(target) ? target[config.field] : target;
          if (typeof value !== "number") throw new Error("The selected value is not a number.");
          values = [value];
        } else {
          if (!Array.isArray(target)) throw new Error("The selected value is not an array.");
          values = config.aggregate === "count" && !config.field ? target.map(() => 0) : target.map((item, index) => {
            const value = config.field ? (isObject(item) ? item[config.field] : undefined) : item;
            if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Element ${index} has no numeric ${config.field ? `"${config.field}"` : "value"}.`);
            return value;
          });
        }
      }
    } catch (error) { return fail(`The metric could not be computed: ${(error as Error).message}`); }
    const metric = config.aggregate === "value" ? values[0] : aggregate(config.aggregate, values);
    if (config.minimum !== undefined && metric < config.minimum) return fail(`Measured ${metric}, below the committed minimum ${config.minimum}.`, { metric });
    if (config.maximum !== undefined && metric > config.maximum) return fail(`Measured ${metric}, above the committed maximum ${config.maximum}.`, { metric });
    return pass(`Measured ${config.aggregate} = ${metric}${config.minimum !== undefined || config.maximum !== undefined ? " within the committed bounds" : ""}.`, { metric });
  },
};

type DocumentConfig = { requiredHeadings?: string[]; minWords?: number; maxWords?: number };
const documentStructure: AdapterDefinition<DocumentConfig> = {
  id: "document-structure@1", title: "Document structure",
  description: "Checks required Markdown section headings (exact, case-sensitive text) and word-count bounds. It does not judge content quality.",
  capabilities: { category: "document", formats: ["markdown", "text"], verdict: true, metric: "words", usesInputs: false, executesSubmission: false, deterministic: true },
  limits: { maxArtifactBytes: MiB, timeoutMs: 1000 },
  configHelp: '{"requiredHeadings": ["Summary", "Method", "Results"], "minWords": 300, "maxWords": 3000}',
  config(raw) {
    if (!isObject(raw)) throw new Error("Provide a document configuration object.");
    keys(raw, ["requiredHeadings", "minWords", "maxWords"]);
    if (raw.requiredHeadings !== undefined && (!Array.isArray(raw.requiredHeadings) || raw.requiredHeadings.length > 50)) throw new Error("requiredHeadings must list up to 50 headings.");
    const requiredHeadings = (raw.requiredHeadings as unknown[] | undefined)?.map((item, index) => label(item, `requiredHeadings[${index}]`));
    const minWords = natural(raw.minWords, "minWords", 1_000_000);
    const maxWords = natural(raw.maxWords, "maxWords", 1_000_000);
    if (minWords !== undefined && maxWords !== undefined && minWords > maxWords) throw new Error("minWords cannot exceed maxWords.");
    if (!requiredHeadings?.length && minWords === undefined && maxWords === undefined) throw new Error("Configure required headings or word bounds.");
    return { ...(requiredHeadings?.length ? { requiredHeadings } : {}), ...(minWords === undefined ? {} : { minWords }), ...(maxWords === undefined ? {} : { maxWords }) };
  },
  evaluate({ text, format, config }) {
    const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) ?? []).length;
    const problems: string[] = [];
    if (config.requiredHeadings?.length) {
      if (format !== "markdown") problems.push("Required headings apply only to Markdown documents.");
      else {
        let fenced = false;
        const headings = new Set<string>();
        for (const line of text.split(/\r?\n/)) {
          if (/^\s{0,3}(```|~~~)/.test(line)) fenced = !fenced;
          const match = !fenced && /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
          if (match) headings.add(match[1]);
        }
        const missing = config.requiredHeadings.filter(heading => !headings.has(heading));
        if (missing.length) problems.push(`Missing required heading(s): ${missing.slice(0, 10).join(", ")}.`);
      }
    }
    if (config.minWords !== undefined && words < config.minWords) problems.push(`Has ${words} words; the minimum is ${config.minWords}.`);
    if (config.maxWords !== undefined && words > config.maxWords) problems.push(`Has ${words} words; the maximum is ${config.maxWords}.`);
    return problems.length ? fail(problems.join(" "), { metric: words, details: { problems } }) : pass(`The document has the committed structure (${words} words).`, { metric: words });
  },
};

type PatchConfig = { files: string[] };
const patchApplies: AdapterDefinition<PatchConfig> = {
  id: "patch-applies@1", title: "Patch applicability",
  description: "Applies a strict unified diff to committed text input files with exact context (no fuzz). Measures changed lines. Nothing is executed.",
  capabilities: { category: "software", formats: ["unified-diff"], verdict: true, metric: "changed-lines", usesInputs: true, executesSubmission: false, deterministic: true },
  limits: { maxArtifactBytes: MiB, timeoutMs: 2000 },
  configHelp: '{"files": ["slugify.mjs", "README.md"]} — committed task inputs that form the base tree.',
  config(raw) {
    if (!isObject(raw)) throw new Error('Provide {"files": [...]}.');
    keys(raw, ["files"]);
    return { files: fileList(raw.files, "files") };
  },
  inputNames: config => config.files,
  evaluate({ text, config, inputs }) {
    const base = new Map(config.files.map(name => [name, inputs.get(name)!]));
    try {
      const { added, removed, files } = applyPatch(base, parsePatch(text));
      const changed = [...files.keys()].filter(name => files.get(name) !== base.get(name)).concat([...base.keys()].filter(name => !files.has(name)));
      return pass(`The patch applies cleanly: +${added} −${removed} lines across ${changed.length} file(s).`, { metric: added + removed, details: { added, removed, files: changed.sort() } });
    } catch (error) { return fail(`The patch does not apply: ${(error as Error).message}`); }
  },
};

/** `loopback` (committed, default off) lets tests open sockets on the container's loopback interface; the container still has no network. */
export type NodeTestConfig = { files: string[]; tests: string[]; timeoutSeconds: number; loopback?: true };
export const nodeTest: AdapterDefinition<NodeTestConfig> = {
  id: "node-test@1", title: "Reproducible Node.js test run",
  description: "Applies the patch to committed files and runs the committed node:test files in a network-isolated, read-only, resource-limited container. Tests cannot be modified by the patch.",
  capabilities: { category: "software", formats: ["unified-diff"], verdict: true, metric: "passed-tests", usesInputs: true, executesSubmission: true, deterministic: true },
  limits: { maxArtifactBytes: MiB, timeoutMs: 120_000 },
  configHelp: '{"files": ["slugify.mjs", "slugify.test.mjs"], "tests": ["slugify.test.mjs"], "timeoutSeconds": 30} — add "loopback": true for tests that start an HTTP server on 127.0.0.1 (the container still has no network).',
  config(raw) {
    if (!isObject(raw)) throw new Error("Provide a test configuration object.");
    keys(raw, ["files", "tests", "timeoutSeconds", "loopback"]);
    if (raw.loopback !== undefined && typeof raw.loopback !== "boolean") throw new Error("loopback must be true or false.");
    const files = fileList(raw.files, "files", 32);
    const tests = fileList(raw.tests, "tests", 16);
    if (tests.some(name => !files.includes(name) || !/\.(?:mjs|cjs|js)$/.test(name))) throw new Error("tests must be JavaScript files listed in files.");
    const timeoutSeconds = natural(raw.timeoutSeconds ?? 30, "timeoutSeconds", 120)!;
    if (timeoutSeconds < 5) throw new Error("timeoutSeconds must be at least 5.");
    return { files, tests, timeoutSeconds, ...(raw.loopback === true ? { loopback: true as const } : {}) };
  },
  inputNames: config => config.files,
  evaluationInputs: config => config.tests,
};

/**
 * Raised when committed evaluation material cannot be used (for example an expected-output file that does not parse).
 * The submission is not at fault: the engine records the criterion as an execution error with cause
 * evaluator-config-defect, never as a failure.
 */
export class EvaluatorMaterialError extends Error {}

export type OutputMatchConfig = { expected: string; ignoreOrder: boolean; absoluteTolerance: number; relativeTolerance: number; trimWhitespace: boolean };
/**
 * Worst-case comparison budget. Comparison work is bounded by the committed expected output (the artifact must have the
 * same lengths and the walk follows the expected structure), so commitment refuses material whose worst case exceeds it
 * and evaluation can never charge a budget overrun to the participant.
 */
const MAX_WORK = 2_000_000;
type Comparison = { compared: number; mismatches: { path: string; reason: string }[] };

function withinTolerance(actual: number, expected: number, config: OutputMatchConfig) {
  if (actual === expected) return true;
  return Math.abs(actual - expected) <= Math.max(config.absoluteTolerance, config.relativeTolerance * Math.abs(expected));
}

/** Compares two values; records mismatch paths (never expected values, which may be hidden material). */
function compareValues(actual: unknown, expected: unknown, config: OutputMatchConfig, path: string, out: Comparison): boolean {
  out.compared++;
  if (out.compared > MAX_WORK) throw new EvaluatorMaterialError(`The comparison exceeds ${MAX_WORK} steps.`);
  const miss = (reason: string) => { if (out.mismatches.length < 10) out.mismatches.push({ path: path || "$", reason }); return false; };
  if (typeof expected === "number" && typeof actual === "number") return withinTolerance(actual, expected, config) || miss("number outside the committed tolerance");
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return miss("expected an array");
    if (actual.length !== expected.length) return miss(`expected ${expected.length} item(s), found ${actual.length}`);
    if (config.ignoreOrder) return unorderedMatch(actual, expected, config, path, out);
    let ok = true;
    expected.forEach((item, index) => { if (!compareValues(actual[index], item, config, `${path}[${index}]`, out)) ok = false; });
    return ok;
  }
  if (isObject(expected)) {
    if (!isObject(actual)) return miss("expected an object");
    const expectedKeys = Object.keys(expected).sort();
    const actualKeys = Object.keys(actual).sort();
    const missing = expectedKeys.filter(key => !Object.hasOwn(actual, key));
    const extra = actualKeys.filter(key => !Object.hasOwn(expected, key));
    let ok = true;
    if (missing.length) { miss(`missing field(s): ${missing.slice(0, 5).join(", ")}`); ok = false; }
    if (extra.length) { miss(`unexpected field(s): ${extra.slice(0, 5).join(", ")}`); ok = false; }
    for (const key of expectedKeys) if (Object.hasOwn(actual, key) && !compareValues(actual[key], expected[key], config, `${path}.${key}`, out)) ok = false;
    return ok;
  }
  return Object.is(actual, expected) || miss("value differs");
}

/**
 * Multiset match: each expected item pairs with one distinct matching actual item. Items are compared with `itemConfig`
 * (CSV rows keep their cells in column order). Every probe's work is charged to `out`, nesting included.
 *
 * Without tolerances, "matches" is an equivalence relation, so a greedy pass finds a complete pairing whenever one
 * exists (and its step counts are those of evaluator 1.2.0). With a tolerance it is not transitive (1 matches 0 and 2,
 * but 0 does not match 2), and greedy pairing can miss a valid pairing; there the full compatibility graph is built
 * and a maximum bipartite matching (Hopcroft-Karp) decides, so the result does not depend on the order of the items.
 */
function unorderedMatch(actual: unknown[], expected: unknown[], itemConfig: OutputMatchConfig, path: string, out: Comparison) {
  const probe = (candidate: unknown, item: unknown) => {
    const scratch: Comparison = { compared: out.compared, mismatches: [] };
    const equal = compareValues(candidate, item, itemConfig, path, scratch);
    out.compared = scratch.compared;
    return equal;
  };
  let unmatched = 0;
  if (itemConfig.absoluteTolerance === 0 && itemConfig.relativeTolerance === 0) {
    const used = new Set<number>();
    for (const item of expected) {
      const found = actual.findIndex((candidate, index) => !used.has(index) && probe(candidate, item));
      if (found === -1) unmatched++; else used.add(found);
    }
  } else {
    const edges = expected.map(item => actual.flatMap((candidate, index) => probe(candidate, item) ? [index] : []));
    unmatched = expected.length - maximumMatching(edges, actual.length);
  }
  if (!unmatched) return true;
  if (out.mismatches.length < 10) out.mismatches.push({ path: path || "$", reason: `${unmatched} expected item(s) have no matching item` });
  return false;
}

/** Size of a maximum matching in a bipartite graph (Hopcroft-Karp, O(E·√V)). `edges[left]` lists the right vertices. */
function maximumMatching(edges: number[][], rightCount: number) {
  const NONE = -1;
  const matchLeft = new Array<number>(edges.length).fill(NONE);
  const matchRight = new Array<number>(rightCount).fill(NONE);
  const layer = new Array<number>(edges.length).fill(0);
  const bfs = () => {
    const queue: number[] = [];
    let found = false;
    for (let left = 0; left < edges.length; left++) {
      if (matchLeft[left] === NONE) { layer[left] = 0; queue.push(left); } else layer[left] = Infinity;
    }
    for (let head = 0; head < queue.length; head++) {
      const left = queue[head];
      for (const right of edges[left]) {
        const next = matchRight[right];
        if (next === NONE) found = true;
        else if (layer[next] === Infinity) { layer[next] = layer[left] + 1; queue.push(next); }
      }
    }
    return found;
  };
  // Iterative depth-first augmentation along the BFS layers (no recursion depth limit for large inputs).
  const augment = (start: number) => {
    const stack: { left: number; edge: number }[] = [{ left: start, edge: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.edge >= edges[frame.left].length) { layer[frame.left] = Infinity; stack.pop(); continue; }
      const right = edges[frame.left][frame.edge++];
      const next = matchRight[right];
      if (next === NONE) {
        // Flip the path: every frame's current edge becomes matched.
        for (let index = stack.length - 1; index >= 0; index--) {
          const { left, edge } = stack[index];
          const target = edges[left][edge - 1];
          matchRight[target] = left;
          matchLeft[left] = target;
        }
        return true;
      }
      if (layer[next] === layer[frame.left] + 1) stack.push({ left: next, edge: 0 });
    }
    return false;
  };
  let size = 0;
  while (bfs()) for (let left = 0; left < edges.length; left++) if (matchLeft[left] === NONE && augment(left)) size++;
  return size;
}

function csvCells(text: string) {
  return parseCsv(text).map(row => row.map(cell => {
    const number = cell.trim() !== "" && /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(cell.trim()) ? Number(cell) : null;
    return number !== null && Number.isFinite(number) ? number : cell;
  }));
}

function textLines(text: string, trim: boolean) {
  const lines = text.replace(/\r\n/g, "\n").split("\n").map(line => trim ? line.trim() : line);
  while (lines.length && lines.at(-1) === "") lines.pop();
  return lines;
}

/** Worst-case comparison steps for an expected value (each unordered item may be probed against every actual item). */
function worstCase(expected: unknown, config: OutputMatchConfig): number {
  if (Array.isArray(expected)) {
    const items = expected.reduce((sum: number, item) => sum + worstCase(item, config), 0);
    return 1 + (config.ignoreOrder ? expected.length * items : items);
  }
  if (isObject(expected)) return 1 + Object.values(expected).reduce((sum: number, value) => sum + worstCase(value, config), 0);
  return 1;
}

function csvWorstCase(rows: unknown[][], config: OutputMatchConfig) {
  const ordered = { ...config, ignoreOrder: false };
  if (!config.ignoreOrder) return worstCase(rows, ordered);
  const [head = [], ...data] = rows;
  return worstCase(head, ordered) + 1 + data.length * data.reduce((sum, row) => sum + worstCase(row, ordered), 0);
}

/** Parses committed expected output. A file that does not parse is the sponsor's material defect, not the participant's. */
function parseExpected(format: ArtifactFormat, text: string | undefined, config: OutputMatchConfig): unknown {
  if (text === undefined) throw new EvaluatorMaterialError(`The committed expected output ${config.expected} is missing.`);
  try {
    if (format === "json") return parseStrictJson(text);
    if (format === "csv") { const rows = csvCells(text); if (!rows.length) throw new Error("no rows"); return rows; }
    return textLines(text, config.trimWhitespace);
  } catch (error) {
    throw new EvaluatorMaterialError(`The committed expected output ${config.expected} is not valid ${format}: ${(error as Error).message.slice(0, 120)}`);
  }
}

const outputMatch: AdapterDefinition<OutputMatchConfig> = {
  id: "output-match@1", title: "Output comparison",
  description: "Compares the artifact with a committed expected-output file of the same format (JSON values, CSV cells or text lines). Numbers may differ within committed absolute or relative tolerances; JSON arrays and CSV data rows may be compared ignoring order. The expected file may be hidden from participants. Nothing is executed.",
  capabilities: { category: "structured-data", formats: ["json", "csv", "text"], verdict: true, metric: "mismatches", usesInputs: true, executesSubmission: false, deterministic: true },
  limits: { maxArtifactBytes: MiB, timeoutMs: 5000 },
  configHelp: '{"expected": "expected.json", "ignoreOrder": false, "absoluteTolerance": 0, "relativeTolerance": 0, "trimWhitespace": true}',
  config(raw) {
    if (!isObject(raw)) throw new Error('Provide {"expected": "<committed input file>"}.');
    keys(raw, ["expected", "ignoreOrder", "absoluteTolerance", "relativeTolerance", "trimWhitespace"]);
    const [expected] = fileList([raw.expected], "expected", 1);
    const tolerance = (value: unknown, field: string) => {
      const number = finite(value ?? 0, field)!;
      if (number < 0 || number > 1e12) throw new Error(`${field} must be from 0 to 1e12.`);
      return number;
    };
    for (const field of ["ignoreOrder", "trimWhitespace"]) {
      if (raw[field] !== undefined && typeof raw[field] !== "boolean") throw new Error(`${field} must be true or false.`);
    }
    return { expected, ignoreOrder: raw.ignoreOrder === true, absoluteTolerance: tolerance(raw.absoluteTolerance, "absoluteTolerance"),
      relativeTolerance: tolerance(raw.relativeTolerance, "relativeTolerance"), trimWhitespace: raw.trimWhitespace !== false };
  },
  inputNames: config => [config.expected],
  evaluationInputs: config => [config.expected],
  checkMaterial(config, inputs, format) {
    const expected = parseExpected(format, inputs.get(config.expected), config);
    const work = format === "csv" ? csvWorstCase(expected as unknown[][], config) : worstCase(expected, config);
    if (work > MAX_WORK) throw new Error(`The expected output ${config.expected} could need ${work} comparison steps; the limit is ${MAX_WORK}. Use fewer values, or turn ignoreOrder off.`);
  },
  evaluate({ text, format, config, inputs }) {
    const expected = parseExpected(format, inputs.get(config.expected), config);
    let actual: unknown;
    try { actual = format === "json" ? parseStrictJson(text) : format === "csv" ? csvCells(text) : textLines(text, config.trimWhitespace); }
    catch (error) { return fail(`The artifact is not valid ${format}: ${(error as Error).message.slice(0, 200)}`, { metric: 1 }); }
    const out = { compared: 0, mismatches: [] as { path: string; reason: string }[] };
    let ok: boolean;
    if (format === "csv" && config.ignoreOrder) {
      // Header row compared in place; data rows as a multiset.
      const [expectedHead, ...expectedRows] = expected as unknown[][];
      const [actualHead, ...actualRows] = actual as unknown[][];
      const ordered = { ...config, ignoreOrder: false };
      ok = compareValues(actualHead, expectedHead, ordered, "row 1", out);
      out.compared++;
      if (actualRows.length !== expectedRows.length) {
        if (out.mismatches.length < 10) out.mismatches.push({ path: "rows", reason: `expected ${expectedRows.length} data row(s), found ${actualRows.length}` });
        ok = false;
      } else ok = unorderedMatch(actualRows, expectedRows, ordered, "rows", out) && ok;
    } else ok = compareValues(actual, expected, config, "", out);
    const mismatches = out.mismatches.length;
    if (ok) return pass(`The artifact matches the committed expected output (${out.compared} comparison step(s)).`, { metric: 0, details: { compared: out.compared, mismatches: 0 } });
    return fail(`The artifact differs from the committed expected output at ${mismatches}${mismatches === 10 ? "+" : ""} location(s).`,
      { metric: mismatches, details: { compared: out.compared, mismatches, locations: out.mismatches } });
  },
};

/** What a method that runs commands needs from the agreement: named images, archives among the task's files, and paths of the repository. */
export interface CheckNeeds { environments: string[]; dependencies: string[]; protected: string[]; tests: { input: string; path: string }[]; runsSubmission: boolean;
  /** The longest its commands may take together. */
  seconds: number }
type RunSettings = { environment: string; timeoutSeconds: number; protected?: string[]; dependencies?: string[] };
export type RepositoryTestsConfig = RunSettings & { commands: string[]; tests?: { input: string; path: string }[] };
export type ProgramCase = { command: string; stdin?: string; expected: string };
export type ProgramOutputConfig = RunSettings & { build?: string; cases: ProgramCase[]; format: "json" | "csv" | "text";
  ignoreOrder: boolean; absoluteTolerance: number; relativeTolerance: number; trimWhitespace: boolean };
export type ScoreConfig = RunSettings & { run?: { command: string; stdin?: string }; scorer: { environment: string; command: string; files: string[]; example: string }; minimum?: number; maximum?: number };

const RUN_KEYS = ["environment", "timeoutSeconds", "protected", "dependencies"];
const MAX_CHECK_SECONDS = 1800;
const inputName = (value: unknown, field: string) => fileList([value], field, 1)[0];
function command(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim() || value.length > 1000 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)) throw new Error(`${field} must be a shell command of at most 1,000 characters.`);
  return value.trim();
}
function environmentName(value: unknown, field = "environment") {
  if (typeof value !== "string" || !/^[a-z][a-z0-9.-]{0,39}$/.test(value)) throw new Error(`${field} must name an environment this deployment offers, for example "node".`);
  return value;
}
/** Files or folders of the repository. A trailing slash is accepted for folders and dropped. */
function repositoryPath(value: unknown, field: string) {
  const path = typeof value === "string" ? value.replace(/\/$/, "") : "";
  const problem = pathProblem(path);
  if (problem) throw new Error(`${field} has a path that ${problem}.`);
  return path;
}
function runSettings(raw: Record<string, unknown>): RunSettings {
  const timeoutSeconds = natural(raw.timeoutSeconds ?? 300, "timeoutSeconds", MAX_CHECK_SECONDS)!;
  if (timeoutSeconds < 10) throw new Error("timeoutSeconds must be at least 10.");
  if (raw.protected !== undefined && (!Array.isArray(raw.protected) || raw.protected.length > 50)) throw new Error("protected must list at most 50 paths.");
  const guarded = [...new Set((raw.protected as unknown[] | undefined ?? []).map(path => repositoryPath(path, "protected")))];
  return { environment: environmentName(raw.environment), timeoutSeconds, ...(guarded.length ? { protected: guarded } : {}),
    ...(Array.isArray(raw.dependencies) && !raw.dependencies.length || raw.dependencies === undefined ? {} : { dependencies: fileList(raw.dependencies, "dependencies", 4) }) };
}
const RUNS = { category: "software", formats: ["change-set"], verdict: true, usesInputs: true, executesSubmission: true, deterministic: true } as const;
const unique = (names: (string | undefined)[]) => [...new Set(names.filter(name => name !== undefined))];

const repositoryTests: AdapterDefinition<RepositoryTestsConfig> = {
  id: "repository-tests@1", title: "Repository tests",
  description: "Applies the delivered changes to the task's repository and runs the committed commands in it, in order, in one isolated sandbox without a network. It passes when every command exits with 0. Committed test files are added after the changes, and a delivery that touches a protected path fails. Tests share a sandbox with the code they test, so code written to deceive them could; use a program-output or score criterion where that matters.",
  capabilities: { ...RUNS, metric: "passed-commands" },
  limits: { maxArtifactBytes: MiB, timeoutMs: MAX_CHECK_SECONDS * 1000 },
  configHelp: '{"environment": "node", "commands": ["npm test"], "timeoutSeconds": 300, "protected": ["test"], "tests": [{"input": "hidden.test.ts", "path": "test/hidden.test.ts"}], "dependencies": ["node_modules.tar.gz"]}',
  config(raw) {
    if (!isObject(raw)) throw new Error('Provide {"environment": "node", "commands": ["npm test"]}.');
    keys(raw, [...RUN_KEYS, "commands", "tests"]);
    if (!Array.isArray(raw.commands) || !raw.commands.length || raw.commands.length > 8) throw new Error("commands must list 1 to 8 shell commands.");
    if (raw.tests !== undefined && (!Array.isArray(raw.tests) || raw.tests.length > 16)) throw new Error("tests must list at most 16 files.");
    const tests = (raw.tests as unknown[] | undefined ?? []).map(item => {
      if (!isObject(item)) throw new Error('Each test file is {"input": "<committed input file>", "path": "<path in the repository>"}.');
      keys(item, ["input", "path"]);
      return { input: inputName(item.input, "tests.input"), path: repositoryPath(item.path, "tests.path") };
    });
    if (new Set(tests.map(item => item.path)).size !== tests.length) throw new Error("tests must not repeat a path.");
    return { ...runSettings(raw), commands: raw.commands.map(item => command(item, "commands")), ...(tests.length ? { tests } : {}) };
  },
  inputNames: config => unique((config.tests ?? []).map(item => item.input)),
  evaluationInputs: config => unique((config.tests ?? []).map(item => item.input)),
  check: config => ({ environments: [config.environment], dependencies: config.dependencies ?? [], protected: config.protected ?? [], tests: config.tests ?? [], runsSubmission: true, seconds: config.timeoutSeconds }),
};

/** One case as an output-match@1 configuration: the comparison rules are the same. */
export const caseMatch = (config: ProgramOutputConfig, item: ProgramCase): OutputMatchConfig => ({ expected: item.expected, ignoreOrder: config.ignoreOrder,
  absoluteTolerance: config.absoluteTolerance, relativeTolerance: config.relativeTolerance, trimWhitespace: config.trimWhitespace });

const programOutput: AdapterDefinition<ProgramOutputConfig> = {
  id: "program-output@1", title: "Program output",
  description: "Applies the delivered changes to the task's repository, builds it, and runs one command per case in an isolated sandbox without a network. What each command prints is compared outside the sandbox with a committed expected output, which the submitted code never sees. Comparison follows the output-match rules.",
  capabilities: { ...RUNS, metric: "passed-cases" },
  limits: { maxArtifactBytes: MiB, timeoutMs: MAX_CHECK_SECONDS * 1000 },
  configHelp: '{"environment": "python-3.12", "build": "python -m compileall -q .", "cases": [{"command": "python -m app", "stdin": "case1.csv", "expected": "case1.json"}], "format": "json", "absoluteTolerance": 0.001, "timeoutSeconds": 120, "protected": ["data"]}',
  config(raw) {
    if (!isObject(raw)) throw new Error('Provide {"environment": "node", "cases": [{"command": "node main.js", "expected": "<committed input file>"}]}.');
    keys(raw, [...RUN_KEYS, "build", "cases", "format", "ignoreOrder", "absoluteTolerance", "relativeTolerance", "trimWhitespace"]);
    if (!Array.isArray(raw.cases) || !raw.cases.length || raw.cases.length > 50) throw new Error("cases must list 1 to 50 cases.");
    const cases = raw.cases.map(item => {
      if (!isObject(item)) throw new Error('Each case is {"command": "...", "stdin": "<input file>", "expected": "<input file>"}.');
      keys(item, ["command", "stdin", "expected"]);
      return { command: command(item.command, "cases.command"), ...(item.stdin === undefined ? {} : { stdin: inputName(item.stdin, "cases.stdin") }), expected: inputName(item.expected, "cases.expected") };
    });
    const format = raw.format ?? "text";
    if (format !== "json" && format !== "csv" && format !== "text") throw new Error("format must be json, csv or text.");
    const { expected: _expected, ...match } = outputMatch.config({ expected: cases[0].expected, ignoreOrder: raw.ignoreOrder, absoluteTolerance: raw.absoluteTolerance, relativeTolerance: raw.relativeTolerance, trimWhitespace: raw.trimWhitespace });
    return { ...runSettings(raw), ...(raw.build === undefined ? {} : { build: command(raw.build, "build") }), cases, format, ...match };
  },
  inputNames: config => unique(config.cases.flatMap(item => [item.stdin, item.expected])),
  evaluationInputs: config => unique(config.cases.flatMap(item => [item.stdin, item.expected])),
  checkMaterial(config, inputs) { for (const item of config.cases) outputMatch.checkMaterial!(caseMatch(config, item), inputs, config.format); },
  check: config => ({ environments: [config.environment], dependencies: config.dependencies ?? [], protected: config.protected ?? [], tests: [], runsSubmission: true, seconds: config.timeoutSeconds }),
};

const score: AdapterDefinition<ScoreConfig> = {
  id: "score@1", title: "Score",
  description: "Scores a deliverable with the sponsor's own scorer. For repository changes, a committed command first produces the output in a sandbox. The scorer then runs in a second sandbox that holds only its committed files and that output, never the submitted code, and prints a number. Exit 0 gives the score and exit 1 rejects the output. When the scorer ends any other way, it runs again on a committed example output: if that works, the submission's output broke it and fails; if not, the scorer is defective and the criterion stays unresolved.",
  capabilities: { ...RUNS, category: "metric", formats: ["change-set", "json", "csv", "text"], metric: "score" },
  limits: { maxArtifactBytes: MiB, timeoutMs: MAX_CHECK_SECONDS * 1000 },
  configHelp: '{"environment": "python-3.12", "run": {"command": "python -m solver", "stdin": "instances.json"}, "scorer": {"environment": "python-3.12", "command": "python score.py output", "files": ["score.py", "answers.json"], "example": "example.txt"}, "minimum": 0.8, "timeoutSeconds": 300}. Leave out "run" when the deliverable itself is scored. The scorer finds what it scores in the file named output. example is a committed file with an output that the scorer accepts.',
  config(raw) {
    if (!isObject(raw)) throw new Error('Provide {"environment": "...", "scorer": {"command": "...", "files": ["..."], "example": "..."}}.');
    keys(raw, [...RUN_KEYS, "run", "scorer", "minimum", "maximum"]);
    if (!isObject(raw.scorer)) throw new Error('scorer must be {"command": "...", "files": ["<committed input file>"], "example": "<committed input file>"}.');
    keys(raw.scorer, ["environment", "command", "files", "example"]);
    if (raw.scorer.example === undefined) throw new Error("scorer.example must name a committed file with an output that the scorer accepts.");
    if (raw.run !== undefined) { if (!isObject(raw.run)) throw new Error('run must be {"command": "...", "stdin": "<input file>"}.'); keys(raw.run, ["command", "stdin"]); }
    const run = raw.run as Record<string, unknown> | undefined;
    const [minimum, maximum] = [finite(raw.minimum, "minimum"), finite(raw.maximum, "maximum")];
    if (minimum !== undefined && maximum !== undefined && minimum > maximum) throw new Error("minimum must not exceed maximum.");
    const files = fileList(raw.scorer.files, "scorer.files", 16);
    if (files.includes("output")) throw new Error("A scorer file cannot be named output: that is the file it scores.");
    return { ...runSettings(raw), ...(run ? { run: { command: command(run.command, "run.command"), ...(run.stdin === undefined ? {} : { stdin: inputName(run.stdin, "run.stdin") }) } } : {}),
      scorer: { environment: environmentName(raw.scorer.environment ?? raw.environment, "scorer.environment"), command: command(raw.scorer.command, "scorer.command"), files, example: inputName(raw.scorer.example, "scorer.example") },
      ...(minimum === undefined ? {} : { minimum }), ...(maximum === undefined ? {} : { maximum }) };
  },
  inputNames: config => unique([config.run?.stdin, ...config.scorer.files, config.scorer.example]),
  evaluationInputs: config => unique([config.run?.stdin, ...config.scorer.files, config.scorer.example]),
  check: config => ({ environments: unique([config.run ? config.environment : undefined, config.scorer.environment]), dependencies: config.dependencies ?? [], protected: config.protected ?? [], tests: [], runsSubmission: config.run !== undefined,
    // The scorer may run a second time, on its example.
    seconds: config.timeoutSeconds * (config.run ? 3 : 2) }),
};

export const ADAPTERS: Record<AdapterId, AdapterDefinition<any>> = {
  "sponsor-review@1": humanReview, "artifact-format@1": artifactFormat, "json-array-length@1": arrayLength, "json-schema@1": jsonSchema,
  "csv-schema@1": csvSchema, "numeric-metric@1": numericMetric, "document-structure@1": documentStructure, "patch-applies@1": patchApplies, "node-test@1": nodeTest,
  "output-match@1": outputMatch, "repository-tests@1": repositoryTests, "program-output@1": programOutput, "score@1": score,
};

export function adapter(id: string) {
  const found = (ADAPTERS as Record<string, AdapterDefinition<unknown>>)[id];
  if (!found) throw new Error("Unsupported verification method.");
  return found;
}

export function artifactText(content: Buffer) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(content);
  if (!text.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text)) throw new Error("The file is not safe UTF-8 text.");
  return text;
}

/** Runs one pure adapter. Input-dependent problems become a failed result; never an exception. */
export function runPureAdapter(id: string, format: ArtifactFormat, content: Buffer, config: unknown, inputs = new Map<string, string>()): AdapterResult {
  const definition = adapter(id);
  if (!definition.evaluate) throw new Error(`${id} is not a pure adapter.`);
  if (!(definition.capabilities.formats as readonly string[]).includes(format)) return fail(`${id} does not accept ${format} artifacts.`);
  if (content.length > definition.limits.maxArtifactBytes) return fail(`The artifact exceeds the ${definition.limits.maxArtifactBytes}-byte limit of ${id}.`);
  let text: string;
  try { text = artifactText(content); } catch { return fail(`The bytes do not satisfy the declared ${format} structure.`); }
  try { return definition.evaluate({ content, text, format, config: definition.config(config), inputs }); }
  catch (error) {
    // Material defects and programming errors are not the participant's failure; the engine records them as unresolved.
    if (error instanceof EvaluatorMaterialError || error instanceof TypeError || error instanceof ReferenceError) throw error;
    return fail(`The artifact could not be evaluated: ${(error as Error).message.slice(0, 300)}`);
  }
}

/** The public capability list. `available` reflects what this deployment can actually run. */
export function capabilityList(sandboxReady: boolean) {
  return ADAPTER_IDS.map(id => {
    const { title, description, capabilities, limits, configHelp } = ADAPTERS[id];
    const [name, version] = id.split("@");
    return { id, name, version: Number(version), title, description, capabilities, limits, configHelp,
      available: !capabilities.executesSubmission || sandboxReady,
      ...(capabilities.executesSubmission && !sandboxReady ? { unavailableReason: "This deployment has no verified isolation sandbox for executing submissions." } : {}) };
  });
}
