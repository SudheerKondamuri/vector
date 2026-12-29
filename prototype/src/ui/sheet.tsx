import { Fragment, useMemo, type ReactNode } from "react";
import { diffLines } from "diff";
import { readable, type Block, type Inline } from "@/lib/app-data/reader";
import { document, file } from "../data";

function text(parts: Inline[], mark?: (text: string) => ReactNode): ReactNode {
  return parts.map((part, index) => part.kind === "text" ? <Fragment key={index}>{mark ? mark(part.text) : part.text}</Fragment>
    : part.kind === "code" ? <code key={index}>{part.text}</code> : part.kind === "break" ? <br key={index} />
      : part.kind === "link" ? <a key={index} href={part.href} target="_blank" rel="noreferrer nofollow">{text(part.children, mark)}</a>
        : part.kind === "strong" ? <strong key={index}>{text(part.children, mark)}</strong> : part.kind === "em" ? <em key={index}>{text(part.children, mark)}</em> : <del key={index}>{text(part.children, mark)}</del>);
}
export const words = (parts: Inline[]): string => parts.map(part => part.kind === "text" || part.kind === "code" ? part.text : part.kind === "break" ? " " : words(part.children)).join("");
export const slug = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");

function Blocks({ blocks, mark }: { blocks: Block[]; mark?: (text: string) => ReactNode }) {
  return blocks.map((block, index) => {
    if (block.kind === "heading") { const Tag = `h${Math.min(block.level + 2, 6)}` as "h3"; return <Tag key={index} data-level={block.level} data-place={slug(words(block.children))}>{text(block.children, mark)}</Tag>; }
    if (block.kind === "paragraph") return <p key={index}>{text(block.children, mark)}</p>;
    if (block.kind === "code") return <pre key={index}>{block.text}</pre>;
    if (block.kind === "quote") return <blockquote key={index}><Blocks blocks={block.blocks} mark={mark} /></blockquote>;
    if (block.kind === "rule") return <hr key={index} />;
    if (block.kind === "list") { const List = block.start === null ? "ul" : "ol"; return <List key={index} start={block.start ?? undefined}>{block.items.map((item, at) => <li key={at}><Blocks blocks={item.blocks} mark={mark} /></li>)}</List>; }
    return <Table key={index} head={block.head.map(cell => text(cell, mark))} rows={block.rows.map(row => row.map(cell => text(cell, mark)))} />;
  });
}

/** A text in Markdown as a page. */
export function Words({ text: source }: { text: string }) { const read = useMemo(() => readable("document", source), [source]); return read.kind === "document" ? <div className="prose"><Blocks blocks={read.blocks} /></div> : null; }

const numeric = (value: ReactNode) => typeof value === "string" ? /^[\d.,\s]+$/.test(value) : Array.isArray(value) && value.length === 1 && numericNode(value[0]);
function numericNode(value: ReactNode): boolean { const child = (value as { props?: { children?: ReactNode } } | null)?.props?.children; return typeof child === "string" && /^[\d.,\s]+$/.test(child); }
function Table({ head, rows }: { head: ReactNode[]; rows: ReactNode[][] }) {
  return <div className="sheet-table"><table><thead><tr>{head.map((cell, at) => <th key={at} scope="col" data-num={numeric(rows[0]?.[at]) || undefined} data-place={typeof cell === "string" ? slug(cell) : undefined}>{cell}</th>)}</tr></thead>
    <tbody>{rows.map((row, line) => <tr key={line}>{row.map((cell, at) => <td key={at} data-num={numeric(cell) || undefined}>{cell}</td>)}</tr>)}</tbody></table></div>;
}

/** A delivered file as it is: a page, a table, data, code or a picture. Nothing in it becomes markup. */
export function Delivered({ id, name, mark }: { id: string; name: string; mark?: (text: string) => ReactNode }) {
  const key = `${id}/${name}`;
  if (/\.png$/.test(name)) return <Design id={id} />;
  if (/\.svg$/.test(name)) return <pre className="sheet-code">{file(key)}</pre>;
  const read = document(key);
  if (!read) return <p className="sheet-note">{name} opens as a download in the application.</p>;
  if (read.kind === "json") return <pre className="sheet-code">{read.text}</pre>;
  if (read.kind === "table") return <Table head={read.head} rows={read.rows} />;
  return <div className="prose"><Blocks blocks={read.blocks} mark={mark} /></div>;
}

export function Design({ id, small, alt = "The delivered design" }: { id: string; small?: boolean; alt?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- a recorded file of this local page
  return <img className={small ? "design-small" : "design"} src={file(`${id}/design.png`)} alt={alt} width={512} height={512} />;
}

/** A changed file with the lines that went and the lines that came. Long unchanged parts are folded. */
export function Change({ id, path, still }: { id: string; path: string; /** Inside a link, where nothing else can take the focus. */ still?: boolean }) {
  const parts = useMemo(() => diffLines(file(`${id}/before/${path}`) ?? "", file(`${id}/after/${path}`) ?? ""), [id, path]);
  let before = 0, after = 0;
  return (
    <div className="diff" role="table" aria-label={`Changes in ${path}`} tabIndex={still ? undefined : 0}>
      {parts.map((part, index) => {
        const lines = part.value.replace(/\n$/, "").split("\n"), kind = part.added ? "added" : part.removed ? "removed" : "same";
        const fold = kind === "same" && lines.length > 7;
        const shown = fold ? [...(index === 0 ? [] : lines.slice(0, 3)), null, ...(index === parts.length - 1 ? [] : lines.slice(-3))] : lines;
        let skipped = 0;
        return shown.map((line, at) => {
          if (line === null) { skipped = lines.length - (shown.length - 1); before += skipped; after += skipped; return <div key={`${index}-${at}`} className="diff-fold" role="row"><span role="cell">{skipped} unchanged lines</span></div>; }
          if (kind !== "added") before++;
          if (kind !== "removed") after++;
          return <div key={`${index}-${at}`} className="diff-line" data-kind={kind} role="row"><span role="cell" aria-label={kind === "same" ? undefined : kind}>{kind === "removed" ? before : after}</span><i aria-hidden="true">{kind === "added" ? "+" : kind === "removed" ? "−" : ""}</i><code role="cell">{line || " "}</code></div>;
        });
      })}
    </div>
  );
}
