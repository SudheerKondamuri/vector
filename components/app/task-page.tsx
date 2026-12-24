"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatChainLabel, isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import { workCommands } from "@/lib/app-data/cli-commands";
import { formatRelativeTime, formatShortTimestamp } from "@/lib/app-data/selectors";
import { formatDuration } from "@/lib/competitive/lifecycle";
import type { AdapterId, DiscoveryTask, TaskDetail } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { CheckTerms } from "./check-terms";
import { DeliverForm, formatName } from "./deliver-form";
import { ProposalForm } from "./proposals";
import { Commands, CopyTextButton, HashDigest, ServiceConnectionNotice, StatusIndicator } from "./status-primitives";
import { Feasibility, MaterialList, MaterialNames } from "./task-materials";

const METHOD_NAMES: Record<AdapterId, string> = {
  "sponsor-review@1": "Judged by the sponsor", "artifact-format@1": "Format checked automatically", "json-array-length@1": "Number of entries checked automatically",
  "json-schema@1": "Structure checked automatically (JSON Schema)", "csv-schema@1": "Structure checked automatically (CSV columns and types)", "numeric-metric@1": "Measured automatically",
  "document-structure@1": "Document sections checked automatically", "patch-applies@1": "Checked automatically that the patch applies", "node-test@1": "Tests run automatically in a sandbox",
  "repository-tests@1": "Commands run automatically on the repository", "program-output@1": "The program's output is compared automatically", "score@1": "Scored automatically",
  "output-match@1": "Compared automatically with the expected output",
};
const methodName = (method: AdapterId) => METHOD_NAMES[method] ?? method;

const STAGES: Record<string, string> = {
  submission: "Submissions close", "sponsor-review": "Sponsor's review ends", challenge: "Challenges close", primary: "Primary reviewer's time ends", backup: "Backup reviewer's time ends",
  "recovery-primary": "Extra time for the primary reviewer ends", "recovery-backup": "Extra time for the backup reviewer ends", unresolved: "Reviewer time ends",
};

const oneAtATime = (policies: DiscoveryTask["policies"]) => (policies?.participation.mode ?? "open") !== "open";

function winnerRule({ selection, policies }: DiscoveryTask) {
  if (oneAtATime(policies)) return "One participant works on this task at a time. The first submission that meets every requirement receives the whole reward.";
  if (selection.method === "first-valid") return "The first submission that meets every requirement wins the whole reward.";
  if (selection.method === "best-measured") return `Among submissions that meet every requirement, the one with the ${selection.direction === "max" ? "highest" : "lowest"} ${selection.metric ?? "measurement"} wins the whole reward.`;
  return "The sponsor chooses one winner among the submissions that meet every requirement. The winner receives the whole reward.";
}

function Terms({ task }: { task: DiscoveryTask }) {
  const { policies } = task;
  return (
    <div className="va-stack">
      <p className="va-prose">
        <strong>{task.reward.display}</strong> is held in an escrow contract on {formatChainLabel(task.chainId)}. {winnerRule(task)}
        {task.selection.rules ? ` ${task.selection.rules}` : ""}
      </p>
      {policies && (
        <>
          <p className="va-prose">{policies.settlement.summary}{policies.selection ? ` ${policies.selection.summary}` : ""}</p>
          <div className="va-callout" data-tone="warn">
            <div>
              <div className="va-callout-title">What can go wrong</div>
              <div>{policies.fallback.summary}</div>
              {policies.fallback.limitations.length > 0 && <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{policies.fallback.limitations.map(item => <li key={item}>{item}</li>)}</ul>}
            </div>
          </div>
        </>
      )}
      <dl className="va-facts">
        {task.schedule.map(step => <React.Fragment key={step.stage}><dt>{STAGES[step.stage] ?? step.stage}</dt><dd className="va-num">{formatShortTimestamp(step.endsAt)}</dd></React.Fragment>)}
      </dl>
      {policies && <p className="va-hint" style={{ margin: 0 }}>{policies.participation.summary} {policies.correction.summary}</p>}
    </div>
  );
}

function Participation({ detail, busy, delivering, onReserve, onExtend, onRelease, onDeliver, onProposal }: {
  detail: TaskDetail; busy: boolean; delivering: boolean; onReserve: () => void; onExtend: () => void; onRelease: () => void; onDeliver: () => void; onProposal: (message: string) => Promise<void>;
}) {
  const { enter, access } = useVectorApp();
  const { task, reservation, eligibility, entry, proposal, actions } = detail;
  const terms = task.policies?.participation;
  const exclusive = oneAtATime(task.policies);
  // Extending counts from now, so it adds nothing right after the last time.
  const moreTime = actions.extend?.allowed && reservation && Date.parse(actions.extend.until!) - Date.parse(reservation.expiresAt) >= 60_000;
  const workspace = `/workspace?view=task&task=${encodeURIComponent(task.id)}`;
  if (reservation?.state === "active") {
    return (
      <div className="va-stack-sm">
        <StatusIndicator label={exclusive ? "You have this task" : "Slot reserved"} tone="pass" />
        {proposal?.state === "accepted" && proposal.reply && <div className="va-hint" style={{ whiteSpace: "pre-line" }}>The sponsor wrote: {proposal.reply}</div>}
        <div>Submit by <strong className="va-num">{formatShortTimestamp(reservation.expiresAt)}</strong> ({formatRelativeTime(reservation.expiresAt)}).</div>
        {!delivering && <button type="button" className="va-btn va-btn-primary" onClick={onDeliver}>Submit your work</button>}
        {moreTime && <button type="button" className="va-btn" disabled={busy} onClick={onExtend}>Take more time (until {formatShortTimestamp(actions.extend!.until)})</button>}
        {actions.extend && !moreTime && <div className="va-hint">{actions.extend.allowed ? `If you need longer, you can take more time here later, up to ${formatDuration(terms!.maxHoldSeconds!)} in total.` : "You cannot take more time: this is the longest that the task allows."}</div>}
        <button type="button" className="va-btn" disabled={busy} onClick={onRelease}>{exclusive ? "Give the task back" : "Release slot"}</button>
        <div className="va-hint">If you win, the reward goes to <span className="va-mono" style={{ overflowWrap: "anywhere" }}>{reservation.payoutAddress}</span></div>
      </div>
    );
  }
  if (reservation?.state === "consumed") {
    return (
      <div className="va-stack-sm">
        <StatusIndicator label={entry && entry.maxRevisions > 1 ? `Submission ${entry.revision} of up to ${entry.maxRevisions} sent` : "Submitted"} tone="pass" />
        <Link href={workspace} className={entry?.canRevise ? "va-btn" : "va-btn va-btn-primary"}>See results</Link>
        {entry && entry.maxRevisions > 1 && new Date(task.submissionDeadline) > new Date() && (
          <>
            {entry.canRevise && !delivering && <button type="button" className="va-btn va-btn-primary" onClick={onDeliver}>Submit again</button>}
            <div className="va-hint">{entry.message}</div>
          </>
        )}
      </div>
    );
  }
  if (eligibility.role !== "participant") {
    return (
      <div className="va-stack-sm">
        <div style={{ fontWeight: 600 }}>{eligibility.role === "sponsor" ? "You sponsor this task" : "You are a reviewer on this task"}</div>
        <div className="va-hint">{eligibility.message}</div>
        <Link href={workspace} className="va-btn">Open task</Link>
      </div>
    );
  }
  if (eligibility.reason === "sign-in") {
    return (
      <div className="va-stack-sm">
        <button type="button" className="va-btn va-btn-primary" onClick={() => enter("login")}>{eligibility.message?.replace(/\.$/, "")}</button>
        <button type="button" className="va-btn" onClick={() => enter("register")}>Create account</button>
        <div className="va-hint">Taking part is free. You need an account and a wallet that can receive the reward.{access?.signUp === "invitation" ? " New accounts need an invitation." : ""}</div>
      </div>
    );
  }
  if (eligibility.reason === "wallet-required") {
    return (
      <div className="va-stack-sm">
        <div>Link the wallet that should receive the reward before you start.</div>
        <Link href="/workspace?view=profile" className="va-btn va-btn-primary">Link wallet</Link>
      </div>
    );
  }
  if (eligibility.reason === "wallet-changing") {
    return (
      <div className="va-stack-sm">
        <div>{eligibility.message}</div>
        <Link href="/workspace?view=profile" className="va-btn">See the change</Link>
      </div>
    );
  }
  if (eligibility.reason === "assigned-by-sponsor") {
    return <ProposalForm taskId={task.id} manifestHash={task.manifestHash} proposal={proposal} allowed={actions.propose?.allowed ?? false} onChanged={onProposal} />;
  }
  return eligibility.canReserve ? (
    <div className="va-stack-sm">
      <button type="button" className="va-btn va-btn-primary" disabled={busy} onClick={onReserve}>{busy ? "One moment…" : exclusive ? "Claim this task" : "Reserve slot"}</button>
      <div className="va-hint">{exclusive ? "Claiming" : "Reserving"} accepts the terms on this page. You then have {formatDuration(terms?.reservationSeconds ?? 1800)} to submit{terms?.maxHoldSeconds ? `, and can take up to ${formatDuration(terms.maxHoldSeconds)} in total` : ""}.</div>
    </div>
  ) : (
    <div className="va-stack-sm">
      <div style={{ fontWeight: 600 }}>{exclusive ? "This task is not free now" : "You cannot reserve a slot now"}</div>
      <div className="va-hint">{eligibility.message}</div>
    </div>
  );
}

export function TaskPage({ taskId }: { taskId: string }) {
  const router = useRouter();
  const { notify, reportChainId } = useVectorApp();
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [loadError, setLoadError] = useState<{ message: string; unavailable: boolean } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [delivering, setDelivering] = useState(false);
  const [manifest, setManifest] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await vectorApi.getDiscoveryTask(taskId);
      setDetail(result);
      setLoadError(null);
      reportChainId(result.task.chainId);
    } catch (error) {
      setLoadError({ message: error instanceof Error ? error.message : "This task could not be loaded.", unavailable: isServiceUnavailableError(error) });
    }
  }, [taskId, reportChainId]);
  useEffect(() => { void load(); }, [load]);

  const act = async (operation: () => Promise<unknown>, done: string, failed: string) => {
    setBusy(true);
    setActionError(null);
    try { await operation(); notify(done); await load(); } catch (error) { setActionError(error instanceof Error ? error.message : failed); } finally { setBusy(false); }
  };

  const back = <Link href="/explore" className="va-btn va-btn-ghost va-btn-sm" style={{ paddingLeft: 0 }}>← All tasks</Link>;
  if (loadError) return <div className="va-stack"><div>{back}</div><ServiceConnectionNotice title={loadError.unavailable ? "Tasks are unavailable right now" : "This task cannot be shown"} message={loadError.message} onRetry={() => void load()} busy={false} /></div>;
  if (!detail) return <div className="va-stack"><div>{back}</div><div className="va-hint">Loading task…</div></div>;

  const { task, reservation, entry, eligibility } = detail;
  const visitor = eligibility.reason === "sign-in";
  const { work } = task;
  const commands = workCommands(task.id, task.manifestHash, task.policies?.participation.mode === "assigned" && !reservation);
  const hidden = task.feasibility?.hiddenChecks ?? 0;
  const active = reservation?.state === "active" || Boolean(entry?.canRevise);
  return (
    <div>
      <div style={{ marginBottom: 8 }}>{back}</div>
      <h1 className="va-page-title" style={{ marginBottom: 24, maxWidth: "30ch", fontSize: 26 }}>{task.title}</h1>
      <div className="va-task">
        <div className="va-task-body">
          {active && delivering && (
            <section id="deliver">
              <h2>{entry ? "Submit again" : "Submit your work"}</h2>
              <DeliverForm task={task} entry={entry} onSubmitted={created => {
                notify(created ? "Work submitted. Checks start now." : "This work was already submitted.");
                router.push(`/workspace?view=task&task=${encodeURIComponent(task.id)}`);
              }} />
            </section>
          )}
          <section>
            <h2>What to do</h2>
            <p className="va-prose">{task.objective}</p>
            <p className="va-prose">{task.scope}</p>
          </section>
          <section>
            <h2>What you start from</h2>
            {visitor && task.materials?.length ? <MaterialNames materials={task.materials} summary={work?.summary} /> : task.materials ? (task.materials.length ? <MaterialList taskId={task.id} materials={task.materials} continues={task.continues} /> : <p className="va-prose">This task has no files. Everything you need is in the description.</p>)
              : task.feasibility?.count ? <Feasibility facts={task.feasibility} summary={work?.summary} /> : <p className="va-prose">This task has no files. Everything you need is in the description.</p>}
          </section>
          {(work?.runtime || work?.setup || work?.test) && (
            <section>
              <h2>Setup and testing</h2>
              <dl className="va-facts">
                {work.runtime && <><dt>Environment</dt><dd style={{ whiteSpace: "pre-line" }}>{work.runtime}</dd></>}
                {work.setup && <><dt>Set up</dt><dd><pre className="va-code-block">{work.setup}</pre></dd></>}
                {work.test && <><dt>Test</dt><dd><pre className="va-code-block">{work.test}</pre></dd></>}
              </dl>
              {(work.setup || work.test) && <p className="va-hint" style={{ margin: "10px 0 0" }}>The sponsor wrote these commands. Read them first, and run them where unfamiliar code can do no harm.</p>}
            </section>
          )}
          <section>
            <h2>What to deliver</h2>
            <ul className="va-item-list">
              {task.deliverables.map(item => <li key={item.name}><span className="va-mono">{item.name}</span><span className="va-hint">{formatName(item.format)}</span></li>)}
            </ul>
          </section>
          <section>
            <h2>How it is checked</h2>
            <ul className="va-item-list">
              {task.criteria.map(item => (
                <li key={item.id} style={{ display: "block" }}>
                  <div>{item.description}</div>
                  <div className="va-hint">{methodName(item.method)} · <span className="va-mono">{item.deliverable}</span></div>
                  <CheckTerms criterion={item} original={task.setupCheck?.results.find(result => result.criterion === item.id)} />
                </li>
              ))}
            </ul>
            {hidden > 0 && <p className="va-hint" style={{ margin: "8px 0 0" }}>Some checks use {hidden} hidden file{hidden === 1 ? "" : "s"} that participants cannot read. {hidden === 1 ? "It was" : "They were"} fixed with the agreement and cannot be changed.</p>}
          </section>
          <section>
            <h2>How payment works</h2>
            <Terms task={task} />
          </section>
          <section>
            <h2>Work with your own agent or tools</h2>
            <p className="va-prose" style={{ marginBottom: 10 }}>
              The Vector CLI prepares a folder with everything above, checks your work offline and submits it. Install it and create a credential under <Link href="/developers" className="va-link">Developers</Link>.
            </p>
            <Commands title="In your terminal" value={commands} />
          </section>
          <section>
            <details className="va-details" onToggle={event => {
              if (event.currentTarget.open && !manifest && !visitor) void vectorApi.getDiscoveryManifest(task.id).then(result => setManifest(JSON.stringify(result.manifest, null, 2)), () => undefined);
            }}>
              <summary>Agreement record</summary>
              <div className="va-stack-sm">
                <div className="va-hint">Everything on this page is fixed by one document. Its fingerprint is what you accept, and the escrow contract holds the same one.</div>
                <dl className="va-facts">
                  <dt>Fingerprint</dt><dd><HashDigest hash={task.manifestHash} leading={16} trailing={8} /></dd>
                  <dt>Task ID</dt><dd><CopyTextButton value={task.id} displayValue={task.id} /></dd>
                  <dt>Token contract</dt><dd className="va-mono">{task.tokenAddress}</dd>
                  {task.policies && <><dt>Policy set</dt><dd className="va-mono">{task.policies.set}</dd></>}
                </dl>
                {manifest && <pre className="va-code-block" style={{ maxHeight: 320 }}>{manifest}</pre>}
              </div>
            </details>
          </section>
        </div>
        <aside className="va-task-side va-sticky" aria-label="Take part">
          <div className="va-pane va-pane-pad va-stack">
            <div>
              <div className="va-reward">{task.reward.display}</div>
              <div className="va-hint">{oneAtATime(task.policies) ? "for accepted work" : "to one winner"}</div>
            </div>
            <dl className="va-facts" style={{ gridTemplateColumns: "auto 1fr", columnGap: 16 }}>
              <dt>Closes</dt><dd className="va-num">{formatShortTimestamp(task.submissionDeadline)} <span className="va-hint">({formatRelativeTime(task.submissionDeadline)})</span></dd>
              {oneAtATime(task.policies) ? <><dt>Who</dt><dd>{task.policies!.participation.mode === "assigned" ? "One person, chosen by the sponsor" : "One person at a time"}</dd></>
                : <><dt>Slots</dt><dd className="va-num">{task.availableSlots} of {task.capacity} free</dd></>}
            </dl>
            {actionError && <div className="va-callout" data-tone="fail" role="alert"><div>{actionError}</div></div>}
            <Participation detail={detail} busy={busy} delivering={delivering}
              onReserve={() => void act(() => vectorApi.reserveSlot(task.id, task.manifestHash), oneAtATime(task.policies) ? "The task is yours." : "Slot reserved.", "The task could not be reserved.")}
              onExtend={() => void act(() => vectorApi.extendSlot(task.id), "You have more time now.", "Your time could not be extended.")}
              onProposal={async message => { notify(message); await load(); }}
              onRelease={() => { setDelivering(false); void act(() => vectorApi.releaseSlot(task.id), oneAtATime(task.policies) ? "The task is free for somebody else." : "Slot released.", "The slot could not be released."); }}
              onDeliver={() => { setDelivering(true); requestAnimationFrame(() => document.getElementById("deliver")?.scrollIntoView({ block: "start" })); }} />
          </div>
        </aside>
      </div>
    </div>
  );
}
