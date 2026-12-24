"use client";

import Link from "next/link";
import React, { useCallback, useEffect, useState } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { formatShortTimestamp } from "@/lib/app-data/selectors";
import type { Appointment, DiscoveryTask, TaskDetail } from "@/lib/app-data/types";
import type { ReviewStage } from "@/lib/competitive/lifecycle";
import { useVectorApp } from "./app-provider";
import { ServiceConnectionNotice, StatusIndicator } from "./status-primitives";
import { AgreementRecord, TaskBody } from "./task-body";

const text = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;

/** The periods in which a reviewer decides alone. */
function turns({ schedule }: DiscoveryTask, role: Appointment["role"]) {
  const end = (stage: ReviewStage) => schedule.find(item => item.stage === stage)?.endsAt;
  const own: [ReviewStage, ReviewStage][] = role === "primary" ? [["challenge", "primary"], ["backup", "recovery-primary"]] : [["primary", "backup"], ["recovery-primary", "recovery-backup"]];
  return own.flatMap(([from, to]) => end(from) && end(to) ? [{ from: end(from)!, to: end(to)! }] : []);
}

/** What a reviewer of this agreement may have to do, by its terms. */
function duties({ criteria, selection, policies }: DiscoveryTask) {
  const settlement = policies?.settlement;
  const automatic = criteria.some(item => item.method !== "sponsor-review@1");
  const judged = criteria.some(item => item.method === "sponsor-review@1");
  return [
    "When a participant contests a result, you decide who is right.",
    ...(automatic ? ["When an automatic check is demonstrably wrong, you have it run again. You cannot set its result yourself."] : []),
    ...(selection.method === "sponsor-choice" ? ["If the sponsor does not choose a winner, you choose."] : judged && !settlement?.silenceAccepts ? ["What the sponsor does not judge in time, you judge."] : []),
    `When the outcome is final, you can sign it, and the reward moves at once. ${settlement?.attestor ? `If no reviewer signs, it is paid ${settlement.proposalHours ?? 48} hours later without you.` : "If no reviewer signs, a valid winner can go unpaid."}`,
  ];
}

/** The question a named reviewer answers before the task can open: the whole agreement, what is asked of them and when. */
export function AppointmentPage({ detail: { task }, onBack }: { detail: TaskDetail; onBack: () => void }) {
  const { notify } = useVectorApp();
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const load = useCallback(async () => {
    try { setAppointment(await vectorApi.getAppointment(task.id)); setLoadError(null); } catch (failure) { setLoadError(text(failure, "The request could not be loaded.")); }
  }, [task.id]);
  useEffect(() => { void load(); }, [load]);

  const answer = async (send: () => Promise<Appointment>, done: string) => {
    setBusy(true);
    setError(null);
    try { setAppointment(await send()); setDeclining(false); notify(done); } catch (failure) { setError(text(failure, "Your answer could not be recorded.")); } finally { setBusy(false); }
  };

  const back = <div><button type="button" className="va-btn va-btn-ghost va-btn-sm" style={{ paddingLeft: 0 }} onClick={onBack}>← Workspace</button></div>;
  if (loadError) return <div className="va-stack">{back}<ServiceConnectionNotice title="This request cannot be shown" message={loadError} onRetry={() => void load()} busy={false} /></div>;
  if (!appointment) return <div className="va-stack">{back}<div className="va-hint">Loading…</div></div>;

  const { role, answer: given, sponsorName, wallet, accept } = appointment;
  const first = role === "primary";
  const { state } = given;
  const early = task.policies?.settlement.id === "standing-outcome@1" ? task.schedule.find(item => item.stage === "sponsor-review")?.endsAt : undefined;
  const last = task.schedule.at(-1)!.endsAt;
  return (
    <div>
      <div style={{ marginBottom: 8 }}>{back}</div>
      <h1 className="va-page-title" style={{ marginBottom: 6, maxWidth: "30ch", fontSize: 26 }}>{task.title}</h1>
      <p className="va-hint" style={{ margin: "0 0 24px", fontSize: 14 }}>{state === "accepted" ? `You are the ${first ? "first" : "second"} independent reviewer of this task. Its sponsor is ${sponsorName}.` : `${sponsorName} asks you to be the ${first ? "first" : "second"} independent reviewer of this task.`}</p>
      <div className="va-task">
        <div className="va-task-body">
          <section>
            <h2>{state === "accepted" ? "What you do" : "What you would do"}</h2>
            <ul className="va-bullets">{duties(task).map(item => <li key={item}>{item}</li>)}</ul>
            <dl className="va-facts" style={{ marginTop: 14 }}>
              <dt>Your turn</dt>
              <dd className="va-num">{turns(task, role).map(item => <div key={item.from}>{formatShortTimestamp(item.from)} to {formatShortTimestamp(item.to)}</div>)}</dd>
              {first && early && <><dt>Before that</dt><dd>You can already correct checks{task.mode === "automatic" ? "" : " and judge what is open"} from <span className="va-num">{formatShortTimestamp(early)}</span>.</dd></>}
              {task.policies?.settlement.lane === "objective" && <><dt>Signing</dt><dd>Either reviewer can sign the outcome at any time until <span className="va-num">{formatShortTimestamp(last)}</span>.</dd></>}
            </dl>
          </section>
          <TaskBody task={task} participant={false} />
          <AgreementRecord task={task} load={async () => (await vectorApi.getDiscoveryManifest(task.id)).manifest} />
        </div>
        <aside className="va-task-side va-sticky" aria-label="Your answer">
          <div className="va-pane va-pane-pad va-stack">
            {state === "accepted" ? (
              <>
                <StatusIndicator label={`You accepted on ${formatShortTimestamp(given.at)}`} tone="pass" />
                <div className="va-hint">The task opens when every reviewer has accepted and the sponsor has deposited the reward. Your workspace shows when something waits for you.</div>
              </>
            ) : (
              <>
                {state === "declined" && (
                  <div>
                    <StatusIndicator label={`You declined on ${formatShortTimestamp(given.at)}`} tone="neutral" />
                    {given.reason && <div className="va-hint" style={{ marginTop: 6, overflowWrap: "anywhere" }}>You wrote: {given.reason}</div>}
                  </div>
                )}
                <div>Accept only if the result makes no difference to you. {state === "declined" ? "If you changed your mind, you still can." : "You cannot withdraw afterwards."}</div>
                <div className="va-hint">Vector does not pay reviewers, and you cannot take part in a task that you review.{wallet && <> You would sign with <span className="va-mono" style={{ overflowWrap: "anywhere" }}>{wallet}</span>.</>}</div>
                {!accept.allowed && <div className="va-callout" data-tone="warn"><div>{accept.message}{!wallet && Date.parse(task.submissionDeadline) > Date.now() && <> <Link href="/workspace?view=profile" className="va-link">Go to your wallet</Link></>}</div></div>}
                {error && <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>}
                {declining ? (
                  <form className="va-stack-sm" onSubmit={event => { event.preventDefault(); void answer(() => vectorApi.declineAppointment(task.id, reason), "You declined. The sponsor has been told."); }}>
                    <div className="va-field">
                      <label className="va-label" htmlFor="decline-reason">Reason (optional)</label>
                      <textarea id="decline-reason" className="va-textarea" rows={3} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} />
                      <span className="va-hint">The sponsor reads it, and asks somebody else.</span>
                    </div>
                    <div className="va-actions-row">
                      <button type="submit" className="va-btn va-btn-primary" disabled={busy}>Decline</button>
                      <button type="button" className="va-btn" disabled={busy} onClick={() => setDeclining(false)}>Cancel</button>
                    </div>
                  </form>
                ) : (
                  <div className="va-actions-row">
                    <button type="button" className="va-btn va-btn-primary" disabled={busy || !accept.allowed} onClick={() => void answer(() => vectorApi.acceptAppointment(task.id, task.manifestHash), "You are a reviewer of this task.")}>Accept</button>
                    {state === "pending" && <button type="button" className="va-btn" disabled={busy} onClick={() => setDeclining(true)}>Decline…</button>}
                  </div>
                )}
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
