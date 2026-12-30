import { useState, type FormEvent } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { fileTitle, formatText } from "@/lib/app-data/judge";
import type { DiscoveryTask, Entry } from "@/lib/app-data/types";
import { count, list, lower, size } from "@/lib/app-data/words";
import { changesInFolder, changeSetBlob, readFolder, uploadBlob, workApi, type LocalFile, type Progress } from "@/lib/app-data/work";
import type { ChangedFile } from "@/lib/work/changes";
import { isLarge } from "@/lib/work/formats";
import { Button } from "./kit";

type Prepared = { kind: "text"; content: string } | { kind: "file"; file: File } | { kind: "changes"; folder: string; baseTree: string; changes: ChangedFile[]; files: LocalFile[]; skipped: string[] };
type Artifact = { name: string; base64: string } | { name: string; uploadId: string };

const base64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
};
/** `webkitdirectory` has no React property. */
export const asFolder = (element: HTMLInputElement | null) => { element?.setAttribute("webkitdirectory", ""); };
const SAID = { added: "new", modified: "changed", deleted: "deleted" } as const;

/** What a folder means as a delivery: only what is different from the original is sent. */
function Changes({ changes, skipped }: Pick<Extract<Prepared, { kind: "changes" }>, "changes" | "skipped">) {
  const of = (kind: ChangedFile["change"]) => changes.filter(item => item.change === kind).length, gone = of("deleted");
  return (
    <div className="slot-more">
      <p>{list((["added", "modified", "deleted"] as const).filter(of).map(kind => `${of(kind)} ${SAID[kind]}`))}.{skipped.length > 0 && ` Left out: ${skipped.join(", ")}`}</p>
      {gone > 0 && <p className="problem">Your folder does not have {lower(count(gone, "file"))} of the original, so {gone === 1 ? "it" : "they"} will be deleted. If you do not mean that, choose the whole folder.</p>}
      <ul className="slot-changes">{changes.slice(0, 200).map(item => <li key={item.path} data-change={item.change}><i aria-hidden="true" /><code>{item.path}</code><small>{SAID[item.change]}</small></li>)}{changes.length > 200 && <li>and {(changes.length - 200).toLocaleString("en-GB")} more</li>}</ul>
    </div>
  );
}

/** Handing work in by hand. Everything is read and compared here, in the browser, before anything is sent. */
export function Deliver({ task, entry, onSent }: { task: DiscoveryTask; /** The version that this one replaces. */ entry?: Entry; onSent: (created: boolean) => void }) {
  const [ready, setReady] = useState<Record<string, Prepared>>({}), [over, setOver] = useState<string | null>(null), [typing, setTyping] = useState<Record<string, boolean>>({}), [tried, setTried] = useState(false), [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ text: string; share: number } | null>(null), [error, setError] = useState<string | null>(null);
  // Finished uploads, so that a delivery refused for another reason does not send its files again.
  const [uploads] = useState(() => new Map<Prepared, string>());
  const project = task.materials?.find(item => item.repository), times = task.policies?.participation.maxRevisions ?? 1, missing = task.deliverables.filter(item => !ready[item.name]).map(item => item.format === "change-set" ? "the folder" : fileTitle(item));
  const put = (name: string, value: Prepared | null) => { setError(null); setReady(from => { const next = { ...from }; if (value) next[name] = value; else delete next[name]; return next; }); };

  const folder = async (name: string, chosen: File[]) => {
    if (!project || !chosen.length) return;
    put(name, null);
    const text = "Comparing your folder with the original";
    setProgress({ text, share: 0 });
    try {
      const base = await workApi.tree(task.id, project.id), { files, skipped } = readFolder(chosen, base.files);
      if (!files.some(file => base.files.some(item => item.path === file.path))) throw new Error("This folder has no file in common with the project. Choose the folder that contains the project's own files.");
      const changes = await changesInFolder(base.files, files, share => setProgress({ text, share }));
      if (!changes.length) throw new Error("This folder is the same as the original, so there is nothing to deliver.");
      put(name, { kind: "changes", folder: chosen[0].webkitRelativePath.split("/")[0] || "Your folder", baseTree: base.treeDigest, changes, files, skipped });
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The folder could not be read."); } finally { setProgress(null); }
  };
  const send = async (event: FormEvent) => {
    event.preventDefault(); setTried(true); setError(null);
    if (missing.length || busy || progress) return;
    setBusy(true);
    try {
      const artifacts: Artifact[] = [];
      for (const deliverable of task.deliverables) {
        const { name, format } = deliverable, item = ready[name];
        if (item.kind === "text") { artifacts.push({ name, base64: base64(new TextEncoder().encode(item.content)) }); continue; }
        if (item.kind === "file" && !isLarge(format)) { artifacts.push({ name, base64: base64(new Uint8Array(await item.file.arrayBuffer())) }); continue; }
        let uploadId = uploads.get(item);
        if (!uploadId) {
          const report: Progress = (step, share) => setProgress({ text: `${step === "reading" ? "Reading" : "Sending"} ${lower(fileTitle(deliverable))}`, share });
          uploadId = await uploadBlob(item.kind === "file" ? item.file : changeSetBlob(item.baseTree, item.changes, item.files), report);
          uploads.set(item, uploadId);
        }
        artifacts.push({ name, uploadId });
      }
      const { created } = await vectorApi.submitArtifacts(task.id, { manifestHash: task.manifestHash, artifacts, ...(entry ? { replaces: entry.submissionId } : {}) });
      onSent(created);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Your work could not be sent. Please try again."); } finally { setBusy(false); setProgress(null); }
  };

  return (
    <form className="deliver" onSubmit={event => void send(event)}>
      <h3>By yourself</h3><p>{task.deliverables.length === 1 ? "Finished? Put it here." : "Finished? Put the files here."}</p>
      <div className="sheet">{task.deliverables.map(item => { const { name, format } = item, isFolder = format === "change-set", has = ready[name], text = has?.kind === "text" || typing[name]; return (
        <div key={name} className="slot-box">
          {!text && <label className="slot" data-full={Boolean(has) || undefined} data-over={over === name || undefined} onDragEnter={() => setOver(name)} onDragLeave={() => setOver(null)} onDrop={() => setOver(null)}>
            <input type="file" multiple={isFolder} ref={isFolder ? asFolder : undefined} disabled={busy || progress !== null || (isFolder && !project)} aria-label={isFolder ? "The project with your changes" : name}
              onChange={event => { const chosen = [...event.target.files ?? []]; event.target.value = ""; if (isFolder) void folder(name, chosen); else if (chosen[0]) put(name, { kind: "file", file: chosen[0] }); }} />
            <strong>{isFolder ? "The project with your changes" : name}</strong>
            <span>{has?.kind === "changes" ? `${has.folder}, ${lower(count(has.changes.length, "file is", "files are"))} different` : has?.kind === "file" ? `${has.file.name}, ${size(has.file.size)}` : isFolder ? "Choose its folder. Only what you changed is sent." : "Choose the file, or drop it here."}</span>
          </label>}
          {text && <label className="slot-text"><strong>{name}</strong><textarea rows={8} disabled={busy} value={has?.kind === "text" ? has.content : ""} onChange={event => put(name, event.target.value ? { kind: "text", content: event.target.value } : null)} spellCheck={format === "markdown" || format === "text"} autoFocus /></label>}
          {!isFolder && format !== "file" && !(has?.kind === "file") && <button type="button" className="inline slot-switch" onClick={() => { put(name, null); setTyping(from => ({ ...from, [name]: !text })); }}>{text ? "Choose a file instead" : `Paste it as text instead (${formatText(format)})`}</button>}
          {has?.kind === "changes" && <Changes {...has} />}
        </div>); })}</div>
      {progress && <div className="sending" role="status"><p>{progress.text}…</p><progress max={1} value={progress.share} aria-label={progress.text} /></div>}
      {error ? <p className="slot-error" role="alert">{error}</p> : tried && missing.length > 0 && !progress && <p className="slot-error" role="alert">Add {list(missing)} first.</p>}
      <div className="tray-actions"><Button type="submit" look="main" busy={busy}>{busy ? "Sending…" : entry ? "Send this version" : "Deliver"}</Button><p className="small">{entry ? "It counts from now on. The version before it stays on record and cannot win any more." : times === 1 ? "You can deliver once. A delivery cannot be changed or taken back." : `You can deliver ${lower(count(times, "time"))}. Only the last one counts.`}</p></div>
    </form>
  );
}
