"use client";

import React from "react";
import type { ReviewView, SettlementView } from "@/lib/app-data/types";
import { formatRelativeTime, formatShortTimestamp } from "@/lib/app-data/selectors";
import { formatChainLabel, vectorApi } from "@/lib/app-data/client";
import { CopyTerms } from "./funding-step";
import { HashDigest } from "./status-primitives";

type Run = (action: () => Promise<unknown>, done: string) => void;

const EVENTS: Record<string, string> = {
  funded: "Reward deposited", paid: "Paid", refunded: "Refunded", "unresolved-refunded": "Refunded: check not completed", "timeout-refunded": "Refunded: not settled in time",
  unresolved: "Refunded: not settled in time", proposed: "Outcome announced", "attestor-retired": "Attestor withdrew",
};

/** The way from a final outcome to the money, as far as it applies to this agreement. */
function steps(review: ReviewView, settlement: SettlementView): { label: string; detail: string; done: boolean }[] {
  const { standing, authorization, progress } = settlement;
  const settled = progress.state === "settled" || progress.state === "unread";
  const paying = !review.resolution || Boolean(review.resolution.winner);
  const byReviewer = Boolean(authorization) || (settled && settlement.authorizations.length > 0 && !settlement.history.some(item => item.event === "proposed"));
  const decided = { label: "Outcome final", done: Boolean(review.resolution), detail: review.resolution ? "Recorded. Nothing about it can change any more." : progress.state === "undecided" && !standing ? "A reviewer does this." : "After the challenge window." };
  const sent = { label: paying ? "Reward paid" : "Reward returned", done: settled,
    detail: settled ? "" : !byReviewer && standing?.proposer?.role === "attestor" ? "The attestor sends this transaction. Anyone else involved can, too." : "Anyone involved can send this transaction." };
  if (settlement.status === "timeout-refunded") return [decided, { label: "Reward returned", done: true, detail: "Not settled in time." }];
  if (byReviewer || !standing) return [decided, { label: "Signed by a reviewer", done: byReviewer || settled, detail: authorization ? `Valid until ${formatShortTimestamp(authorization.validUntil)}.` : "" }, sent];
  if (standing.releaseRequested) return [decided, { label: "Signed by the sponsor", done: true, detail: "" }, { label: "Confirmed by the attestor", done: standing.releaseAgreed || settled, detail: "" }, sent];
  return [decided, { label: standing.proposer?.role === "sponsor" ? "Signed by the sponsor or a reviewer" : standing.proposer ? "Signed by the attestor" : "Signed by a reviewer", done: standing.signed || Boolean(standing.announced) || settled, detail: "" },
    ...(standing.proposer ? [{ label: "Announced on chain", done: Boolean(standing.announced) || settled,
      detail: settled ? "" : standing.announced ? `Can be sent from ${formatShortTimestamp(standing.announced.readyAt)}.` : `Then a wait of 48 hours${standing.reviewed ? ". A reviewer's signature skips it" : ""}.` }] : []), sent];
}

export function PaymentPanel({ taskId, review, settlement, busy, run, name, onReview, onError }: {
  taskId: string; review: ReviewView; settlement: SettlementView; busy: boolean; run: Run; name: (id: string) => string; onReview: () => void; onError: (message: string) => void;
}) {
  const { progress, standing } = settlement;
  const paying = Boolean(review.resolution?.winner);
  const list = steps(review, settlement);
  const current = list.findIndex(item => !item.done);
  const tone = progress.state === "contradicted" || progress.state === "unread" ? "warn" : progress.state === "ready" || settlement.status === "paid" ? "pass" : "neutral";
  const transfer = paying ? "Send the payment" : "Send the refund", sent = paying ? "The reward was paid." : "The reward was returned.";
  /** What the button for the next transaction says, and what to say when it is through. */
  const NEXT: Record<NonNullable<SettlementView["next"]>["action"], [string, string]> = {
    settle: [transfer, sent], release: [transfer, sent], execute: [transfer, sent],
    announce: ["Announce on chain", "Announced. It can be sent in 48 hours."],
    "withdraw-attestor": ["Cancel the wrong announcement", "The announcement is cancelled."],
    "timeout-refund": ["Return the reward to the sponsor", "The reward was returned to the sponsor."],
  };
  const next = settlement.next;
  const returned = progress.state === "settled" && settlement.status !== "paid";
  const { rule, assessIndependently, finalize } = review.actions;
  const actions = [
    progress.state === "undecided" && (rule || assessIndependently || finalize) && <button key="review" type="button" className="va-btn va-btn-primary" onClick={onReview}>Go on with the review</button>,
    review.actions.release && !standing?.releaseRequested && (
      <button key="pay" type="button" className="va-btn va-btn-primary" disabled={busy}
        onClick={() => run(() => vectorApi.releasePayment(taskId), "Signed. The attestor checks the records next.")}>Pay {review.current?.winner ? name(review.current.winner) : "now"} without waiting</button>
    ),
    next && (
      <button key="next" type="button" className={`va-btn${next.action === "announce" && review.actions.sign || next.action === "timeout-refund" ? "" : " va-btn-primary"}`} disabled={busy}
        onClick={() => run(() => vectorApi.sendSettlement(taskId, next.action), NEXT[next.action][1])}>{NEXT[next.action][0]}</button>
    ),
    review.actions.sign && !settlement.authorization && (
      <button key="sign" type="button" className="va-btn va-btn-primary" disabled={busy} onClick={() => run(() => vectorApi.signSettlementAuthorization(taskId), "Signed. Anyone involved can send the transaction now.")}>
        Sign the {paying ? "payment" : "refund"} as reviewer
      </button>
    ),
    standing?.sponsorCanAnnounce && review.role === "sponsor" && (
      <button key="announce-sign" type="button" className="va-btn va-btn-primary" disabled={busy} onClick={() => run(() => vectorApi.signAnnouncement(taskId), "Signed. Announce it on chain next.")}>Sign the payment</button>
    ),
  ].filter(Boolean);

  return (
    <div className="va-stack">
      <section className="va-pane va-pane-pad va-stack-sm" data-tone={tone}>
        <h2 className="va-section-title">{settlement.status === "paid" ? "Paid" : returned ? "Returned to the sponsor" : "Where the reward is"}</h2>
        <p style={{ margin: 0, maxWidth: "68ch" }}>
          {progress.text}
          {review.resolution?.winner && (returned ? (review.resolution.winner === review.ownSubmission ? <> <strong>You had won, but you were not paid.</strong></> : <> <strong>{name(review.resolution.winner)}</strong> had won, but was not paid.</>)
            : review.resolution.winner === review.ownSubmission ? <> <strong>You won.</strong></> : <> The winner is <strong>{name(review.resolution.winner)}</strong>.</>)}
        </p>
        {progress.until && !["settled", "unread"].includes(progress.state) && (
          <div className="va-hint va-num">{progress.state === "held" ? "The challenge window ends " : progress.state === "announced" ? "It can be sent from " : "Until "}{formatShortTimestamp(progress.until)} ({formatRelativeTime(progress.until)})</div>
        )}
        {actions.length > 0 && <div className="va-actions-row" style={{ marginTop: 6 }}>{actions}</div>}
        {review.role === "sponsor" && returned && (
          <div className="va-actions-row" style={{ marginTop: 6 }}>
            <CopyTerms task={{ id: taskId }} label="Offer the work again" onError={onError} />
            <span className="va-hint">Makes a new draft with the same terms and materials. You can change everything in it.</span>
          </div>
        )}
        {review.actions.release && !standing?.releaseRequested && (
          <div className="va-hint" style={{ maxWidth: "68ch" }}>You sign with the wallet that funded the task. This makes the outcome final: you cannot ask for changes or take it back. The attestor confirms it and sends the payment.</div>
        )}
        {review.actions.sign && !settlement.authorization && (
          <div className="va-hint" style={{ maxWidth: "68ch" }}>Sign only if the recorded outcome is right. Your wallet shows the recipient and the outcome. The signature lets anyone involved send the transaction at once.</div>
        )}
      </section>

      <section className="va-pane va-pane-pad">
        <h3 className="va-section-title">Steps</h3>
        <ol className="va-money-steps">
          {list.map((item, index) => (
            <li key={item.label} data-state={item.done ? "done" : index === current ? "current" : "todo"}>
              <span>{item.label}<span className="va-sr-only">{item.done ? " (done)" : index === current ? " (next)" : ""}</span></span>
              {item.detail && <span className="va-hint">{item.detail}</span>}
            </li>
          ))}
        </ol>
      </section>

      {review.policies && (
        <details className="va-details va-pane va-pane-pad">
          <summary>What the agreement says about payment</summary>
          <p style={{ margin: "0 0 10px", maxWidth: "76ch" }}>{review.policies.settlement.summary}</p>
          <p style={{ margin: "0 0 10px", maxWidth: "76ch" }}>{review.policies.fallback.summary}</p>
          <ul className="va-hint" style={{ margin: 0, paddingLeft: 18, maxWidth: "76ch" }}>{review.policies.fallback.limitations.map(item => <li key={item}>{item}</li>)}</ul>
        </details>
      )}

      <details className="va-details va-pane va-pane-pad" open={progress.state === "contradicted" || settlement.status === "unrecognized-chain-record" || undefined}>
        <summary>Transactions and signatures</summary>
        {settlement.history.length === 0 ? <p className="va-hint" style={{ margin: 0 }}>Vector has not read a transaction of this task yet.</p> : (
          <div className="va-table-wrap">
            <table className="va-table va-table-stack">
              <thead><tr><th>Event</th><th>Transaction</th><th>Block</th><th>Seen by Vector</th></tr></thead>
              <tbody>
                {settlement.history.map(item => (
                  <tr key={`${item.txHash}-${item.logIndex}`}>
                    <td className="va-cell-title">{EVENTS[item.event] ?? item.event}</td>
                    <td data-label="Transaction"><HashDigest hash={item.txHash} leading={12} trailing={8} /></td>
                    <td data-label="Block" className="va-num">{item.blockNumber}</td>
                    <td data-label="Seen by Vector" className="va-num">{formatShortTimestamp(item.observedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <dl className="va-kv-list" style={{ marginTop: 14 }}>
          <div><dt className="va-kv-label">Chain</dt><dd className="va-kv-val" style={{ margin: 0 }}>{formatChainLabel(settlement.chainId)}, {settlement.confirmations} confirmations</dd></div>
          <div><dt className="va-kv-label">Outcome fingerprint</dt><dd className="va-kv-val" style={{ margin: 0 }}><HashDigest hash={settlement.resolutionHash} leading={10} trailing={6} /></dd></div>
          {settlement.authorizations.map(item => (
            <div key={`${item.reviewerId}-${item.recordedAt}`}><dt className="va-kv-label">Signed by the {item.stage} reviewer, {formatShortTimestamp(item.recordedAt)}</dt><dd className="va-kv-val" style={{ margin: 0 }}><HashDigest hash={item.signer} leading={8} trailing={6} /></dd></div>
          ))}
          {standing?.attestor && (
            <div><dt className="va-kv-label">Attestor{standing.attestorWithdrawn ? " (withdrew)" : ""}</dt><dd className="va-kv-val" style={{ margin: 0 }}><HashDigest hash={standing.attestor} leading={8} trailing={6} /></dd></div>
          )}
          <div><dt className="va-kv-label">Refund opens if nothing is settled</dt><dd className="va-kv-val va-num" style={{ margin: 0 }}>{formatShortTimestamp(settlement.fallback.availableAt)}</dd></div>
        </dl>
        <button type="button" className="va-btn va-btn-sm" disabled={busy} onClick={() => run(() => vectorApi.reconcileSettlement(taskId), "Read the chain again.")}>Read the chain again</button>
      </details>
    </div>
  );
}
