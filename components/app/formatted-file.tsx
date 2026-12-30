"use client";

import React from "react";
import type { Block, Inline, Readable } from "@/lib/app-data/reader";

function Text({ parts }: { parts: Inline[] }) {
  return parts.map((part, index) => {
    if (part.kind === "text") return <React.Fragment key={index}>{part.text}</React.Fragment>;
    if (part.kind === "code") return <code key={index}>{part.text}</code>;
    if (part.kind === "break") return <br key={index} />;
    if (part.kind === "link") return <a key={index} className="va-link" href={part.href} target="_blank" rel="noreferrer noopener"><Text parts={part.children} /></a>;
    const Tag = part.kind;
    return <Tag key={index}><Text parts={part.children} /></Tag>;
  });
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return blocks.map((block, index) => {
    if (block.kind === "paragraph") return <p key={index}><Text parts={block.children} /></p>;
    if (block.kind === "code") return <pre key={index}>{block.text}</pre>;
    if (block.kind === "rule") return <hr key={index} />;
    if (block.kind === "quote") return <blockquote key={index}><Blocks blocks={block.blocks} /></blockquote>;
    if (block.kind === "heading") {
      // Below the headings of the page around it.
      const Tag = `h${Math.min(6, block.level + 2)}` as "h3";
      return <Tag key={index}><Text parts={block.children} /></Tag>;
    }
    if (block.kind === "table") return (
      <div key={index} className="va-doc-table" tabIndex={0} role="region" aria-label="Table">
        <table>
          <thead><tr>{block.head.map((cell, at) => <th key={at} scope="col"><Text parts={cell} /></th>)}</tr></thead>
          <tbody>{block.rows.map((row, at) => <tr key={at}>{row.map((cell, column) => <td key={column}><Text parts={cell} /></td>)}</tr>)}</tbody>
        </table>
      </div>
    );
    const List = block.start === null ? "ul" : "ol";
    return (
      <List key={index} start={block.start ?? undefined}>
        {block.items.map((item, at) => (
          <li key={at} data-checked={item.checked ?? undefined}>
            {item.checked !== null && <span role="img" aria-label={item.checked ? "Done" : "Open"}>{item.checked ? "☑" : "☐"}</span>}
            <Blocks blocks={item.blocks} />
          </li>
        ))}
      </List>
    );
  });
}

/** A report or a table to read. It consists of the elements above and nothing else, whatever the file contains. */
export function FormattedFile({ file }: { file: Exclude<Readable, { kind: "json" }> }) {
  return (
    <div className="va-doc" data-table={file.kind === "table" || undefined} tabIndex={0} role="region" aria-label="File content">
      {file.kind === "document" ? <Blocks blocks={file.blocks} /> : (
        <table>
          <thead><tr>{file.head.map((cell, at) => <th key={at} scope="col">{cell}</th>)}</tr></thead>
          <tbody>{file.rows.map((row, at) => <tr key={at}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}</tbody>
        </table>
      )}
      {file.cut && <p className="va-hint"><strong>This is not the whole file.</strong> Choose “Source” or download it to read the rest.</p>}
    </div>
  );
}
