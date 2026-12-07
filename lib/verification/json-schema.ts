/**
 * A deterministic subset of JSON Schema (2020-12 keyword semantics) for committed data contracts.
 *
 * Supported: type, enum, const, properties, required, additionalProperties, minProperties, maxProperties,
 * items, minItems, maxItems, uniqueItems, minimum, maximum, exclusiveMinimum, exclusiveMaximum,
 * minLength, maxLength, description, title.
 * Excluded on purpose: pattern and format (regular-expression cost depends on the input), $ref and
 * remote references (no resolution), and composition keywords. Unknown keywords are rejected when the
 * agreement is drafted, so a committed schema never silently ignores a requirement.
 */
export type Schema = Record<string, unknown>;

const TYPES = ["null", "boolean", "object", "array", "number", "integer", "string"] as const;
const KEYWORDS = new Set(["type", "enum", "const", "properties", "required", "additionalProperties", "minProperties", "maxProperties",
  "items", "minItems", "maxItems", "uniqueItems", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength",
  "description", "title"]);
const MAX_DEPTH = 32;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown) { return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 1_000_000; }

/** Throws a readable message if the schema uses anything outside the supported subset. */
export function checkSchema(schema: unknown, path = "#", depth = 0): asserts schema is Schema {
  if (depth > MAX_DEPTH) throw new Error(`${path}: the schema is nested too deeply.`);
  if (!isObject(schema)) throw new Error(`${path}: each schema must be a JSON object.`);
  for (const [key, value] of Object.entries(schema)) {
    if (!KEYWORDS.has(key)) throw new Error(`${path}: the keyword "${key}" is not supported by json-schema@1.`);
    if (key === "type") {
      const types = Array.isArray(value) ? value : [value];
      if (!types.length || types.some(type => !TYPES.includes(type as typeof TYPES[number]))) throw new Error(`${path}/type: use JSON Schema type names.`);
    } else if (key === "enum") {
      if (!Array.isArray(value) || !value.length || value.length > 200) throw new Error(`${path}/enum: provide 1 to 200 values.`);
    } else if (key === "properties") {
      if (!isObject(value)) throw new Error(`${path}/properties: provide an object of schemas.`);
      for (const [name, child] of Object.entries(value)) checkSchema(child, `${path}/properties/${name}`, depth + 1);
    } else if (key === "additionalProperties") {
      if (typeof value !== "boolean") checkSchema(value, `${path}/additionalProperties`, depth + 1);
    } else if (key === "items") {
      checkSchema(value, `${path}/items`, depth + 1);
    } else if (key === "required") {
      if (!Array.isArray(value) || value.some(item => typeof item !== "string")) throw new Error(`${path}/required: list property names.`);
    } else if (["minProperties", "maxProperties", "minItems", "maxItems", "minLength", "maxLength"].includes(key)) {
      if (!count(value)) throw new Error(`${path}/${key}: use a nonnegative integer.`);
    } else if (["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"].includes(key)) {
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${path}/${key}: use a finite number.`);
    } else if (key === "uniqueItems") {
      if (typeof value !== "boolean") throw new Error(`${path}/uniqueItems: use true or false.`);
    } else if ((key === "description" || key === "title") && typeof value !== "string") {
      throw new Error(`${path}/${key}: use a string.`);
    }
  }
}

function typeOf(value: unknown): typeof TYPES[number] {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value as "boolean" | "object" | "string";
}

/** Structural equality with sorted object keys, matching JSON Schema's instance equality. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

export interface SchemaViolation { path: string; keyword: string; message: string }

/** Validates an instance and returns at most `limit` violations in document order. */
export function validateSchema(schema: Schema, instance: unknown, limit = 20): SchemaViolation[] {
  const violations: SchemaViolation[] = [];
  const report = (path: string, keyword: string, message: string) => { if (violations.length < limit) violations.push({ path: path || "/", keyword, message }); };
  const visit = (rule: Schema, value: unknown, path: string, depth: number) => {
    if (violations.length >= limit || depth > MAX_DEPTH) return;
    const actual = typeOf(value);
    if (rule.type !== undefined) {
      const allowed = (Array.isArray(rule.type) ? rule.type : [rule.type]) as string[];
      if (!allowed.includes(actual) && !(actual === "integer" && allowed.includes("number"))) {
        report(path, "type", `Expected ${allowed.join(" or ")}, found ${actual}.`);
        return;
      }
    }
    if (rule.const !== undefined && canonical(rule.const) !== canonical(value)) report(path, "const", "The value differs from the required constant.");
    if (Array.isArray(rule.enum) && !rule.enum.some(option => canonical(option) === canonical(value))) report(path, "enum", "The value is not one of the allowed values.");
    if (typeof value === "number") {
      if (typeof rule.minimum === "number" && value < rule.minimum) report(path, "minimum", `Must be at least ${rule.minimum}.`);
      if (typeof rule.maximum === "number" && value > rule.maximum) report(path, "maximum", `Must be at most ${rule.maximum}.`);
      if (typeof rule.exclusiveMinimum === "number" && value <= rule.exclusiveMinimum) report(path, "exclusiveMinimum", `Must exceed ${rule.exclusiveMinimum}.`);
      if (typeof rule.exclusiveMaximum === "number" && value >= rule.exclusiveMaximum) report(path, "exclusiveMaximum", `Must be below ${rule.exclusiveMaximum}.`);
    }
    if (typeof value === "string") {
      const length = [...value].length;
      if (typeof rule.minLength === "number" && length < rule.minLength) report(path, "minLength", `Must have at least ${rule.minLength} characters.`);
      if (typeof rule.maxLength === "number" && length > rule.maxLength) report(path, "maxLength", `Must have at most ${rule.maxLength} characters.`);
    }
    if (Array.isArray(value)) {
      if (typeof rule.minItems === "number" && value.length < rule.minItems) report(path, "minItems", `Must contain at least ${rule.minItems} items.`);
      if (typeof rule.maxItems === "number" && value.length > rule.maxItems) report(path, "maxItems", `Must contain at most ${rule.maxItems} items.`);
      if (rule.uniqueItems === true && new Set(value.map(canonical)).size !== value.length) report(path, "uniqueItems", "Items must be unique.");
      if (isObject(rule.items)) value.forEach((item, index) => visit(rule.items as Schema, item, `${path}/${index}`, depth + 1));
    }
    if (isObject(value)) {
      const keys = Object.keys(value);
      if (typeof rule.minProperties === "number" && keys.length < rule.minProperties) report(path, "minProperties", `Must have at least ${rule.minProperties} properties.`);
      if (typeof rule.maxProperties === "number" && keys.length > rule.maxProperties) report(path, "maxProperties", `Must have at most ${rule.maxProperties} properties.`);
      for (const name of (rule.required as string[] | undefined) ?? []) if (!(name in value)) report(`${path}/${escape(name)}`, "required", "This property is required.");
      const properties = isObject(rule.properties) ? rule.properties : {};
      for (const key of keys) {
        const child = `${path}/${escape(key)}`;
        if (key in properties) visit(properties[key] as Schema, value[key], child, depth + 1);
        else if (rule.additionalProperties === false) report(child, "additionalProperties", "This property is not allowed.");
        else if (isObject(rule.additionalProperties)) visit(rule.additionalProperties, value[key], child, depth + 1);
      }
    }
  };
  visit(schema, instance, "", 0);
  return violations;
}

function escape(token: string) { return token.replaceAll("~", "~0").replaceAll("/", "~1"); }
