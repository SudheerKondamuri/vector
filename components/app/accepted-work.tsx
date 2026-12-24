"use client";

import React from "react";
import Link from "next/link";
import { vectorApi } from "@/lib/app-data/client";
import { formatShortTimestamp } from "@/lib/app-data/selectors";
import type { AcceptedWork } from "@/lib/app-data/types";
import { artifactUrl, formatBytes } from "@/lib/app-data/work";
import { useVectorApp } from "./app-provider";
import { formatName } from "./deliver-form";
import { LoadError, useLoaded } from "./files";

const taskPage = (taskId: string, tab = "") => `/workspace?view=task&task=${encodeURIComponent(taskId)}${tab && `&tab=${tab}`}`;

function Files({ work }: { work: AcceptedWork }) {
  const { notify } = useVectorApp();
  const id = work.submissionId.slice(0, 8);
  return (
    <ul className="va-item-list">
      {work.deliverables.map(({ name, format, sizeBytes, change }) => (
        <li key={name} style={{ flexWrap: "wrap" }}>
          <div style={{ minWidth: 0 }}>
            <div className="va-mono" style={{ overflowWrap: "anywhere" }}>{name}</div>
            <div className="va-hint">{change ? `${change.added} added, ${change.modified} modified, ${change.deleted} deleted` : formatName(format)} · {formatBytes(sizeBytes)}</div>
          </div>
          <div className="va-actions-row">
            {change && <a className="va-btn va-btn-sm" aria-label={`Download the complete repository of ${work.title}`} href={artifactUrl(work.submissionId, name, { view: "repository" })} download={`repository-${id}.tar`}>Complete repository</a>}
            {change ? <a className="va-btn va-btn-sm" aria-label={`Download the changes of ${work.title}`} href={artifactUrl(work.submissionId, name)} download={`changes-${id}.tar`}>Changes</a>
              : <button type="button" className="va-btn va-btn-sm" aria-label={`Download ${name} of ${work.title}`} onClick={() => void vectorApi.downloadSubmissionArtifact(work.submissionId, name).catch(error => notify(error instanceof Error ? error.message : "The download failed.", "fail"))}>Download</button>}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** All work of this account that was accepted and paid for: what it received as a sponsor, and what it delivered. */
export function AcceptedWorkList() {
  const { value, error, retry } = useLoaded("accepted-work", () => vectorApi.listAcceptedWork());
  if (error) return <LoadError message={error} onRetry={retry} />;
  if (!value) return <div className="va-hint">Loading accepted work…</div>;
  if (!value.work.length) {
    return (
      <div className="va-empty-state">
        <h2 className="va-empty-title">No accepted work yet</h2>
        <p className="va-empty-body">Work appears here with its files once it was accepted and paid: what participants delivered to you, and what you delivered to others.</p>
      </div>
    );
  }
  const received = value.work.filter(item => item.role === "sponsor");
  const groups = [{ title: "Delivered to you", work: received }, { title: "Delivered by you", work: value.work.filter(item => item.role === "participant") }].filter(group => group.work.length);
  return (
    <div className="va-stack" style={{ maxWidth: 944 }}>
      {received.length > 0 && <p className="va-hint" style={{ margin: 0 }}>These are exactly the files that were checked and paid for. A repository can be downloaded complete, or as changes to add to your own copy.</p>}
      {groups.map(group => (
        <section key={group.title}>
          <h2 className="va-section-title">{group.title}</h2>
          {group.work.map(item => (
            <article key={item.submissionId} className="va-accepted">
              <div className="va-accepted-head">
                <div style={{ minWidth: 0 }}>
                  <h3 className="va-accepted-title"><Link className="va-link" href={taskPage(item.taskId, "submissions")}>{item.title}</Link></h3>
                  <div className="va-hint">{item.participant && `By ${item.participant} · `}Payment recorded {formatShortTimestamp(item.recordedAt)}</div>
                </div>
                <div className="va-num" style={{ fontWeight: 600, whiteSpace: "nowrap" }}>{item.reward.display}</div>
              </div>
              <Files work={item} />
              {item.followUps.length > 0 && <div className="va-hint">Continued in {item.followUps.map((next, index) => <React.Fragment key={next.taskId}>{index > 0 && ", "}<Link className="va-link" href={taskPage(next.taskId)}>{next.title}</Link></React.Fragment>)}</div>}
            </article>
          ))}
        </section>
      ))}
      {value.incomplete && <p className="va-hint">This list ends here. Older work is in your tasks, under Completed.</p>}
    </div>
  );
}
