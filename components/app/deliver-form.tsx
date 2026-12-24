"use client";

import React, { useState } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { archiveBlob, changesInFolder, changeSetBlob, formatBytes, readFolder, uploadBlob, workApi, type LocalFile, type Progress } from "@/lib/app-data/work";
import type { DiscoveryTask, Entry } from "@/lib/app-data/types";
import type { ChangedFile } from "@/lib/work/changes";
import { isLarge } from "@/lib/work/formats";

type Prepared =
  | { kind: "text"; content: string; name?: string }
  | { kind: "bytes"; file: File }
  | { kind: "changes"; baseTree: string; changes: ChangedFile[]; files: LocalFile[]; skipped: string[] };

const base64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
};
const FORMAT_NAMES: Record<string, string> = { "change-set": "changes to the repository", file: "file of any type", json: "JSON", csv: "CSV", markdown: "Markdown", text: "plain text", "unified-diff": "unified diff" };
export const formatName = (format: string) => FORMAT_NAMES[format] ?? format;

/** `webkitdirectory` has no React property. */
export function FolderInput({ id, label, disabled, onChoose }: { id: string; label: string; disabled?: boolean; onChoose: (files: File[]) => void }) {
  return (
    <input id={id} type="file" multiple disabled={disabled} aria-label={label} ref={element => element?.setAttribute("webkitdirectory", "")}
      onChange={event => { const files = [...event.target.files ?? []]; event.target.value = ""; if (files.length) onChoose(files); }} />
  );
}

function ChangeSummary({ prepared }: { prepared: Extract<Prepared, { kind: "changes" }> }) {
  const { changes, skipped } = prepared;
  const deleted = changes.filter(item => item.change === "deleted");
  return (
    <div className="va-stack-sm">
      <div>
        <strong>{changes.length} file{changes.length === 1 ? "" : "s"} changed:</strong>{" "}
        {(["added", "modified", "deleted"] as const).map(kind => `${changes.filter(item => item.change === kind).length} ${kind}`).join(", ")}.
        {skipped.length > 0 && <span className="va-hint"> Not included: {skipped.join(", ")}</span>}
      </div>
      {deleted.length > 0 && (
        <div className="va-callout" data-tone="warn">
          <div>Your folder does not contain {deleted.length} file{deleted.length === 1 ? "" : "s"} of the original, so {deleted.length === 1 ? "it" : "they"} will be deleted. If you did not intend that, choose the complete folder.</div>
        </div>
      )}
      <ul className="va-change-list">
        {changes.slice(0, 200).map(item => <li key={item.path}><span className="va-tree-mark" data-change={item.change}>{item.change[0].toUpperCase()}</span> <span className="va-mono">{item.path}</span></li>)}
        {changes.length > 200 && <li className="va-hint">and {changes.length - 200} more</li>}
      </ul>
    </div>
  );
}

export function DeliverForm({ task, entry, onSubmitted }: { task: DiscoveryTask; /** The submission that this one replaces. */ entry?: Entry; onSubmitted: (created: boolean) => void }) {
  const max = task.policies?.participation.maxRevisions ?? 1;
  const [prepared, setPrepared] = useState<Record<string, Prepared>>({});
  const [progress, setProgress] = useState<{ label: string; share: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // Finished uploads, so that a submission refused for another reason does not send its files again.
  const [uploads] = useState(() => new Map<Prepared, string>());
  const repository = task.materials?.find(item => item.kind === "repository");
  const set = (name: string, value: Prepared | null) => setPrepared(current => {
    const next = { ...current };
    if (value) next[name] = value; else delete next[name];
    return next;
  });
  const complete = task.deliverables.every(item => prepared[item.name]);

  const chooseFolder = async (name: string, chosen: File[]) => {
    if (!repository) return;
    setError(null);
    set(name, null);
    setProgress({ label: "Comparing your folder with the original repository", share: 0 });
    try {
      const base = await workApi.tree(task.id, repository.id);
      const { files, skipped } = readFolder(chosen, base.files);
      if (!files.some(file => base.files.some(item => item.path === file.path))) throw new Error("This folder has no file in common with the repository. Choose the folder that contains the repository's own files.");
      const changes = await changesInFolder(base.files, files, share => setProgress({ label: "Comparing your folder with the original repository", share }));
      if (!changes.length) throw new Error("This folder is identical to the original repository, so there is nothing to deliver.");
      set(name, { kind: "changes", baseTree: base.treeDigest, changes, files, skipped });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The folder could not be read.");
    } finally { setProgress(null); }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSending(true);
    try {
      const artifacts: ({ name: string; base64: string } | { name: string; uploadId: string })[] = [];
      for (const { name } of task.deliverables) {
        const item = prepared[name];
        if (item.kind === "text") { artifacts.push({ name, base64: base64(new TextEncoder().encode(item.content)) }); continue; }
        const deliverable = task.deliverables.find(entry => entry.name === name)!;
        if (item.kind === "bytes" && !isLarge(deliverable.format)) { artifacts.push({ name, base64: base64(new Uint8Array(await item.file.arrayBuffer())) }); continue; }
        let uploadId = uploads.get(item);
        if (!uploadId) {
          const report: Progress = (step, share) => setProgress({ label: `${step === "reading" ? "Checking" : "Uploading"} ${name}`, share });
          uploadId = await uploadBlob(item.kind === "bytes" ? item.file : changeSetBlob(item.baseTree, item.changes, item.files), report);
          uploads.set(item, uploadId);
        }
        artifacts.push({ name, uploadId });
      }
      const { created } = await vectorApi.submitArtifacts(task.id, { manifestHash: task.manifestHash, artifacts, ...(entry ? { replaces: entry.submissionId } : {}) });
      onSubmitted(created);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The work could not be submitted.");
    } finally { setSending(false); setProgress(null); }
  };

  return (
    <form className="va-stack" onSubmit={submit}>
      {task.deliverables.map(({ name, format }) => {
        const item = prepared[name];
        const id = `deliver-${name}`;
        return (
          <div key={name} className="va-stack-sm va-deliverable">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "baseline" }}>
              <label className="va-label va-mono" htmlFor={id}>{name}</label>
              <span className="va-hint">{formatName(format)}</span>
            </div>
            {format === "change-set" ? (
              <>
                <div className="va-hint">Choose the folder with your edited copy of the repository. Vector compares it with the original here, in your browser, and sends only what changed.</div>
                <FolderInput id={id} label={name} disabled={sending || progress !== null || !repository} onChoose={files => void chooseFolder(name, files)} />
                {item?.kind === "changes" && <ChangeSummary prepared={item} />}
              </>
            ) : (
              <>
                <input id={id} type="file" disabled={sending} onChange={event => { const file = event.target.files?.[0]; set(name, file ? { kind: "bytes", file } : null); }} />
                {format !== "file" && item?.kind !== "bytes" && (
                  <textarea className="va-textarea va-mono" rows={5} disabled={sending} aria-label={`${name} content`} placeholder={`Or paste the ${formatName(format)} here`}
                    value={item?.kind === "text" ? item.content : ""} onChange={event => set(name, event.target.value ? { kind: "text", content: event.target.value } : null)} />
                )}
                {item?.kind === "bytes" && <div className="va-hint">{item.file.name}, {formatBytes(item.file.size)}</div>}
              </>
            )}
          </div>
        );
      })}
      {progress && (
        <div role="status">
          <div className="va-hint" style={{ marginBottom: 4 }}>{progress.label}…</div>
          <progress className="va-progress" max={1} value={progress.share} aria-label={progress.label} />
        </div>
      )}
      {error && <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>}
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        <button type="submit" className="va-btn va-btn-primary" disabled={!complete || sending || progress !== null}>{sending ? "Submitting…" : entry ? `Replace submission ${entry.revision}` : "Submit work"}</button>
        <span className="va-hint">{complete ? entry ? "The new submission counts from now. The earlier one stays on record and can no longer win." : max > 1 ? `You can submit up to ${max} times until the deadline. Only the latest one counts.` : "You can submit once. A submission cannot be changed or withdrawn." : `Add ${task.deliverables.filter(item => !prepared[item.name]).map(item => item.name).join(", ")} to submit.`}</span>
      </div>
    </form>
  );
}

/** A folder as one repository archive, for a sponsor's upload. */
export function folderArchive(chosen: File[]) {
  const { files, skipped } = readFolder(chosen);
  return { archive: archiveBlob(files), fileCount: files.length, skipped };
}
