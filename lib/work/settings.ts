/**
 * What the settings of a check ask for, in words, for the task page and for TASK.md. Checks that run commands are described where their
 * commands are shown. The sentences contain names that the sponsor chose, so whoever shows them has to show them as the sponsor's.
 */
type Config = Record<string, unknown>;
export interface Explained { lines: string[]; schema?: unknown }

const TYPES: Record<string, string> = { string: "text", integer: "a whole number", number: "a number", boolean: "true or false", date: "a date such as 2027-03-28" };
const MEASURES: Record<string, string> = { count: "the number of entries", sum: "the sum", mean: "the average", min: "the lowest value", max: "the highest value", value: "the value" };

const items = (value: unknown) => Array.isArray(value) ? value as unknown[] : [];
const names = (value: unknown) => items(value).map(item => `“${String(item)}”`).join(", ");
const between = (minimum: unknown, maximum: unknown) => minimum !== undefined && minimum === maximum ? `exactly ${String(minimum)}`
  : [minimum === undefined ? "" : `at least ${String(minimum)}`, maximum === undefined ? "" : `at most ${String(maximum)}`].filter(Boolean).join(" and ");

function column(value: unknown) {
  const { name, type, required, unique, minimum, maximum, enum: allowed, maxLength } = value as Config;
  const parts = [items(allowed).length ? `one of ${names(allowed)}` : TYPES[String(type)] ?? String(type), between(minimum, maximum), maxLength === undefined ? "" : `at most ${String(maxLength)} characters`,
    unique ? "each value only once" : "", required === false ? "may be empty" : ""];
  return `Column “${String(name)}”: ${parts.filter(Boolean).join(", ")}.`;
}

function measured({ aggregate, pointer, field, minimum, maximum }: Config, format?: string) {
  const what = MEASURES[String(aggregate)] ?? String(aggregate);
  const where = format === "csv" ? (field ? ` of the column “${String(field)}”` : "") : `${field ? ` of “${String(field)}”` : ""}${pointer ? ` at ${String(pointer)}` : ""}`;
  const ends = between(minimum, maximum);
  return `Measured is ${what}${where}.${ends ? ` It must be ${ends}.` : ""}`;
}

/** `format`: of the deliverable. It decides what some settings mean. */
export function checkSettings(method: string, config: unknown, format?: string): Explained {
  const set = (config && typeof config === "object" ? config : {}) as Config;
  switch (method) {
    case "artifact-format@1": return { lines: [format === "unified-diff" ? "It is a well-formed unified diff." : ["json", "csv"].includes(format ?? "") ? `It is well-formed ${format!.toUpperCase()}.` : "It is a readable text file in UTF-8."] };
    case "json-array-length@1": return { lines: ["The file is one JSON list. Its number of entries is measured."] };
    case "json-schema@1": return { lines: ["It fits this JSON Schema."], schema: set.schema };
    case "csv-schema@1": {
      const rows = between(set.minRows, set.maxRows);
      return { lines: [...items(set.columns).map(column), set.allowExtraColumns ? "Other columns are allowed." : "There are no other columns.", ...(rows ? [`Rows without the header: ${rows}.`] : [])] };
    }
    case "numeric-metric@1": return { lines: [measured(set, format)] };
    case "document-structure@1": {
      const words = between(set.minWords, set.maxWords);
      return { lines: [...(items(set.requiredHeadings).length ? [`These headings are there, written exactly like this: ${names(set.requiredHeadings)}.`] : []), ...(words ? [`Number of words: ${words}.`] : [])] };
    }
    case "output-match@1": {
      const tolerance = [set.absoluteTolerance ? `by up to ${String(set.absoluteTolerance)}` : "", set.relativeTolerance ? `by up to ${Number((Number(set.relativeTolerance) * 100).toPrecision(12))} percent` : ""].filter(Boolean).join(", or ");
      return { lines: ["It matches the expected output.", ...(tolerance && format !== "text" ? [`Numbers may differ ${tolerance}.`] : []), ...(set.ignoreOrder ? ["The order does not matter."] : []),
        ...(format === "text" && set.trimWhitespace !== false ? ["Spaces at the start and the end of a line do not count."] : [])] };
    }
    case "patch-applies@1": return { lines: [`The patch applies to ${names(set.files)}.`] };
    case "node-test@1": return { lines: [`After the patch is applied to ${names(set.files)}, these tests pass: ${names(set.tests)}. They run without a network, for at most ${String(set.timeoutSeconds ?? 30)} seconds.`] };
    default: return { lines: [] };
  }
}
