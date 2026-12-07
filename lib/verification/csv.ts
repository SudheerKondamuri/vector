/** Strict RFC 4180 parsing: comma separator, double-quote escaping, LF or CRLF row endings, equal row widths. */
export function parseCsv(text: string, maxRows = 200_000): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let mode: "start" | "bare" | "quoted" | "closed" = "start";
  const endField = () => { row.push(field); field = ""; mode = "start"; };
  const endRow = () => {
    endField();
    if (rows.length && row.length !== rows[0].length) throw new Error(`Row ${rows.length + 1} has ${row.length} fields; expected ${rows[0].length}.`);
    rows.push(row);
    if (rows.length > maxRows) throw new Error(`The CSV exceeds ${maxRows} rows.`);
    row = [];
  };
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (mode === "quoted") {
      if (character === '"' && text[index + 1] === '"') { field += '"'; index++; }
      else if (character === '"') mode = "closed";
      else field += character;
      continue;
    }
    if (character === ",") endField();
    else if (character === "\n" || (character === "\r" && text[index + 1] === "\n")) {
      if (character === "\r") index++;
      endRow();
    } else if (character === '"' && mode === "start") mode = "quoted";
    else if (character === '"' || character === "\r" || mode === "closed") throw new Error(`Malformed quoting near row ${rows.length + 1}.`);
    else { field += character; mode = "bare"; }
  }
  if (mode === "quoted") throw new Error("The CSV has an unclosed quoted field.");
  if (field.length || row.length || mode === "closed") endRow();
  if (!rows.length) throw new Error("The CSV has no rows.");
  return rows;
}

export const CSV_TYPES = ["string", "integer", "number", "boolean", "date"] as const;
export type CsvType = typeof CSV_TYPES[number];
export interface CsvColumn { name: string; type: CsvType; required?: boolean; unique?: boolean; minimum?: number; maximum?: number; enum?: string[]; maxLength?: number }
export interface CsvSchema { columns: CsvColumn[]; minRows?: number; maxRows?: number; allowExtraColumns?: boolean }

const INTEGER = /^-?(?:0|[1-9]\d*)$/;
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const DATE = /^\d{4}-\d\d-\d\d$/;

export function csvValue(type: CsvType, raw: string): number | string | boolean | null {
  if (type === "integer") return INTEGER.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
  if (type === "number") return NUMBER.test(raw) && Number.isFinite(Number(raw)) ? Number(raw) : null;
  if (type === "boolean") return raw === "true" ? true : raw === "false" ? false : null;
  if (type === "date") return DATE.test(raw) && new Date(`${raw}T00:00:00.000Z`).toISOString().startsWith(raw) ? raw : null;
  return raw;
}

export interface CsvViolation { row: number; column: string; message: string }

/** Validates a header row and typed cells. Row numbers are 1-based and count the header as row 1. */
export function validateCsv(rows: string[][], schema: CsvSchema, limit = 20) {
  const violations: CsvViolation[] = [];
  const report = (row: number, column: string, message: string) => { if (violations.length < limit) violations.push({ row, column, message }); };
  const [header, ...data] = rows;
  const positions = new Map(header.map((name, index) => [name, index]));
  if (positions.size !== header.length) report(1, "", "Header names must be unique.");
  for (const column of schema.columns) if (!positions.has(column.name)) report(1, column.name, "The required column is missing.");
  if (!schema.allowExtraColumns) for (const name of header) if (!schema.columns.some(column => column.name === name)) report(1, name, "This column is not in the committed schema.");
  if (schema.minRows !== undefined && data.length < schema.minRows) report(0, "", `Expected at least ${schema.minRows} data rows, found ${data.length}.`);
  if (schema.maxRows !== undefined && data.length > schema.maxRows) report(0, "", `Expected at most ${schema.maxRows} data rows, found ${data.length}.`);
  for (const column of schema.columns) {
    const index = positions.get(column.name);
    if (index === undefined) continue;
    const seen = new Set<string>();
    data.forEach((cells, offset) => {
      const raw = cells[index];
      const rowNumber = offset + 2;
      if (raw === "") { if (column.required !== false) report(rowNumber, column.name, "A value is required."); return; }
      const value = csvValue(column.type, raw);
      if (value === null) { report(rowNumber, column.name, `Expected ${column.type}.`); return; }
      if (typeof value === "number") {
        if (column.minimum !== undefined && value < column.minimum) report(rowNumber, column.name, `Must be at least ${column.minimum}.`);
        if (column.maximum !== undefined && value > column.maximum) report(rowNumber, column.name, `Must be at most ${column.maximum}.`);
      }
      if (column.enum && !column.enum.includes(raw)) report(rowNumber, column.name, "The value is not one of the allowed values.");
      if (column.maxLength !== undefined && [...raw].length > column.maxLength) report(rowNumber, column.name, `Must have at most ${column.maxLength} characters.`);
      if (column.unique) { if (seen.has(raw)) report(rowNumber, column.name, "Values must be unique."); seen.add(raw); }
    });
  }
  return { violations, dataRows: data.length };
}
