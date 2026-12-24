"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { vectorApi } from "@/lib/app-data/client";
import { formatShortTimestamp } from "@/lib/app-data/selectors";
import type { FundingStatusView, ReviewerOption, SponsoredTaskDetail } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { CodeBlock, CopyTextButton, HashDigest } from "./status-primitives";

type WalletStep = Parameters<NonNullable<Parameters<typeof vectorApi.fundTask>[1]>>[0];
const ENDED: Partial<Record<FundingStatusView["status"], string>> = {
  paid: "The reward was paid to the winner.",
  refunded: "The reward came back to you: nothing met every requirement.",
  "unresolved-refunded": "The reward came back to you: a check could not be completed.",
  "timeout-refunded": "The reward came back to you: the outcome was not settled in time.",
};

/** Fixed terms cannot change. This makes a new draft with the same terms and files, and opens it. */
export function CopyTerms({ task, replaces = false, primary = false, label, onError }: {
  task: Pick<SponsoredTaskDetail, "id">; /** The new draft takes the place of this task, which is cancelled. */ replaces?: boolean; primary?: boolean; label: string; onError: (message: string) => void;
}) {
  const router = useRouter();
  const { notify } = useVectorApp();
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    setBusy(true);
    try {
      const { task: draft } = await vectorApi.copyTask(task.id);
      if (replaces) await vectorApi.abandonTask(task.id);
      notify(replaces ? "New draft made. The old task was cancelled." : "New draft made.");
      router.push(`/workspace?view=compose&task=${encodeURIComponent(draft.id)}${replaces ? "&step=reviewers" : ""}`);
    } catch (failure) {
      onError(failure instanceof Error ? failure.message : "The terms could not be copied.");
      setBusy(false);
    }
  };
  return <button type="button" className={primary ? "va-btn va-btn-primary" : "va-btn"} disabled={busy} onClick={() => void copy()}>{busy ? "One moment…" : label}</button>;
}

/** What is left between a committed agreement and an open task: the reviewers accept it, and the sponsor deposits the reward. */
export function FundingStep({ task, reviewers, settlementReady, onTask }: {
  task: SponsoredTaskDetail; reviewers: ReviewerOption[]; settlementReady: boolean; onTask: (task: SponsoredTaskDetail) => void;
}) {
  const { notify, reportChainId, walletAddress } = useVectorApp();
  const [funding, setFunding] = useState<FundingStatusView | null>(null);
  const [step, setStep] = useState<WalletStep | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [terms, setTerms] = useState<string | null>(null);
  const { id, reviewerAcceptance: accepted } = task;

  const refresh = useCallback(async () => {
    const [detail, status] = await Promise.all([vectorApi.getSponsoredTask(id), vectorApi.getFundingStatus(id)]);
    setFunding(status);
    reportChainId(status.chainId);
    onTask(detail.task);
  }, [id, onTask, reportChainId]);

  // The chain may be out of reach; the page then goes by what Vector recorded last.
  useEffect(() => { refresh().catch(() => undefined); }, [refresh]);
  const confirming = funding?.status === "awaiting-confirmation";
  const ended = funding && ENDED[funding.status];
  // The chain shows the deposit first. The task opens when Vector has recorded it, a few seconds later.
  const open = task.actions.submissions || Boolean(ended);
  const arrived = !open && funding?.status === "confirmed";
  const catchingUp = confirming || arrived;
  useEffect(() => {
    if (!catchingUp) return;
    const timer = setInterval(() => void refresh().catch(() => undefined), 5_000);
    return () => clearInterval(timer);
  }, [catchingUp, refresh]);

  const run = async (work: () => Promise<string>, failed: string) => {
    setBusy(true);
    setError(null);
    try {
      notify(await work());
      await refresh().catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : failed);
    } finally {
      setStep(null);
      setBusy(false);
    }
  };
  const deposit = () => run(async () => {
    await vectorApi.fundTask(id, setStep);
    setSent(true);
    return "The deposit was sent.";
  }, "The deposit could not be sent.");
  const cancel = () => {
    if (!lapsed && !window.confirm("Cancel this task? Nobody can take part in it, and it can never be funded. The terms stay on record.")) return;
    void run(async () => {
      onTask((await vectorApi.abandonTask(id)).task);
      return "The task was cancelled.";
    }, "The task could not be cancelled.");
  };

  const reward = task.lifecycle.reward?.display ?? "the reward";
  const lapsed = task.lifecycle.phase === "funding-lapsed";
  const waitingFor = accepted ? (["primary", "backup"] as const).filter(stage => !accepted[stage]) : [];
  const refused = waitingFor.filter(stage => task.reviewerRefusals?.[stage]);
  const name = (stage: "primary" | "backup") => {
    const reviewer = stage === "primary" ? task.draft.primaryReviewerId : task.draft.backupReviewerId;
    return reviewers.find(item => item.id === reviewer)?.name ?? "A reviewer";
  };
  const wallet: Record<WalletStep, string> = {
    planning: "Checking that everything is ready…",
    "switching-network": "Your wallet asks to switch to the network of this task.",
    approving: `First of two: allow the escrow to take ${reward} from your wallet.`,
    funding: `Now the deposit of ${reward}. Confirm it in your wallet.`,
    confirming: "Sent. Waiting for the network…",
  };
  const state = (done: boolean, next: boolean) => done ? "done" : next ? "current" : "todo";
  const label = (text: string, done: boolean, next: boolean) => <span>{text}<span className="va-sr-only">{done ? " (done)" : next ? " (next)" : ""}</span></span>;

  return (
    <section className="va-pane va-pane-pad va-stack" aria-labelledby="funding-title">
      <div>
        <h2 id="funding-title" className="va-section-title">{ended ? "The task is over" : open ? "The task is open" : lapsed ? "The task never opened" : "Open the task"}</h2>
        <p className="va-hint" style={{ margin: "4px 0 0", maxWidth: "68ch" }}>
          {ended ?? (open ? `The escrow holds ${reward}. The task page shows who takes part, the submissions and the payment.`
            : lapsed ? "The time to submit ended before the reward was deposited. Nothing was paid."
              : "The terms are fixed now. The task opens to participants when the escrow holds the reward.")}
        </p>
      </div>

      {!lapsed && !open && (
        <ol className="va-money-steps" style={{ marginTop: 0 }}>
          {accepted && (
            <li data-state={state(!waitingFor.length, true)}>
              {label("Both reviewers accept", !waitingFor.length, true)}
              {(["primary", "backup"] as const).map(stage => (
                <span key={stage} className="va-hint" style={{ overflowWrap: "anywhere" }}>{name(stage)}: {accepted[stage] ? `accepted ${formatShortTimestamp(accepted[stage])}`
                  : refused.includes(stage) ? `declined ${formatShortTimestamp(task.reviewerRefusals![stage]!.at)}${task.reviewerRefusals![stage]!.reason ? `: “${task.reviewerRefusals![stage]!.reason}”` : ""}` : "has not answered yet"}</span>
              ))}
            </li>
          )}
          <li data-state={state(arrived, !waitingFor.length)}>
            {label(`You deposit ${reward}`, arrived, !waitingFor.length)}
            <span className="va-hint" style={{ maxWidth: "64ch" }}>
              {arrived ? "The escrow holds it."
                : confirming && sent ? "On its way. This page notices when the network has confirmed it, usually within a minute."
                : confirming ? "Vector does not see a confirmed deposit yet. If you sent it, wait here. If not, send it now."
                  : `From your wallet into the escrow contract. From there it can only go to the winner or back to you, by the terms below. Vector cannot move it.`}
            </span>
          </li>
          <li data-state={state(false, arrived)}>
            {label("The task opens", false, arrived)}
            {arrived && <span className="va-hint" role="status">Vector is recording the deposit. This takes a few seconds.</span>}
          </li>
        </ol>
      )}

      {refused.length > 0 && !lapsed && (
        <div className="va-callout" data-tone="warn">
          <div>
            <div className="va-callout-title">{refused.length === 2 ? "Both reviewers declined" : `${name(refused[0])} declined`}</div>
            The fixed terms name them, so this task cannot open. Choose somebody else in a new draft with the same terms and files. This task is then cancelled.
          </div>
        </div>
      )}
      {!settlementReady && !open && !arrived && <div className="va-callout" data-tone="warn"><div>This deployment has no chain to hold rewards on, so nothing can be deposited. Its operator has to set one up.</div></div>}
      {step && <div className="va-callout" data-tone="infra" role="status"><div>{wallet[step]}</div></div>}
      {error && <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>}
      {task.actions.fund && !arrived && !walletAddress && <div className="va-callout" data-tone="warn"><div>You need a wallet for the deposit. <Link href="/workspace?view=profile">Link one on your account page</Link>.</div></div>}

      <div className="va-actions-row">
        {open && <Link href={`/workspace?view=task&task=${id}`} className="va-btn va-btn-primary">Open the task page</Link>}
        {task.actions.fund && !arrived && !waitingFor.length && !(confirming && sent) && walletAddress && (
          <button type="button" className="va-btn va-btn-primary" disabled={busy || !settlementReady} onClick={() => void deposit()}>{busy ? "Waiting for your wallet…" : `Deposit ${reward}`}</button>
        )}
        {refused.length > 0 && !lapsed && task.actions.abandon ? <CopyTerms task={task} replaces primary label="Choose another reviewer" onError={setError} />
          : !arrived && <CopyTerms task={task} label="Copy into a new draft" primary={lapsed} onError={setError} />}
        {task.actions.abandon && !sent && !arrived && <button type="button" className="va-btn" disabled={busy} onClick={cancel}>{lapsed ? "Close the task" : "Cancel the task"}</button>}
      </div>

      <details className="va-details" onToggle={event => {
        if (event.currentTarget.open && !terms) vectorApi.getTaskManifest(id).then(result => setTerms(JSON.stringify(result.manifest, null, 2))).catch(err => setError(err instanceof Error ? err.message : "The terms could not be loaded."));
      }}>
        <summary>The fixed terms as a file, and how to recognize them</summary>
        <div className="va-stack-sm">
          <p className="va-hint" style={{ margin: 0, maxWidth: "68ch" }}>Everybody agrees to exactly this text. Its fingerprint is stored with the deposit, so a change would be noticed.</p>
          <dl className="va-kv-list">
            {task.manifestHash && <div><dt className="va-kv-label">Fingerprint (SHA-256)</dt><dd className="va-kv-val" style={{ margin: 0 }}><HashDigest hash={task.manifestHash} leading={16} trailing={8} /></dd></div>}
            {funding?.escrowKey && <div><dt className="va-kv-label">Number in the escrow contract</dt><dd className="va-kv-val" style={{ margin: 0 }}><HashDigest hash={funding.escrowKey} leading={16} trailing={8} /></dd></div>}
          </dl>
          {terms && <><div><CopyTextButton value={terms} label="Copy the text" /></div><CodeBlock label="The text of the agreement" style={{ maxHeight: 280 }}>{terms}</CodeBlock></>}
        </div>
      </details>
    </section>
  );
}
