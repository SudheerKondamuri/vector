"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import { workCommands } from "@/lib/app-data/cli-commands";
import { formatRelativeTime, formatShortTimestamp } from "@/lib/app-data/selectors";
import { formatDuration } from "@/lib/competitive/lifecycle";
import type { TaskDetail } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { DeliverForm } from "./deliver-form";
import { oneAtATime } from "./payment-terms";
import { ProposalForm } from "./proposals";
import { Commands, phaseTone, ServiceConnectionNotice, StatusIndicator } from "./status-primitives";
import { AgreementRecord, TaskBody } from "./task-body";

function Participation({ detail, busy, delivering, onReserve, onExtend, onRelease, onDeliver, onProposal }: {
  detail: TaskDetail; busy: boolean; delivering: boolean; onReserve: () => void; onExtend: () => void; onRelease: () => void; onDeliver: () => void; onProposal: (message: string) => Promise<void>;
}) {
  const { enter, access } = useVectorApp();
  const { task, lifecycle, reservation, eligibility, entry, proposal, actions } = detail;
  const terms = task.policies?.participation;
  const exclusive = oneAtATime(task.policies);
  // Extending counts from now, so it adds nothing right after the last time.
  const moreTime = actions.extend?.allowed && reservation && Date.parse(actions.extend.until!) - Date.parse(reservation.expiresAt) >= 60_000;
  const workspace = `/workspace?view=task&task=${encodeURIComponent(task.id)}`;
  if (eligibility.reason === "closed") return <div>{eligibility.message} You had {exclusive ? "this task" : "a slot"}, but submitted nothing.</div>;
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
        {entry && entry.maxRevisions > 1 && lifecycle.phase === "open" && (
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
        {lifecycle.phase === "open" && <div className="va-hint">{eligibility.message}</div>}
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

  const { task, lifecycle, reservation, entry, eligibility } = detail;
  const visitor = eligibility.reason === "sign-in";
  const commands = workCommands(task.id, task.manifestHash, task.policies?.participation.mode === "assigned" && !reservation);
  const opened = lifecycle.phase === "open";
  const active = opened && (reservation?.state === "active" || Boolean(entry?.canRevise));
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
          <TaskBody task={task} visitor={visitor} participant={eligibility.role === "participant"} />
          {opened && eligibility.role === "participant" && (
            <section>
              <h2>Work with your own agent or tools</h2>
              <p className="va-prose" style={{ marginBottom: 10 }}>
                The Vector CLI prepares a folder with everything above, checks your work offline and submits it. Install it and create a credential under <Link href="/developers" className="va-link">Developers</Link>.
              </p>
              <Commands title="In your terminal" value={commands} />
            </section>
          )}
          <AgreementRecord task={task} load={visitor ? undefined : async () => (await vectorApi.getDiscoveryManifest(task.id)).manifest} />
        </div>
        <aside className="va-task-side va-sticky" aria-label="Take part">
          <div className="va-pane va-pane-pad va-stack">
            <div>
              <div className="va-reward">{task.reward.display}</div>
              <div className="va-hint">{oneAtATime(task.policies) ? "for accepted work" : "to one winner"}</div>
            </div>
            <dl className="va-facts" style={{ gridTemplateColumns: "auto 1fr", columnGap: 16 }}>
              <dt>{opened ? "Closes" : "Deadline"}</dt><dd className="va-num">{formatShortTimestamp(task.submissionDeadline)} {opened && <span className="va-hint">({formatRelativeTime(task.submissionDeadline)})</span>}</dd>
              {!opened ? <><dt>Now</dt><dd><StatusIndicator label={lifecycle.label} tone={phaseTone(lifecycle.phase)} /></dd></>
                : oneAtATime(task.policies) ? <><dt>Who</dt><dd>{task.policies!.participation.mode === "assigned" ? "One person, chosen by the sponsor" : "One person at a time"}</dd></>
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
