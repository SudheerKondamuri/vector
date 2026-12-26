"use client";

import React, { useMemo, useState } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { isPicture } from "@/lib/app-data/pictures";
import { artifactUrl, formatBytes, materialUrl, workApi, type ChangeView } from "@/lib/app-data/work";
import type { SubmissionEvidenceView } from "@/lib/app-data/types";
import { formatName } from "./deliver-form";
import { FileDiff, FileExplorer, FileView, LoadError, useLoaded } from "./files";
import { Commands } from "./status-primitives";

type Artifact = SubmissionEvidenceView["artifacts"][number];
type Entry = { id: string; label: string };
type Changed = ChangeView["files"][number];

/** The content a path has in a delivered result: new, untouched or gone. */
function side(taskId: string, submissionId: string, name: string, view: ChangeView, path: string, original: Changed["before"]) {
  const changed = view.files.find(file => file.path === path);
  const facts = changed ? changed.after : original;
  return facts && { url: changed ? artifactUrl(submissionId, name, { path }) : materialUrl(taskId, view.repositoryId, path), sizeBytes: facts.sizeBytes, mode: facts.mode };
}

function Changes({ taskId, submissionId, artifact, other }: { taskId: string; submissionId: string; artifact: Artifact; other: Entry | null }) {
  const own = useLoaded(submissionId, () => workApi.changes(submissionId, artifact.name));
  const rival = useLoaded(other && other.id, () => workApi.changes(other!.id, artifact.name));
  const [chosen, setChosen] = useState<string | null>(null);
  const files = useMemo(() => {
    if (!own.value) return [];
    if (!other) return own.value.files.map(file => ({ path: file.path, sizeBytes: (file.after ?? file.before)!.sizeBytes, change: file.change }));
    if (!rival.value) return [];
    // Where the two results differ. A path that only one of them changed has its original content in the other.
    const [mine, theirs] = [own.value, rival.value].map(view => new Map(view.files.map(file => [file.path, file])));
    return [...new Set([...theirs.keys(), ...mine.keys()])].sort().flatMap(path => {
      const original = (mine.get(path) ?? theirs.get(path))!.before;
      const [left, right] = [theirs, mine].map(changes => changes.has(path) ? changes.get(path)!.after : original);
      if (left?.sha256 === right?.sha256 && left?.mode === right?.mode) return [];
      return [{ path, sizeBytes: (right ?? left)!.sizeBytes, change: !left ? "added" as const : !right ? "deleted" as const : "modified" as const }];
    });
  }, [own.value, rival.value, other]);
  const failed = own.error ? own : other && rival.error ? rival : null;
  if (failed) return <LoadError message={failed.error!} onRetry={failed.retry} />;
  if (!own.value || (other && !rival.value)) return <div className="va-hint">Loading changes…</div>;
  if (!files.length) return <div className="va-hint">Both submissions produce the same files.</div>;
  const path = files.some(file => file.path === chosen) ? chosen! : files[0].path;
  const changed = own.value.files.find(file => file.path === path);
  const original = (changed ?? rival.value?.files.find(file => file.path === path))!.before;
  const after = side(taskId, submissionId, artifact.name, own.value, path, original);
  const before = other ? side(taskId, other.id, artifact.name, rival.value!, path, original) : original && { url: materialUrl(taskId, own.value.repositoryId, path), sizeBytes: original.sizeBytes, mode: original.mode };
  return (
    <FileExplorer files={files} label={other ? "Files that differ" : "Changed files"} selected={path} onSelect={setChosen}>
      <FileDiff key={path} path={path} before={before} after={after} downloadUrl={after?.url} labels={other ? [other.label, "this submission"] : ["original", "delivered"]} />
    </FileExplorer>
  );
}

function Integrate({ submissionId, artifact, startedFrom }: { submissionId: string; artifact: Artifact; startedFrom?: string }) {
  const file = `changes-${submissionId.slice(0, 8)}.tar`;
  const command = `vector work apply ${file} --repo PATH_TO_YOUR_REPOSITORY${startedFrom ? ` --commit ${startedFrom}` : ""} --tree ${artifact.change!.resultTree}`;
  return (
    <details className="va-details">
      <summary>Bring this into your repository</summary>
      <div className="va-stack-sm">
        <ol style={{ margin: 0, paddingLeft: 20 }} className="va-stack-sm">
          <li>Download the changes as <a className="va-link" href={artifactUrl(submissionId, artifact.name)} download={file}>{file}</a>.</li>
          <li>
            Run this. It adds a branch with the delivered files on top of the commit you gave participants, and changes nothing else.
            <div style={{ marginTop: 6 }}><Commands title="In your terminal" value={command} /></div>
          </li>
          <li>Review and merge the branch as you would any other. If your project moved on since then, run its tests again after merging: the checks here covered the original commit.</li>
        </ol>
        <div className="va-hint">Without Git, download the complete repository instead. Its files carry the fingerprint <span className="va-mono" style={{ overflowWrap: "anywhere" }}>{artifact.change!.resultTree}</span>, the same one that was submitted and judged.</div>
      </div>
    </details>
  );
}

function Delivered({ taskId, submissionId, artifact, startedFrom, other, onError }: { taskId: string; submissionId: string; artifact: Artifact; startedFrom?: string; other: Entry | null; onError: (message: string) => void }) {
  const { change, source } = artifact;
  const [open, setOpen] = useState(isPicture(artifact.name));
  const link = artifactUrl(submissionId, artifact.name);
  const size = artifact.sizeBytes ?? 0;
  const theirs = useLoaded(other && !change && open ? other.id : null, async () => (await vectorApi.getSubmissionDetail(other!.id)).artifacts.find(item => item.name === artifact.name));
  return (
    <div className="va-stack-sm va-deliverable">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0 }}>
          <div className="va-mono" style={{ fontWeight: 500, overflowWrap: "anywhere" }}>{artifact.name}</div>
          <div className="va-hint">
            {change ? `${change.added} added, ${change.modified} modified, ${change.deleted.length} deleted` : formatName(artifact.format)} · {formatBytes(size)}
            {source?.pullRequest && <> · The participant names <a className="va-link" href={source.pullRequest} target="_blank" rel="noreferrer noopener">this pull request</a> as the origin</>}
          </div>
        </div>
        <div className="va-actions-row">
          {!change && (artifact.format !== "file" || isPicture(artifact.name)) && <button type="button" className="va-btn va-btn-sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? "Close" : "View"}</button>}
          {change && <a className="va-btn va-btn-sm" href={artifactUrl(submissionId, artifact.name, { view: "repository" })} download={`repository-${submissionId.slice(0, 8)}.tar`}>Download complete repository</a>}
          {change ? <a className="va-btn va-btn-sm" href={link} download={`changes-${submissionId.slice(0, 8)}.tar`}>Download changes</a>
            : <button type="button" className="va-btn va-btn-sm" onClick={() => void vectorApi.downloadSubmissionArtifact(submissionId, artifact.name).catch(error => onError(error instanceof Error ? error.message : "Download failed."))}>Download</button>}
        </div>
      </div>
      {change && <Changes key={`${submissionId} ${other?.id}`} taskId={taskId} submissionId={submissionId} artifact={artifact} other={other} />}
      {change && <Integrate submissionId={submissionId} artifact={artifact} startedFrom={startedFrom} />}
      {!change && open && (
        <div className="va-pane va-file-pane">
          {!other ? <FileView url={link} path={artifact.name} sizeBytes={size} format={artifact.format} />
            : theirs.error ? <LoadError message={theirs.error} onRetry={theirs.retry} />
            : theirs.value ? <FileDiff path={artifact.name} before={{ url: artifactUrl(other.id, artifact.name), sizeBytes: theirs.value.sizeBytes ?? 0 }} after={{ url: link, sizeBytes: size }} downloadUrl={link} labels={[other.label, "this submission"]} />
            : <div className="va-hint va-file-note">Loading…</div>}
        </div>
      )}
    </div>
  );
}

/** What a participant delivered: read it, compare it with another submission, and take it home. */
export function DeliveredWork({ taskId, submission, entries, onError }: { taskId: string; submission: SubmissionEvidenceView; entries: Entry[]; onError: (message: string) => void }) {
  const [otherId, setOtherId] = useState("");
  const { id } = submission.submission;
  const others = entries.filter(entry => entry.id !== id);
  const other = others.find(entry => entry.id === otherId) ?? null;
  return (
    <section className="va-stack-sm">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <h2 className="va-section-title">Delivered work</h2>
        {others.length > 0 && (
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            Compare with
            <select className="va-select" style={{ width: "auto", height: 32 }} value={other?.id ?? ""} onChange={event => setOtherId(event.target.value)}>
              <option value="">{submission.artifacts.some(artifact => artifact.change) ? "the original" : "nothing"}</option>
              {others.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            </select>
          </label>
        )}
      </div>
      {submission.artifacts.map(artifact => <Delivered key={`${id} ${artifact.name}`} taskId={taskId} submissionId={id} artifact={artifact} startedFrom={submission.startedFrom} other={other} onError={onError} />)}
    </section>
  );
}
