"use client";

import React, { useEffect, useMemo, useState } from "react";
import { structuredPatch, type StructuredPatchHunk } from "diff";
import { formatBytes, readText } from "@/lib/app-data/work";
import type { ChangeKind } from "@/lib/work/changes";

export interface ListedFile { path: string; sizeBytes: number; change?: ChangeKind }
interface Folder { name: string; path: string; folders: Folder[]; files: ListedFile[]; count: number }

function folderOf(files: ListedFile[]): Folder {
  const root: Folder = { name: "", path: "", folders: [], files: [], count: 0 };
  const known = new Map<string, Folder>([["", root]]);
  for (const file of files) {
    const segments = file.path.split("/");
    let at = root;
    root.count++;
    for (let depth = 1; depth < segments.length; depth++) {
      const path = segments.slice(0, depth).join("/");
      let next = known.get(path);
      if (!next) { next = { name: segments[depth - 1], path, folders: [], files: [], count: 0 }; known.set(path, next); at.folders.push(next); }
      next.count++;
      at = next;
    }
    at.files.push(file);
  }
  return root;
}

const MARK: Record<ChangeKind, string> = { added: "A", modified: "M", deleted: "D" };

function FolderNode({ folder, open, selected, onSelect }: { folder: Folder; open: boolean; selected: string | null; onSelect: (path: string) => void }) {
  const [expanded, setExpanded] = useState(open);
  // src/ containing only main/ reads as one line.
  let shown = folder;
  let name = folder.name;
  while (shown.folders.length === 1 && !shown.files.length) { shown = shown.folders[0]; name += `/${shown.name}`; }
  return (
    <li>
      <button type="button" className="va-tree-row" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <span className="va-tree-caret" data-open={expanded} aria-hidden="true" />
        <span className="va-tree-name">{name}</span>
        <span className="va-tree-size">{folder.count}</span>
      </button>
      {expanded && <FolderList folder={shown} open={open} selected={selected} onSelect={onSelect} />}
    </li>
  );
}

function FolderList({ folder, open, selected, onSelect }: { folder: Folder; open: boolean; selected: string | null; onSelect: (path: string) => void }) {
  return (
    <ul className="va-tree-list">
      {folder.folders.map(item => <FolderNode key={item.path} folder={item} open={open} selected={selected} onSelect={onSelect} />)}
      {folder.files.map(file => (
        <li key={file.path}>
          <button type="button" className="va-tree-row" data-selected={file.path === selected} aria-current={file.path === selected ? "true" : undefined} title={file.path} onClick={() => onSelect(file.path)}>
            {file.change
              ? <span className="va-tree-mark" data-change={file.change} title={file.change}>{MARK[file.change]}</span>
              : <span className="va-tree-caret" aria-hidden="true" data-leaf="true" />}
            <span className="va-tree-name">{file.path.slice(file.path.lastIndexOf("/") + 1)}</span>
            <span className="va-tree-size">{formatBytes(file.sizeBytes)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A file tree beside the content of the selected file. `children` shows that file. */
export function FileExplorer({ files, label, selected, onSelect, children }: {
  files: ListedFile[]; label: string; selected: string | null; onSelect: (path: string) => void; children: React.ReactNode;
}) {
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const matching = useMemo(() => wanted ? files.filter(file => file.path.toLowerCase().includes(wanted)) : files, [files, wanted]);
  const root = useMemo(() => folderOf(matching.slice(0, 5000)), [matching]);
  const open = wanted !== "" || files.length <= 40;
  return (
    <div className="va-files">
      <nav className="va-files-tree" aria-label={label}>
        {files.length > 12 && (
          <input type="search" className="va-input" aria-label={`Find a file in ${label}`} placeholder="Find a file" value={query} onChange={event => setQuery(event.target.value)} />
        )}
        {matching.length === 0 ? <div className="va-hint" style={{ padding: "8px 6px" }}>No file matches.</div>
          : <FolderList key={wanted} folder={root} open={open} selected={selected} onSelect={onSelect} />}
        {matching.length > 5000 && <div className="va-hint" style={{ padding: "8px 6px" }}>Showing 5,000 of {matching.length.toLocaleString()} files. Search to narrow the list.</div>}
      </nav>
      <div className="va-files-view">{children}</div>
    </div>
  );
}

type Loaded<T> = { key: string; value?: T; error?: string };
/** Loads whatever `key` identifies, ignoring answers for an earlier key. */
export function useLoaded<T>(key: string | null, load: () => Promise<T>): { value?: T; error?: string; retry: () => void } {
  const [state, setState] = useState<Loaded<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (key === null) return;
    let current = true;
    load().then(value => { if (current) setState({ key, value }); }, error => { if (current) setState({ key, error: error instanceof Error ? error.message : "This could not be loaded." }); });
    return () => { current = false; };
    // `load` belongs to `key`: a new function for the same key must not load again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt]);
  const own = state?.key === key ? state : null;
  return { value: own?.value, error: own?.error, retry: () => { setState(null); setAttempt(value => value + 1); } };
}

export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="va-callout" data-tone="fail" role="alert">
      <div style={{ flex: 1 }}>{message}</div>
      <button type="button" className="va-btn va-btn-sm" onClick={onRetry}>Try again</button>
    </div>
  );
}

export function FileHeader({ path, note, href, name }: { path: string; note?: string; href?: string; name?: string }) {
  return (
    <div className="va-file-head">
      <span className="va-mono va-file-path">{path}</span>
      {note && <span className="va-hint">{note}</span>}
      {href && <a className="va-btn va-btn-ghost va-btn-sm" href={href} download={name ?? path.split("/").at(-1)}>Download</a>}
    </div>
  );
}

function Lines({ text, prose }: { text: string; prose: boolean }) {
  const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  if (text === "") return <div className="va-hint va-file-note">This file is empty.</div>;
  const shown = lines.slice(0, 5000);
  return (
    <div className="va-code" data-prose={prose || undefined} tabIndex={0} role="region" aria-label="File content">
      <table><tbody>
        {shown.map((line, index) => <tr key={index}><td className="va-code-num">{index + 1}</td><td className="va-code-line">{line || " "}</td></tr>)}
      </tbody></table>
      {lines.length > shown.length && <div className="va-hint va-file-note">Showing the first 5,000 of {lines.length.toLocaleString()} lines. Download the file to read all of it.</div>}
    </div>
  );
}

/** One file as plain text. Nothing in it is rendered or executed. */
export function FileText({ url, path, sizeBytes }: { url: string; path: string; sizeBytes: number }) {
  const { value, error, retry } = useLoaded(url, () => readText(url, sizeBytes));
  return (
    <>
      <FileHeader path={path} note={formatBytes(sizeBytes)} href={url} />
      {error ? <LoadError message={error} onRetry={retry} /> : !value ? <div className="va-hint va-file-note">Loading…</div>
        : "reason" in value ? <div className="va-hint va-file-note">{value.reason}</div> : <Lines text={value.text} prose={/\.(md|markdown|txt)$/i.test(path)} />}
    </>
  );
}

/** Longer hunks are cut in the browser, with a notice in place of the rest. */
const MAX_DIFF_LINES = 4000;
type Side = { url: string; sizeBytes: number; mode?: string } | null;
const absent = { text: "" };

/** What changed in one file, or between two versions of it. */
export function FileDiff({ path, before, after, downloadUrl, labels = ["before", "after"] }: { path: string; before: Side; after: Side; downloadUrl?: string; labels?: [string, string] }) {
  const { value, error, retry } = useLoaded(`${before?.url} ${after?.url}`, async (): Promise<{ hunks: StructuredPatchHunk[] } | { reason: string }> => {
    const [old, next] = await Promise.all([before ? readText(before.url, before.sizeBytes) : absent, after ? readText(after.url, after.sizeBytes) : absent]);
    if ("reason" in old || "reason" in next) return { reason: "reason" in next ? next.reason : (old as { reason: string }).reason };
    // A pathological pair is abandoned instead of blocking the page.
    const hunks = structuredPatch(path, path, old.text, next.text, "", "", { context: 4, timeout: 1500 })?.hunks;
    return hunks ? { hunks } : { reason: "These versions differ too much to compare here. Download them instead." };
  });
  const modeChange = before?.mode && after?.mode && before.mode !== after.mode ? (after.mode === "755" ? "made executable" : "no longer executable") : null;
  const lines = value && "hunks" in value ? value.hunks.flatMap(hunk => hunk.lines) : [];
  const [added, removed] = [lines.filter(line => line.startsWith("+")).length, lines.filter(line => line.startsWith("-")).length];
  return (
    <>
      <FileHeader path={path} href={downloadUrl} note={[labels[0] !== "original" ? (!before ? `only in ${labels[1]}` : !after ? `only in ${labels[0]}` : null) : !before ? "new file" : !after ? "deleted" : null, modeChange, lines.length ? `+${added} −${removed}` : null].filter(Boolean).join(" · ")} />
      {error ? <LoadError message={error} onRetry={retry} /> : !value ? <div className="va-hint va-file-note">Comparing…</div>
        : "reason" in value ? <div className="va-hint va-file-note">{value.reason}</div>
        : value.hunks.length === 0 ? <div className="va-hint va-file-note">{modeChange ? `Only its permissions changed: ${modeChange}.` : "The text is identical."}</div>
        : (
          <div className="va-code" tabIndex={0} role="region" aria-label={`Changes to ${path}, ${labels[0]} and ${labels[1]}`}>
            <table><tbody>
              {value.hunks.map((hunk, index) => {
                let [left, right] = [hunk.oldStart, hunk.newStart];
                return (
                  <React.Fragment key={index}>
                    {index > 0 && <tr className="va-code-gap"><td colSpan={3}>⋯</td></tr>}
                    {hunk.lines.slice(0, MAX_DIFF_LINES).map((line, position) => {
                      const sign = line[0];
                      if (sign === "\\") return <tr key={position} className="va-code-gap"><td colSpan={3}>No newline at the end of the file</td></tr>;
                      const [oldNumber, newNumber] = [sign === "+" ? "" : left++, sign === "-" ? "" : right++];
                      return (
                        <tr key={position} data-sign={sign === "+" ? "added" : sign === "-" ? "removed" : undefined}>
                          <td className="va-code-num">{oldNumber}</td><td className="va-code-num">{newNumber}</td>
                          <td className="va-code-line"><span aria-hidden={sign === " "}>{sign}</span>{line.slice(1)}</td>
                        </tr>
                      );
                    })}
                    {hunk.lines.length > MAX_DIFF_LINES && <tr className="va-code-gap"><td colSpan={3}><strong>{(hunk.lines.length - MAX_DIFF_LINES).toLocaleString()} more changed lines are not shown.</strong> Download the file to review all of it.</td></tr>}
                  </React.Fragment>
                );
              })}
            </tbody></table>
          </div>
        )}
    </>
  );
}
