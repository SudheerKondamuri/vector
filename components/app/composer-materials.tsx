"use client";

import Link from "next/link";
import React, { useState } from "react";
import { vectorApi, VectorApiError } from "@/lib/app-data/client";
import { formatBytes, uploadBlob, workApi, type Progress } from "@/lib/app-data/work";
import type { ArtifactFormat, SponsoredTaskDetail, WorkTerms } from "@/lib/app-data/types";
import { folderArchive, FolderInput } from "./deliver-form";
import { MaterialList } from "./task-materials";

/** Text files up to this size can also be used by automatic checks. */
const INPUT_LIMIT = 1024 * 1024;
const TEXT_TYPES: Record<string, ArtifactFormat> = { json: "json", csv: "csv", md: "markdown", markdown: "markdown", diff: "unified-diff", patch: "unified-diff" };
const PLAIN = /\.(txt|m?[jt]sx?|cjs|py|go|rs|java|rb|sh|sql|ya?ml|toml|xml|html|css|log)$/i;

function textFormat(name: string): ArtifactFormat | null {
  return TEXT_TYPES[name.split(".").at(-1)!.toLowerCase()] ?? (PLAIN.test(name) ? "text" : null);
}

export function ComposerMaterials({ task, work, locked, ensureTask, onTask, onWork, onConflict }: {
  task: SponsoredTaskDetail | null; work: WorkTerms; locked: boolean;
  /** The saved draft, saving it first when it is new. Null when that failed. */
  ensureTask: () => Promise<SponsoredTaskDetail | null>;
  onTask: (task: SponsoredTaskDetail) => void; onWork: (work: WorkTerms) => void; onConflict: () => void;
}) {
  const [origin, setOrigin] = useState<"github" | "folder" | "archive">("github");
  const [address, setAddress] = useState("");
  const [ref, setRef] = useState("");
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState<{ label: string; share?: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const run = async (label: string, operation: (task: SponsoredTaskDetail, report: Progress) => Promise<SponsoredTaskDetail>) => {
    setError(null);
    setNote(null);
    setBusy({ label });
    try {
      const current = await ensureTask();
      if (!current) { setError("The draft could not be saved. The message at the top of the page says why."); return; }
      onTask(await operation(current, (step, share) => setBusy({ label: step === "reading" ? "Checking the file" : "Uploading", share })));
    } catch (failure) {
      if (failure instanceof VectorApiError && failure.code === "revision-conflict") onConflict();
      setError(failure instanceof Error ? failure.message : "The files could not be added.");
    } finally { setBusy(null); }
  };
  const attachRepository = async (current: SponsoredTaskDetail, name: string, snapshotId: string) => {
    setBusy({ label: "Adding the repository" });
    return (await vectorApi.attachMaterial(current.id, current.revision, { kind: "repository", name: name.replace(/[^A-Za-z0-9 ._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 100) || "repository", snapshotId })).task;
  };

  const importGithub = () => run("Importing from GitHub", async current => {
    const { snapshot } = await workApi.importGithub(address.trim(), ref.trim());
    return attachRepository(current, address.trim().replace(/\/+$/, "").replace(/\.git$/, "").split("/").at(-1)!, snapshot.id);
  });
  const addFolder = (files: File[]) => run("Reading the folder", async (current, report) => {
    const { archive, skipped } = folderArchive(files);
    const { snapshot } = await workApi.snapshot(await uploadBlob(archive, report));
    if (skipped.length) setNote(`Left out: ${skipped.join(", ")}`);
    return attachRepository(current, files[0].webkitRelativePath.split("/")[0], snapshot.id);
  });
  const addArchive = (file: File) => run("Reading the archive", async (current, report) => {
    const { snapshot } = await workApi.snapshot(await uploadBlob(file, report));
    return attachRepository(current, file.name.replace(/\.tar$/, ""), snapshot.id);
  });
  const addFile = (file: File) => run("Reading the file", async (current, report) => {
    const format = textFormat(file.name);
    if (format && file.size <= INPUT_LIMIT) {
      return (await vectorApi.attachTaskInput(current.id, current.revision, { name: file.name, format, content: new Uint8Array(await file.arrayBuffer()), hidden })).task;
    }
    if (hidden) throw new Error("A hidden file must be text (JSON, CSV, Markdown, a patch or source code) and at most 1 MB, because only automatic checks read it.");
    return (await vectorApi.attachMaterial(current.id, current.revision, { kind: "file", name: file.name, uploadId: await uploadBlob(file, report) })).task;
  });

  const materials = task ? [...task.materials, ...task.inputs.filter(item => item.visibility !== "hidden").map(item => ({ id: item.id, kind: "document" as const, name: item.name, sizeBytes: item.sizeBytes, sha256: item.sha256, format: item.format }))] : [];
  const secret = task?.inputs.filter(item => item.visibility === "hidden") ?? [];
  const repository = task?.materials.find(item => item.kind === "repository");
  const removable = [...(task?.materials ?? []).map(item => ({ ...item, large: true })), ...(task?.inputs ?? []).map(item => ({ ...item, large: false }))];
  const input = (key: "summary" | "runtime" | "setup" | "test", label: string, placeholder: string, rows = 2) => (
    <div className="va-field">
      <label className="va-label" htmlFor={`work-${key}`}>{label}</label>
      <textarea id={`work-${key}`} className={`va-textarea${key === "setup" || key === "test" ? " va-mono" : ""}`} rows={rows} disabled={locked} value={work[key] ?? ""} placeholder={placeholder}
        onChange={event => { const next = { ...work }; if (event.target.value) next[key] = event.target.value; else delete next[key]; onWork(next); }} />
    </div>
  );

  return (
    <div className="va-pane va-pane-pad va-stack">
      <div>
        <h2 className="va-section-title">What participants start from</h2>
        <div className="va-hint">Add the code, data or documents the work needs. They are fixed when you commit, so everyone works from the same version.</div>
      </div>
      {task?.continues && (
        <div className="va-callout">
          <div>
            This task follows <Link className="va-link" href={`/workspace?view=task&task=${encodeURIComponent(task.continues.taskId)}`}>{task.continues.title}</Link>.{" "}
            {task.continues.materials.length ? "It starts from the work you accepted there. Add or remove files as this task needs." : "The work you accepted there is no longer attached."}
          </div>
        </div>
      )}

      {!locked && !repository && (
        <div className="va-stack-sm">
          <div className="va-label" id="repository-origin">Repository</div>
          <div className="va-segmented" role="group" aria-labelledby="repository-origin" style={{ alignSelf: "flex-start" }}>
            {([["github", "Public GitHub repository"], ["folder", "Folder on this computer"], ["archive", "Archive from the CLI"]] as const).map(([key, label]) => (
              <button key={key} type="button" className="va-seg-btn" data-active={origin === key} aria-pressed={origin === key} onClick={() => setOrigin(key)}>{label}</button>
            ))}
          </div>
          {origin === "github" && (
            <>
              <div className="va-import">
                <div className="va-field">
                  <label className="va-label" htmlFor="repository-address">Repository</label>
                  <input id="repository-address" className="va-input" value={address} placeholder="https://github.com/owner/name" onChange={event => setAddress(event.target.value)} />
                </div>
                <div className="va-field">
                  <label className="va-label" htmlFor="repository-ref">Branch, tag or commit</label>
                  <input id="repository-ref" className="va-input" value={ref} placeholder="Default branch" onChange={event => setRef(event.target.value)} />
                </div>
                <button type="button" className="va-btn va-btn-primary" disabled={busy !== null || !address.trim()} onClick={() => void importGithub()}>Import</button>
              </div>
              <div className="va-hint">Vector copies the commit as it is now. Later pushes do not change the task.</div>
            </>
          )}
          {origin === "folder" && (
            <>
              <FolderInput id="repository-folder" label="Repository folder" disabled={busy !== null} onChoose={files => void addFolder(files)} />
              <div className="va-hint">Everything in the folder is included, except <span className="va-mono">.git</span> and downloaded packages. Remove passwords and keys first: participants can read every file. A browser cannot tell which files are executable. For a private Git repository, prefer the archive from the CLI: it holds exactly the committed files.</div>
            </>
          )}
          {origin === "archive" && (
            <>
              <input type="file" accept=".tar" aria-label="Repository archive" disabled={busy !== null} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void addArchive(file); }} />
              <div className="va-hint">Create it in your Git repository with <span className="va-mono">vector repo pack --output repository.tar</span>. It holds the committed files only, without history. For an earlier commit or a tag, add <span className="va-mono">--commit NAME</span>.</div>
            </>
          )}
        </div>
      )}

      {!locked && (
        <div className="va-stack-sm">
          <label className="va-label" htmlFor="material-file">Other files</label>
          <input id="material-file" type="file" aria-label="Attach input file" disabled={busy !== null} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void addFile(file); }} />
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13 }}>
            <input type="checkbox" checked={hidden} onChange={event => setHidden(event.target.checked)} style={{ marginTop: 3 }} />
            <span>Hide the next file from participants. Automatic checks can use it, for example as the expected answer. Participants see that it exists, not what it holds.</span>
          </label>
          <div className="va-hint">Automatic checks can read text files up to 1 MB. Larger or other files are given to participants as they are.</div>
        </div>
      )}

      {busy && (
        <div role="status">
          <div className="va-hint" style={{ marginBottom: 4 }}>{busy.label}…</div>
          <progress className="va-progress" max={1} value={busy.share} aria-label={busy.label} />
        </div>
      )}
      {error && <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>}
      {note && <div className="va-hint" role="status">{note}</div>}

      {removable.length > 0 && !locked && (
        <ul className="va-item-list">
          {removable.map(item => (
            <li key={item.id} style={{ alignItems: "center" }}>
              <div style={{ minWidth: 0 }}>
                <div className="va-mono" style={{ overflowWrap: "anywhere" }}>{item.name}</div>
                <div className="va-hint">{"kind" in item && item.kind === "repository" ? `Repository, ${item.repository!.fileCount} files` : "format" in item && item.format ? item.format : "File"} · {formatBytes("kind" in item && item.kind === "repository" ? item.repository!.contentBytes : item.sizeBytes)}{"visibility" in item && item.visibility === "hidden" ? " · hidden from participants" : ""}</div>
              </div>
              <button type="button" className="va-btn va-btn-sm" disabled={busy !== null} aria-label={`Remove ${item.name}`}
                onClick={() => void run("Removing", async current => (await (item.large ? vectorApi.detachMaterial(current.id, current.revision, item.id) : vectorApi.removeTaskInput(current.id, current.revision, item.id))).task)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      {task && materials.length > 0 && (
        <details className="va-details" open={locked}>
          <summary>What participants will see</summary>
          <MaterialList key={materials.map(item => item.id).join()} taskId={task.id} materials={materials} continues={task.continues?.materials} />
        </details>
      )}
      {locked && secret.length > 0 && <div className="va-hint">Hidden from participants: {secret.map(item => item.name).join(", ")}</div>}

      <fieldset className="va-fieldset" disabled={locked}>
        <legend className="va-label">Who can read these files</legend>
        {([["open", "Anyone signed in, while the task is open", "People can judge the work before they reserve a slot."], ["participants", "Only people who reserve a slot", "Others see your description, and the number and types of files."]] as const).map(([value, label, hint]) => (
          <label key={value} className="va-choice">
            <input type="radio" name="work-access" value={value} checked={work.access === value} onChange={() => onWork({ ...work, access: value })} />
            <span><span>{label}</span><span className="va-hint" style={{ display: "block" }}>{hint}</span></span>
          </label>
        ))}
      </fieldset>
      {work.access === "participants" && (
        <>
          {input("summary", "Description for people who have not reserved", "A TypeScript service of about 40 files. The change concerns date handling in two modules.", 3)}
          <div className="va-hint">Once somebody has downloaded a file, you cannot take it back.</div>
        </>
      )}

      <div className="va-stack-sm" style={{ paddingTop: 12, borderTop: "1px solid var(--va-border)" }}>
        <div>
          <h3 className="va-section-title" style={{ fontSize: 14, letterSpacing: 0 }}>How to work with them</h3>
          <div className="va-hint">Optional. Leave empty what does not apply.</div>
        </div>
        {input("runtime", "Environment", "Node.js 22 and npm")}
        <div className="va-grid-2">
          {input("setup", "Setup commands", "npm ci", 3)}
          {input("test", "Test commands", "npm test", 3)}
        </div>
      </div>
    </div>
  );
}
