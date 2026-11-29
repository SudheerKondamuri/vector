import { createHash } from "node:crypto";

/** RFC 8785 JSON Canonicalization Scheme: UTF-16 key ordering and ECMAScript numbers.
 * Inputs are I-JSON values; Unicode is deliberately never normalized.
 */
export function canonicalJson(value: unknown): string {
  const ancestors = new Set<object>();
  const validString = (text: string) => {
    if (text.isWellFormed ? !text.isWellFormed() : /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text)) {
      throw new Error("Canonical JSON rejects unpaired Unicode surrogates");
    }
    return JSON.stringify(text);
  };
  const encode = (input: unknown, depth: number): string => {
    if (depth > 100) throw new Error("Canonical JSON exceeds its nesting limit");
    if (input === null) return "null";
    if (typeof input === "string") return validString(input);
    if (typeof input === "boolean") return input ? "true" : "false";
    if (typeof input === "number") {
      if (!Number.isFinite(input)) throw new Error("Canonical JSON requires finite numbers");
      return JSON.stringify(input);
    }
    if (typeof input !== "object") throw new Error("Unsupported canonical JSON value");
    if (ancestors.has(input)) throw new Error("Canonical JSON rejects cycles");
    ancestors.add(input);
    try {
      if (Array.isArray(input)) {
        if (Object.keys(input).length !== input.length) throw new Error("Canonical JSON rejects sparse or augmented arrays");
        return `[${Array.from(input, (entry) => encode(entry, depth + 1)).join(",")}]`;
      }
      if (![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw new Error("Canonical JSON requires plain objects");
      if (Object.getOwnPropertySymbols(input).length) throw new Error("Canonical JSON rejects symbol keys");
      return `{${Object.keys(input).sort().map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(input, key)!;
        if (!Object.hasOwn(descriptor, "value")) throw new Error("Canonical JSON rejects accessors");
        return `${validString(key)}:${encode(descriptor.value, depth + 1)}`;
      }).join(",")}}`;
    } finally { ancestors.delete(input); }
  };
  return encode(value, 0);
}

/** JSON.parse alone silently accepts duplicate keys; commitments must not. */
export function parseStrictJson(text: string): unknown {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > 8 * 1024 * 1024) throw new Error("JSON exceeds its 8MiB input limit");
  let cursor = 0;
  const space = () => { while (/[\x20\t\r\n]/.test(text[cursor] ?? "!")) cursor++; };
  const string = (): string => {
    const start = cursor++;
    while (cursor < text.length) {
      if (text[cursor] === "\\") { cursor += 2; continue; }
      if (text[cursor++] === '"') return JSON.parse(text.slice(start, cursor));
    }
    throw new Error("Unterminated JSON string");
  };
  const read = (depth: number): unknown => {
    if (depth > 100) throw new Error("JSON exceeds its nesting limit");
    space();
    if (text[cursor] === '"') return string();
    if (text[cursor] === "{") {
      cursor++; space();
      const result = Object.create(null) as Record<string, unknown>;
      if (text[cursor] === "}") { cursor++; return result; }
      while (true) {
        space();
        if (text[cursor] !== '"') throw new Error("Expected JSON object key");
        const key = string();
        if (Object.hasOwn(result, key)) throw new Error(`Duplicate JSON key: ${key}`);
        space();
        if (text[cursor++] !== ":") throw new Error("Expected JSON colon");
        result[key] = read(depth + 1); space();
        if (text[cursor] === "}") { cursor++; return result; }
        if (text[cursor++] !== ",") throw new Error("Expected JSON object separator");
      }
    }
    if (text[cursor] === "[") {
      cursor++; space();
      const result: unknown[] = [];
      if (text[cursor] === "]") { cursor++; return result; }
      while (true) {
        result.push(read(depth + 1)); space();
        if (text[cursor] === "]") { cursor++; return result; }
        if (text[cursor++] !== ",") throw new Error("Expected JSON array separator");
      }
    }
    const token = /^(?:null|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(cursor))?.[0];
    if (!token) throw new Error("Invalid JSON value");
    cursor += token.length;
    return JSON.parse(token);
  };
  const result = read(0); space();
  if (cursor !== text.length) throw new Error("Unexpected trailing JSON content");
  canonicalJson(result);
  return result;
}

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function commitment(value: unknown): `sha256:${string}` {
  return `sha256:${sha256(canonicalJson(value))}`;
}
