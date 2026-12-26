"use client";

import React, { useState } from "react";
import { formatBytes, materialUrl, workApi } from "@/lib/app-data/work";
import type { DiscoveryTask, Material } from "@/lib/app-data/types";
import type { SnapshotSource } from "@/lib/work/records";
import { FileExplorer, FileView, LoadError, useLoaded } from "./files";

const isDocument = (item: Material) => item.kind !== "repository";

/** The file somebody new to a repository would open first. */
function firstFile(files: { path: string }[]) {
  return files.find(file => /^readme(\.(md|txt|rst))?$/i.test(file.path))?.path ?? files.find(file => !file.path.includes("/"))?.path ?? files[0]?.path ?? null;
}

export function SourceNote({ source }: { source: SnapshotSource }) {
  if (source.kind === "folder") return <>Uploaded by the sponsor as a folder.</>;
  if (source.kind === "accepted") return <>Accepted work from an earlier task of this sponsor, assembled by Vector.</>;
  const commit = <span className="va-mono" title={source.commit}>{source.commit.slice(0, 12)}</span>;
  const place = source.url ? <a href={source.url} target="_blank" rel="noreferrer noopener" className="va-link">{source.url.replace(/^https:\/\//, "")}</a> : null;
  return (
    <>
      {source.kind === "github"
        ? <>Imported by Vector from {place} at commit {commit}{source.onDefaultBranch ? ", which is on its default branch." : ". Vector could not confirm that this commit is on the repository's default branch."}</>
        : <>Uploaded by the sponsor, who states it is commit {commit}{place ? <> of {place}</> : null}.</>}
      {source.omitted?.length ? <> Left out: {source.omitted.slice(0, 5).join(", ")}{source.omitted.length > 5 ? ` and ${source.omitted.length - 5} more` : ""} (links and submodules).</> : null}
    </>
  );
}

function Repository({ taskId, item }: { taskId: string; item: Material }) {
  const { value: tree, error, retry } = useLoaded(item.id, () => workApi.tree(taskId, item.id));
  const [chosen, setChosen] = useState<string | null>(null);
  const selected = chosen ?? (tree ? firstFile(tree.files) : null);
  const file = tree?.files.find(entry => entry.path === selected);
  return (
    <div className="va-stack-sm">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0, flex: "1 1 260px" }}>
          <div style={{ fontWeight: 600 }}>{item.name}</div>
          <div className="va-hint">
            {item.repository!.fileCount.toLocaleString()} file{item.repository!.fileCount === 1 ? "" : "s"}, {formatBytes(item.repository!.contentBytes)}. <SourceNote source={item.repository!.source} />
          </div>
        </div>
        <a className="va-btn va-btn-sm" href={materialUrl(taskId, item.id)} download={`${item.name}.tar`}>Download repository</a>
      </div>
      {error ? <LoadError message={error} onRetry={retry} /> : !tree ? <div className="va-hint">Loading files…</div> : (
        <FileExplorer files={tree.files} label={`Files in ${item.name}`} selected={selected} onSelect={setChosen}>
          {file && <FileView url={materialUrl(taskId, item.id, file.path)} path={file.path} sizeBytes={file.sizeBytes} />}
        </FileExplorer>
      )}
    </div>
  );
}

/** Neither text nor a picture that can be shown. */
const PACKED = /\.(tar|gz|tgz|zip|7z|bz2|xz|zst|gif|pdf|parquet|sqlite|docx|xlsx|pptx|woff2?)$/i;

function Document({ taskId, item, accepted }: { taskId: string; item: Material; accepted: boolean }) {
  const [open, setOpen] = useState(false);
  const url = materialUrl(taskId, item.id);
  return (
    <li style={{ display: "block" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16 }}>
        <div style={{ minWidth: 0 }}>
          <div className="va-mono" style={{ overflowWrap: "anywhere" }}>{item.name}</div>
          <div className="va-hint">{formatBytes(item.sizeBytes)}{item.format ? ` · ${item.format}` : ""}{accepted ? " · accepted work from an earlier task of this sponsor" : ""}</div>
        </div>
        <div className="va-actions-row" style={{ flexWrap: "nowrap" }}>
          {!PACKED.test(item.name) && <button type="button" className="va-btn va-btn-sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? "Close" : "View"}</button>}
          <a className="va-btn va-btn-sm" href={url} download={item.name}>Download</a>
        </div>
      </div>
      {open && <div className="va-pane va-file-pane" style={{ marginTop: 10 }}><FileView url={url} path={item.name} sizeBytes={item.sizeBytes} /></div>}
    </li>
  );
}

/** Everything the work starts from, readable in place. `continues` names what is accepted work of an earlier task. */
export function MaterialList({ taskId, materials, continues }: { taskId: string; materials: Material[]; continues?: { name: string }[] | null }) {
  const documents = materials.filter(isDocument);
  return (
    <div className="va-stack">
      {materials.filter(item => item.kind === "repository").map(item => <Repository key={item.id} taskId={taskId} item={item} />)}
      {documents.length > 0 && <ul className="va-item-list">{documents.map(item => <Document key={item.id} taskId={taskId} item={item} accepted={continues?.some(entry => entry.name === item.name) ?? false} />)}</ul>}
    </div>
  );
}

/** The materials by name, for somebody who has to sign in to open them. */
export function MaterialNames({ materials, summary }: { materials: (Pick<Material, "id" | "name" | "sizeBytes"> & { repository?: { fileCount: number } | null })[]; summary?: string }) {
  return (
    <div className="va-stack-sm">
      {summary && <p className="va-prose">{summary}</p>}
      <ul className="va-item-list">
        {materials.map(item => (
          <li key={item.id}>
            <span className="va-mono">{item.name}</span>
            <span className="va-hint">{item.repository ? `Repository, ${item.repository.fileCount.toLocaleString()} files` : formatBytes(item.sizeBytes)}</span>
          </li>
        ))}
      </ul>
      <p className="va-hint" style={{ margin: 0 }}>Sign in to open the files.</p>
    </div>
  );
}

/** What can be known about materials that only participants may read. */
export function Feasibility({ facts, summary }: { facts: NonNullable<DiscoveryTask["feasibility"]>; summary?: string }) {
  const { repository } = facts;
  return (
    <div className="va-stack-sm">
      {summary && <p className="va-prose">{summary}</p>}
      <div className="va-callout">
        <div>
          The sponsor shares the materials only with participants: you can read them once you reserve a slot.{" "}
          There {facts.count === 1 ? "is 1 item" : `are ${facts.count} items`}, {formatBytes(facts.sizeBytes)} in total.
          {repository && <> The repository has {repository.fileCount.toLocaleString()} files, mostly {repository.types.slice(0, 4).map(item => item.type === "other" ? "files without a known type" : `.${item.type}`).join(", ")}.</>}
        </div>
      </div>
    </div>
  );
}
