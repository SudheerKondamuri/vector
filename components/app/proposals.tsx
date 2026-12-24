"use client";

import React, { useCallback, useEffect, useState } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { formatRelativeTime, formatShortTimestamp } from "@/lib/app-data/selectors";
import type { Proposal, ReceivedProposal, WorkRecord } from "@/lib/app-data/types";
import { StatusIndicator } from "./status-primitives";

const text = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;

/** The participant's side: write a proposal, or see what became of it. */
export function ProposalForm({ taskId, manifestHash, proposal, allowed, onChanged }: { taskId: string; manifestHash: string; proposal: Proposal | undefined; allowed: boolean; onChanged: (message: string) => Promise<void> }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (operation: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try { await operation(); setMessage(""); await onChanged(done); } catch (failure) { setError(text(failure, "This did not work. Try again.")); } finally { setBusy(false); }
  };
  const problem = error && <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>;
  if (proposal?.state === "open") {
    return (
      <div className="va-stack-sm">
        <StatusIndicator label="Proposal sent" tone="accent" />
        <div style={{ whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{proposal.message}</div>
        <div className="va-hint">Sent {formatRelativeTime(proposal.createdAt)}. If the sponsor chooses you, your time starts then.</div>
        {problem}
        <button type="button" className="va-btn" disabled={busy} onClick={() => void run(() => vectorApi.withdrawProposal(taskId), "Proposal withdrawn.")}>Withdraw proposal</button>
      </div>
    );
  }
  return (
    <form className="va-stack-sm" onSubmit={event => { event.preventDefault(); void run(() => vectorApi.sendProposal(taskId, manifestHash, message), "Proposal sent."); }}>
      {proposal?.state === "declined" && <div className="va-callout" data-tone="neutral"><div><div className="va-callout-title">The sponsor declined your proposal</div>{proposal.reply && <div style={{ whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{proposal.reply}</div>}</div></div>}
      {proposal?.state === "accepted" && <div className="va-hint">The sponsor had chosen you, but your time ended.</div>}
      {allowed && (
        <>
          <div className="va-field">
            <label className="va-label" htmlFor="proposal-message">How would you do this work?</label>
            <textarea id="proposal-message" className="va-textarea" rows={5} required minLength={20} maxLength={4000} value={message} onChange={event => setMessage(event.target.value)} />
            <span className="va-hint">The sponsor chooses who does this task. They see this text, your name and your record on Vector.</span>
          </div>
          {problem}
          <button type="submit" className="va-btn va-btn-primary" disabled={busy}>{busy ? "Sending…" : "Send proposal"}</button>
          <span className="va-hint">Sending it accepts the terms on this page.</span>
        </>
      )}
    </form>
  );
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
/** What this platform has recorded about the work of an account. */
export function recordText({ submitted, won, lapsed }: WorkRecord) {
  if (!submitted && !lapsed) return "No earlier work on Vector";
  return [`Submitted to ${plural(submitted, "task", "tasks")}`, `won ${won}`, ...(lapsed ? [`let ${plural(lapsed, "reservation", "reservations")} lapse`] : [])].join(", ");
}

/** The sponsor's side: read the proposals and choose one. */
export function ProposalList({ taskId, open, onChanged }: { taskId: string; open: boolean; onChanged: (message: string) => void }) {
  const [list, setList] = useState<{ proposals: ReceivedProposal[]; taken: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [declining, setDeclining] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const load = useCallback(async () => {
    try { setList(await vectorApi.listProposals(taskId)); } catch (failure) { setError(text(failure, "The proposals could not be loaded.")); }
  }, [taskId]);
  useEffect(() => { void load(); }, [load]);

  const decide = async (item: ReceivedProposal, decision: "accept" | "decline") => {
    setBusy(true);
    setError(null);
    try {
      await vectorApi.decideProposal(taskId, { proposalId: item.id, decision, ...(decision === "decline" && reply.trim() ? { reply } : {}) });
      setDeclining(null); setReply("");
      onChanged(decision === "accept" ? `${item.participant} has the task now.` : "Proposal declined.");
    } catch (failure) { setError(text(failure, "Your decision could not be recorded.")); } finally { await load(); setBusy(false); }
  };

  const status = (item: ReceivedProposal): [string, "pass" | "neutral" | "warn"] => item.state === "declined" ? ["Declined", "neutral"]
    : item.reservation === "active" ? [`Working until ${formatShortTimestamp(item.holdsUntil)}`, "pass"] : item.reservation === "consumed" ? ["Submitted", "pass"] : item.reservation === "released" ? ["Gave the task back", "warn"] : ["Did not finish in time", "warn"];
  return (
    <div className="va-stack">
      {error && <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>}
      {!list ? !error && <div className="va-hint">Loading proposals…</div> : list.proposals.length === 0 ? (
        <div className="va-empty-state">
          <h2 className="va-empty-title">No proposals yet</h2>
          <p className="va-empty-body">The task is listed under Explore. You are notified when somebody proposes to do it.</p>
        </div>
      ) : (
        <>
          {open && list.taken && list.proposals.some(item => item.state === "open") && <p className="va-hint" style={{ margin: 0 }}>Somebody is working on this task. You can choose again if they do not finish.</p>}
          <ul className="va-item-list" style={{ margin: 0 }}>
            {list.proposals.map(item => (
              <li key={item.id} style={{ display: "block" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "baseline" }}>
                  <div><strong>{item.participant}</strong> <span className="va-hint">{recordText(item.record)}</span></div>
                  {item.state === "open" ? <span className="va-hint">{formatRelativeTime(item.createdAt)}</span> : <StatusIndicator label={status(item)[0]} tone={status(item)[1]} />}
                </div>
                <p className="va-prose" style={{ margin: "6px 0 0", whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{item.message}</p>
                {item.reply && <p className="va-hint" style={{ margin: "6px 0 0", whiteSpace: "pre-line", overflowWrap: "anywhere" }}>Your reply: {item.reply}</p>}
                {open && item.state === "open" && (declining === item.id ? (
                  <form className="va-stack-sm" style={{ marginTop: 10 }} onSubmit={event => { event.preventDefault(); void decide(item, "decline"); }}>
                    <div className="va-field">
                      <label className="va-label" htmlFor={`reply-${item.id}`}>Reason (optional)</label>
                      <textarea id={`reply-${item.id}`} className="va-textarea" rows={2} maxLength={2000} value={reply} onChange={event => setReply(event.target.value)} />
                      <span className="va-hint">Only {item.participant} reads it.</span>
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button type="submit" className="va-btn" disabled={busy}>Decline proposal</button>
                      <button type="button" className="va-btn va-btn-ghost" disabled={busy} onClick={() => setDeclining(null)}>Cancel</button>
                    </div>
                  </form>
                ) : (
                  <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                    {!list.taken && <button type="button" className="va-btn va-btn-primary" disabled={busy} onClick={() => void decide(item, "accept")}>Choose {item.participant}</button>}
                    <button type="button" className="va-btn" disabled={busy} onClick={() => { setDeclining(item.id); setReply(""); }}>Decline</button>
                  </div>
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
