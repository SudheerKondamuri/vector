/**
 * Turns a file that somebody else wrote into a small tree that the page can show: Markdown as text with headings, lists and tables, a
 * data file as a table, JSON with one value per line. Nothing in the file becomes markup. HTML stays visible as text, pictures are
 * named instead of loaded, and only web and mail addresses become links.
 *
 * A hostile file can keep a parser busy for a very long time, so the page calls this in a thread of its own (reader.worker.ts).
 */
import { marked, type Token, type Tokens } from "marked";

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong" | "em" | "del"; children: Inline[] }
  | { kind: "link"; href: string; children: Inline[] }
  | { kind: "break" };
export type Block =
  | { kind: "heading"; level: number; children: Inline[] }
  | { kind: "paragraph"; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "list"; start: number | null; items: { checked: boolean | null; blocks: Block[] }[] }
  | { kind: "table"; head: Inline[][]; rows: Inline[][][] }
  | { kind: "rule" };
export type Readable = { kind: "document"; blocks: Block[]; cut: boolean } | { kind: "table"; head: string[]; rows: string[][]; cut: boolean } | { kind: "json"; text: string };
export type ReadableKind = Readable["kind"];

/** What a page can show at once without becoming slow. */
const LIMITS = { parts: 20_000, depth: 12, rows: 1_000, columns: 60 };
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
const decode = (text: string) => text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi, (whole, decimal, hex, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole;
});

function readMarkdown(source: string): Readable {
  let parts = 0, cut = false;
  /** False when the page has enough to show. The rest is only in the plain text, and the page says so. */
  const room = () => { if (parts >= LIMITS.parts) cut = true; else parts++; return !cut; };
  const plain = (text: string): Inline => ({ kind: "text", text });

  function inline(tokens: Token[] = [], depth = 0): Inline[] {
    const result: Inline[] = [];
    for (const token of tokens as Tokens.Generic[]) {
      if (!room()) break;
      if (depth > LIMITS.depth) result.push(plain(token.raw));
      else if (token.type === "strong" || token.type === "em" || token.type === "del") result.push({ kind: token.type, children: inline(token.tokens, depth + 1) });
      else if (token.type === "codespan") result.push({ kind: "code", text: token.text });
      else if (token.type === "br") result.push({ kind: "break" });
      else if (token.type === "link") {
        const children = inline(token.tokens, depth + 1);
        // Where a link leads is part of what is shown, unless the text is the address already.
        if (/^(?:https?:\/\/|mailto:)/i.test(token.href)) result.push({ kind: "link", href: token.href, children }, ...(token.text === token.href || `mailto:${token.text}` === token.href ? [] : [plain(` (${token.href})`)]));
        else result.push(...children, plain(` (${token.href})`));
      } else if (token.type === "image") result.push(plain(`[Picture: ${token.text || "no description"}, ${token.href.slice(0, 200)}]`));
      else if (token.type === "text" && token.tokens) result.push(...inline(token.tokens, depth + 1));
      else result.push(plain(token.type === "text" ? decode(token.text) : token.type === "escape" ? token.text : token.raw));
    }
    return result;
  }
  function blocks(tokens: Token[], depth = 0): Block[] {
    const result: Block[] = [];
    for (const token of tokens as Tokens.Generic[]) {
      if (token.type === "space" || token.type === "checkbox") continue;
      if (!room()) break;
      if (depth > LIMITS.depth) result.push({ kind: "code", text: token.raw });
      else if (token.type === "heading") result.push({ kind: "heading", level: token.depth, children: inline(token.tokens) });
      else if (token.type === "paragraph" || token.type === "text") result.push({ kind: "paragraph", children: inline(token.tokens ?? [token as Token]) });
      else if (token.type === "code") result.push({ kind: "code", text: token.text });
      else if (token.type === "hr") result.push({ kind: "rule" });
      else if (token.type === "blockquote") result.push({ kind: "quote", blocks: blocks(token.tokens ?? [], depth + 1) });
      else if (token.type === "list") result.push({ kind: "list", start: token.ordered ? Number(token.start) || 1 : null,
        items: (token as Tokens.List).items.map(item => ({ checked: item.task ? Boolean(item.checked) : null, blocks: blocks(item.tokens, depth + 1) })) });
      else if (token.type === "table") result.push({ kind: "table", head: (token as Tokens.Table).header.map(cell => inline(cell.tokens)), rows: (token as Tokens.Table).rows.flatMap(row => room() ? [row.map(cell => inline(cell.tokens))] : []) });
      // HTML, link definitions and whatever else there is: as it was written.
      else result.push({ kind: "code", text: token.raw.trimEnd() });
    }
    return result;
  }
  return { kind: "document", blocks: blocks(marked.lexer(source, { gfm: true })), cut };
}

/** Values separated by commas, semicolons or tabs, whichever the first line has most of. Quoted values may contain them, and line breaks. */
function readTable(source: string): Readable {
  const text = source.replace(/^\ufeff/, "");
  const first = text.slice(0, text.search(/\r?\n|$/));
  const [separator] = [",", ";", "\t"].map(mark => [mark, first.split(mark).length] as const).sort((a, b) => b[1] - a[1])[0];
  const rows: string[][] = [];
  let row: string[] = [], value = "", quoted = false, cut = false, cells = 0;
  const endRow = () => { row.push(value); value = ""; if (row.length > 1 || row[0] !== "") { rows.push(row); cells += Math.min(row.length, LIMITS.columns); } if (row.length > LIMITS.columns) cut = true; row = []; };
  for (let at = 0; at < text.length; at++) {
    const mark = text[at];
    if (quoted) {
      if (mark !== '"') value += mark;
      else if (text[at + 1] === '"') { value += '"'; at++; } else quoted = false;
    } else if (mark === '"' && value === "") quoted = true;
    else if (mark === separator) { row.push(value); value = ""; }
    else if (mark === "\n" || (mark === "\r" && text[at + 1] === "\n")) {
      if (mark === "\r") at++;
      endRow();
      if (rows.length > LIMITS.rows || cells >= LIMITS.parts) { cut ||= at + 1 < text.length; break; }
    } else value += mark;
  }
  if (value !== "" || row.length) endRow();
  if (quoted) throw new Error("A quoted value does not end.");
  const [head = [], ...body] = rows.map(item => item.slice(0, LIMITS.columns));
  return { kind: "table", head, rows: body, cut };
}

/** The same JSON with one value per line. Only the white space between its parts changes, so numbers and names stay exactly as delivered. */
function readJson(source: string): Readable {
  JSON.parse(source);
  const parts: string[] = [];
  let depth = 0;
  const line = () => `\n${"  ".repeat(depth)}`;
  const tokens = source.match(/"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? [];
  tokens.forEach((token, at) => {
    const [before, after] = [tokens[at - 1], tokens[at + 1]];
    if (token === "{" || token === "[") { depth++; parts.push(token, after === "}" || after === "]" ? "" : line()); }
    else if (token === "}" || token === "]") { depth--; parts.push(before === "{" || before === "[" ? "" : line(), token); }
    else parts.push(token, token === "," ? line() : token === ":" ? " " : "");
  });
  return { kind: "json", text: parts.join("") };
}

/** Throws if the text is not what its name says. */
export const readable = (kind: ReadableKind, text: string) => kind === "document" ? readMarkdown(text) : kind === "table" ? readTable(text) : readJson(text);
