import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { structuredPatch } from "diff";
import { readableKind, readAside } from "@/lib/app-data/aside";
import { placeName } from "@/lib/app-data/judge";
import { useLive } from "@/lib/app-data/live";
import { isPicture } from "@/lib/app-data/pictures";
import type { Block, Inline } from "@/lib/app-data/reader";
import { loadPicture, readText } from "@/lib/app-data/work";
import { Button } from "./kit";

export type Mark = (text: string) => ReactNode;
/** What was delivered never changes, so it is only asked for once. */
const FOREVER = { fresh: Infinity };

/** `still`: the text stands inside a link, so its own links are only text. */
function text(parts: Inline[], mark?: Mark, still?: boolean): ReactNode {
  return parts.map((part, index) => part.kind === "text" ? <Fragment key={index}>{mark ? mark(part.text) : part.text}</Fragment>
    : part.kind === "code" ? <code key={index}>{part.text}</code> : part.kind === "break" ? <br key={index} />
      : part.kind === "link" ? still ? <u key={index}>{text(part.children, mark, still)}</u> : <a key={index} href={part.href} target="_blank" rel="noreferrer noopener nofollow">{text(part.children, mark)}</a>
        : part.kind === "strong" ? <strong key={index}>{text(part.children, mark, still)}</strong> : part.kind === "em" ? <em key={index}>{text(part.children, mark, still)}</em> : <del key={index}>{text(part.children, mark, still)}</del>);
}
export const wordsOf = (parts: Inline[]): string => parts.map(part => part.kind === "text" || part.kind === "code" ? part.text : part.kind === "break" ? " " : wordsOf(part.children)).join("");

function Blocks({ blocks, mark, still }: { blocks: Block[]; mark?: Mark; still?: boolean }) {
  return blocks.map((block, index) => {
    // Below the headings of the page around it.
    if (block.kind === "heading") { const Tag = `h${Math.min(block.level + 2, 6)}` as "h3"; return <Tag key={index} data-level={block.level} data-place={placeName(wordsOf(block.children))}>{text(block.children, mark, still)}</Tag>; }
    if (block.kind === "paragraph") return <p key={index}>{text(block.children, mark, still)}</p>;
    if (block.kind === "code") return <pre key={index} tabIndex={still ? undefined : 0} aria-label={still ? undefined : "Code"}>{block.text}</pre>;
    if (block.kind === "quote") return <blockquote key={index}><Blocks blocks={block.blocks} mark={mark} still={still} /></blockquote>;
    if (block.kind === "rule") return <hr key={index} />;
    if (block.kind === "list") { const List = block.start === null ? "ul" : "ol"; return <List key={index} start={block.start ?? undefined}>{block.items.map((item, at) => <li key={at} data-checked={item.checked ?? undefined}>{item.checked !== null && <span role="img" aria-label={item.checked ? "Done" : "Open"}>{item.checked ? "☑ " : "☐ "}</span>}<Blocks blocks={item.blocks} mark={mark} still={still} /></li>)}</List>; }
    return <Table key={index} still={still} head={block.head.map(cell => text(cell, mark, still))} rows={block.rows.map(row => row.map(cell => text(cell, mark, still)))} />;
  });
}

/** A text that somebody wrote, as a page. It is there at once as it was typed, and formatted as soon as a separate thread has read it. */
export function Words({ text: source }: { text: string }) {
  const read = useLive(`words:${source}`, () => readAside("document", source), FOREVER).data;
  return <div className="prose">{read?.kind === "document" ? <Blocks blocks={read.blocks} /> : source.split(/\n{2,}/).map((part, index) => <p key={index}>{part}</p>)}</div>;
}

const numeric = (value: ReactNode) => typeof value === "string" ? /^[\d.,\s]+$/.test(value) : Array.isArray(value) && value.length === 1 && numericNode(value[0]);
function numericNode(value: ReactNode): boolean { const child = (value as { props?: { children?: ReactNode } } | null)?.props?.children; return typeof child === "string" && /^[\d.,\s]+$/.test(child); }
/** A table that is wider than the paper scrolls in its own frame, also with the keyboard. */
function Table({ head, rows, still }: { head: ReactNode[]; rows: ReactNode[][]; still?: boolean }) {
  const frame = useRef<HTMLDivElement>(null), [wide, setWide] = useState(false);
  useEffect(() => { const node = frame.current!, watch = new ResizeObserver(() => setWide(node.scrollWidth > node.clientWidth + 1)); watch.observe(node); watch.observe(node.firstElementChild!); return () => watch.disconnect(); }, []);
  return <div ref={frame} className="sheet-table" {...(wide && !still ? { tabIndex: 0, role: "group", "aria-label": "A wide table" } : undefined)}><table><thead><tr>{head.map((cell, at) => <th key={at} scope="col" data-num={numeric(rows[0]?.[at]) || undefined} data-place={typeof cell === "string" ? placeName(cell) : undefined}>{cell}</th>)}</tr></thead>
    <tbody>{rows.map((row, line) => <tr key={line}>{row.map((cell, at) => <td key={at} data-num={numeric(cell) || undefined}>{cell}</td>)}</tr>)}</tbody></table></div>;
}

export interface FileAt { url: string; name: string; sizeBytes: number; format?: string }
export const Loading = ({ lines = 4 }: { lines?: number }) => <div className="sheet-loading" role="status"><span className="sr">Loading</span>{Array.from({ length: lines }, (_, index) => <i key={index} style={{ width: `${[88, 96, 72, 90, 64, 82][index % 6]}%` }} />)}</div>;
/** `still`: inside a link, where nothing else can be pressed. */
export const Failed = ({ error, again, still }: { error: unknown; again: () => Promise<void>; still?: boolean }) => still ? <p className="sheet-note">This cannot be shown right now.</p>
  : <div className="sheet-failed" role="alert"><p>{error instanceof Error ? error.message : "This could not be loaded."}</p><Button onClick={() => void again()}>Try again</Button></div>;

/** A delivered file as it is: a page, a table, data, code or a picture. Nothing in it becomes markup, and nothing in it is loaded. `still`: it only stands there to be recognised, inside a link. */
export function FileSheet({ file, mark, still, alt }: { file: FileAt; mark?: Mark; still?: boolean; alt?: string }) {
  return isPicture(file.name) ? <Picture file={file} alt={alt ?? file.name} still={still} /> : <TextFile file={file} mark={mark} still={still} />;
}
function TextFile({ file, mark, still }: { file: FileAt; mark?: Mark; still?: boolean }) {
  const { data, error, again } = useLive(`file:${file.url}`, async () => {
    const found = await readText(file.url, file.sizeBytes), kind = readableKind(file.name, file.format);
    // JSON that has lines already is shown as it is.
    if ("reason" in found || !kind || (kind === "json" && found.text.trim().includes("\n"))) return found;
    return { ...found, read: await readAside(kind, found.text) };
  }, FOREVER);
  const [source, setSource] = useState(false);
  if (!data) return error ? <Failed error={error} again={again} still={still} /> : <Loading />;
  if ("reason" in data) return <p className="sheet-note">{data.reason}</p>;
  if (!data.text) return <p className="sheet-note">This file is empty.</p>;
  const read = "read" in data ? data.read : undefined, limit = still ? 60 : 5000, lines = (read?.kind === "json" ? read.text : data.text).replace(/\n$/, "").split("\n");
  const plain = <>{read === null && !still && <p className="sheet-note">This file could not be formatted, so here is its text.</p>}<pre className="sheet-code" tabIndex={still ? undefined : 0} aria-label={still ? undefined : file.name}>{lines.slice(0, limit).join("\n")}</pre>{lines.length > limit && !still && <p className="sheet-note">These are the first {limit.toLocaleString("en-GB")} of {lines.length.toLocaleString("en-GB")} lines. Download the file to read the rest.</p>}</>;
  if (!read || read.kind === "json" || source) return <>{source && read && <Which source={source} onChange={setSource} />}{plain}</>;
  return <>
    {!still && !mark && read.kind === "document" && <Which source={source} onChange={setSource} />}
    {read.kind === "table" ? <Table still={still} head={read.head} rows={mark ? read.rows.slice(0, 500).map(row => row.map(mark)) : read.rows.slice(0, limit)} /> : <div className="prose"><Blocks blocks={read.blocks} mark={mark} still={still} /></div>}
    {read.cut && !still && <p className="sheet-note"><strong>This is not the whole file.</strong> Download it to read the rest.</p>}
  </>;
}
const Which = ({ source, onChange }: { source: boolean; onChange: (source: boolean) => void }) => <p className="sheet-which"><button type="button" className="inline" onClick={() => onChange(!source)}>{source ? "Show it formatted" : "Show the plain text"}</button></p>;

/** The browser draws a picture from the bytes that were read, so nothing else is loaded. Its size is checked before anything decodes it. */
export function usePicture(file: FileAt | null) {
  const { data, error, again } = useLive(file && `picture:${file.url}`, () => loadPicture(file!.url, file!.sizeBytes), FOREVER), picture = data && "picture" in data ? data.picture : null, [shown, setShown] = useState<{ of: Blob; address: string } | null>(null);
  useEffect(() => { if (!picture) return; const address = URL.createObjectURL(picture); setShown({ of: picture, address }); return () => URL.revokeObjectURL(address); }, [picture]);
  return { address: shown && shown.of === picture ? shown.address : null, size: data && "picture" in data ? { width: data.width, height: data.height } : null, reason: data && "reason" in data ? data.reason : null, error, again };
}
export function Picture({ file, alt, small, still }: { file: FileAt; alt: string; small?: boolean; still?: boolean }) {
  const { address, size, reason, error, again } = usePicture(file), [broken, setBroken] = useState(false);
  if (!address) return reason ? <p className="sheet-note">{reason}</p> : error ? <Failed error={error} again={again} still={still} /> : <div className="design" data-loading />;
  if (broken) return <p className="sheet-note">This picture is damaged and cannot be shown. Download it to look at it.</p>;
  // eslint-disable-next-line @next/next/no-img-element -- its address only exists on this page
  return <img className={small ? "design-small" : "design"} src={address} alt={alt} width={size!.width} height={size!.height} onError={() => setBroken(true)} />;
}

export type Side = { url: string; sizeBytes: number; mode?: string } | null;
const FOLD = 7, MOST = 4000;
/** A changed file: two pictures next to each other, or the lines that went and the lines that came. `names`: what the two sides are called. */
export function Change({ path, before, after, still, names = ["Before", "After"] }: { path: string; before: Side; after: Side; /** Inside a link, where nothing else can take the focus. */ still?: boolean; names?: [string, string] }) {
  if (!isPicture(path)) return <Lines path={path} before={before} after={after} still={still} />;
  if (still) return after ? <Picture file={{ ...after, name: path }} alt="" still /> : <p className="sheet-note">This picture was deleted.</p>;
  return <div className="both">{[before, after].map((side, index) => <figure key={index}><figcaption>{names[index]}</figcaption>{side ? <Picture file={{ ...side, name: path }} alt={`${path}, ${names[index].toLowerCase()}`} /> : <p className="sheet-note">{index ? "It is deleted." : "There was none."}</p>}</figure>)}</div>;
}
/** Long unchanged parts are folded. */
function Lines({ path, before, after, still }: { path: string; before: Side; after: Side; still?: boolean }) {
  const { data, error, again } = useLive(`change:${before?.url} ${after?.url}`, async () => {
    const [old, next] = await Promise.all([before, after].map(side => side ? readText(side.url, side.sizeBytes) : { text: "" }));
    if ("reason" in next) return next;
    if ("reason" in old) return old;
    // A pathological pair is given up instead of blocking the page.
    const hunks = structuredPatch(path, path, old.text, next.text, "", "", { context: 3, timeout: 1500 })?.hunks;
    return hunks ? { hunks, last: old.text.replace(/\n$/, "").split("\n").length } : { reason: "These versions differ too much to compare here. Download them instead." };
  }, FOREVER);
  const mode = before?.mode && after?.mode && before.mode !== after.mode ? after.mode === "755" ? "It can be run as a program now." : "It cannot be run as a program any more." : null;
  const rows = useMemo(() => {
    if (!data || !("hunks" in data) || !data.hunks.length) return [];
    const list: { kind: "added" | "removed" | "same" | "fold"; at?: number; text: string }[] = [];
    let end = 0;
    for (const hunk of data.hunks) {
      const hidden = hunk.oldStart - 1 - end;
      if (hidden > 0) list.push({ kind: "fold", text: `${hidden} unchanged ${hidden === 1 ? "line" : "lines"}` });
      let left = hunk.oldStart, right = hunk.newStart;
      for (const line of hunk.lines) {
        if (line[0] === "\\") continue;
        if (line[0] === "+") list.push({ kind: "added", at: right++, text: line.slice(1) }); else if (line[0] === "-") list.push({ kind: "removed", at: left++, text: line.slice(1) }); else { list.push({ kind: "same", at: right++, text: line.slice(1) }); left++; }
      }
      end = left - 1;
    }
    if (data.last - end > FOLD) list.push({ kind: "fold", text: `${data.last - end} unchanged lines` });
    return list;
  }, [data]);
  if (!data) return error ? <Failed error={error} again={again} still={still} /> : <Loading />;
  if ("reason" in data) return <p className="sheet-note">{data.reason}</p>;
  if (!rows.length) return <p className="sheet-note">{mode ?? "The text is the same."}</p>;
  return (
    <div className="diff" role="table" aria-label={`Changes in ${path}`} tabIndex={still ? undefined : 0}>
      {mode && <div className="diff-fold" role="row"><span role="cell">{mode}</span></div>}
      {rows.slice(0, still ? 60 : MOST).map((row, index) => row.kind === "fold" ? <div key={index} className="diff-fold" role="row"><span role="cell">{row.text}</span></div>
        : <div key={index} className="diff-line" data-kind={row.kind} role="row"><span role="cell" aria-label={row.kind === "same" ? undefined : row.kind}>{row.at}</span><i aria-hidden="true">{row.kind === "added" ? "+" : row.kind === "removed" ? "−" : ""}</i><code role="cell">{row.text || " "}</code></div>)}
      {!still && rows.length > MOST && <div className="diff-fold" role="row"><span role="cell">{(rows.length - MOST).toLocaleString("en-GB")} more lines are not shown. Download the file to read all of it.</span></div>}
    </div>
  );
}
