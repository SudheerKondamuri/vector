import { useState, type FormEvent } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { keeperFor } from "@/lib/app-data/keeper";
import { eventText, moneyRules, movesOf, standsOf, wayOf, type Move } from "@/lib/app-data/payout";
import type { SponsoredTaskDetail } from "@/lib/app-data/types";
import { count, day, full, networkOf, noun, upper } from "@/lib/app-data/words";
import { useDelivery } from "../../facts";
import { go, Link } from "../../route";
import { Delivered } from "../../ui/delivered";
import { Button, Copy, Money } from "../../ui/kit";
import { Seal } from "../../ui/seal";
import { Failed, Loading } from "../../ui/sheet";
import { Transaction } from "../../ui/transaction";
import { Mark, Problem, Reason, short, useAct, type StageProps } from "./shared";

const SIGN = { done: "passed", now: "waiting", later: "waiting", missed: "failed" } as const;
const print = (value: string) => value.length > 26 ? `${value.slice(0, 14)}…${value.slice(-6)}` : value;
const Print = ({ value }: { value: string }) => <span className="proof-print"><code title={value}>{print(value)}</code><Copy value={value} /></span>;

/** The way of the money: where it is now, what moved it, and what it still waits for. */
export function Payout(props: StageProps) {
  const { id, task, phase, funds, review, settlement, role, say, open } = props, way = wayOf(props), stands = standsOf(props), moves = movesOf(props), winner = review?.resolution?.winner ?? null, seen = Boolean(winner && (review!.role !== "participant" || winner === review!.ownSubmission));
  const { busy, error, act } = useAct(id, say), [pressed, setPressed] = useState<string | null>(null), paid = funds.kind === "paid", returned = funds.kind === "returned", rules = moneyRules(task.policies), [one] = noun(task.deliverables);
  function move(item: Move) {
    setPressed(item.kind);
    if (item.kind === "rule") return open("objections");
    if (item.kind === "judge" || item.kind === "choose") return open("decision");
    const next = settlement!.next?.action;
    void act(item.kind, () => item.kind === "sign" ? vectorApi.signSettlementAuthorization(id) : item.kind === "sign-payment" ? vectorApi.signAnnouncement(id) : item.kind === "pay-now" ? vectorApi.releasePayment(id) : vectorApi.sendSettlement(id, next!), item.done, true);
  }
  const again = (name: string, make: () => Promise<{ task: SponsoredTaskDetail }>) => { setPressed(name); void act(name, async () => { const { task: draft } = await make(); keeperFor(vectorApi, draft); go(`/agreements/${draft.id}`, "open"); }, "The new draft is ready."); };
  const wrong = (name: string) => pressed === name ? <Problem text={error} /> : null;
  return (
    <>
      <div className="payout" data-paid={paid || undefined}>
        <article className="sheet receipt">
          <Seal print={task.manifestHash} size={132} />
          <p className="receipt-sum"><Money reward={task.reward} /></p>
          <h2>{stands.title}</h2><p>{stands.text}</p>
          <ol>{way.map(item => <li key={item.id} data-status={item.state}><Mark status={SIGN[item.state]} /><div><strong>{item.title}<span className="sr">{item.state === "done" ? ", done" : item.state === "now" ? ", this is next" : ""}</span></strong>{item.text && <p>{item.text}</p>}{item.hash && <Print value={item.hash} />}</div></li>)}</ol>
        </article>
        <div className="payout-side">
          {moves.map((item, index) => <section key={item.kind} className="payout-do"><h2>{item.title}</h2><p>{item.text}</p>{item.kind === "final" ? <Final {...props} move={item} />
            : <><div className="choices"><Button look={index ? "quiet" : "main"} busy={busy === item.kind} disabled={busy !== null && busy !== item.kind} onClick={() => move(item)}>{item.button}</Button></div>{wrong(item.kind)}</>}</section>)}
          {paid && winner && seen ? <Got id={id} submission={winner} title={role === "sponsor" ? "What you got" : winner === review!.ownSubmission ? "What you delivered" : "What was delivered"} />
            : paid ? <section className="payout-else"><h2>{role === "participant" ? "Somebody else was paid" : "The agreement is finished"}</h2><p>{role === "participant" ? <>Participants do not see each other’s files. What people wrote about the {one} that won stands in <Link className="inline" to={`/agreements/${id}/decision`} move="none">the decision</Link>.</> : "The reward went to the winner, as the terms say."}</p></section>
              : returned ? role === "sponsor" && <section className="payout-else"><h2>Offer the work again</h2><p>This makes a new draft with the same terms and files. You can change everything in it.</p><div className="choices"><Button look="main" busy={busy === "copy"} disabled={busy !== null} onClick={() => again("copy", () => vectorApi.copyTask(id))}>Make a new draft from it</Button></div>{wrong("copy")}</section>
                : null}
          {paid && role === "sponsor" && seen && <section className="payout-else"><h2>Is there more to do?</h2><p>This makes a new draft that starts from the {one} you just got.</p><div className="choices"><Button busy={busy === "follow"} disabled={busy !== null} onClick={() => again("follow", () => vectorApi.startFollowUp(id))}>Continue from this work</Button></div>{wrong("follow")}</section>}
          {!paid && !returned && funds.kind !== "unknown" && phase !== "abandoned" && phase !== "funding-lapsed" && <section className="payout-else"><h2>Who can move the money</h2><p>{rules.who}</p>{rules.late && <><h2>If nobody settles it</h2><p>{rules.late}</p></>}
            {Boolean(task.policies?.fallback.limitations.length) && <details className="promises"><summary>What the terms cannot promise</summary><ul>{task.policies!.fallback.limitations.map(item => <li key={item}>{item}</li>)}</ul></details>}</section>}
        </div>
      </div>
      {settlement && <Ledger {...props} settlement={settlement} />}
    </>
  );
}

/** A reviewer freezes the outcome that the records lead to. Without a rule that decides alone, the others get to read why. */
function Final({ id, task, say, move }: StageProps & { move: Move }) {
  const [reason, setReason] = useState(""), [tried, setTried] = useState(false), { busy, error, act } = useAct(id, say), free = task.policies?.settlement.lane === "objective";
  const send = (event: FormEvent) => { event.preventDefault(); setTried(true); const text = reason.trim(); if (free && !text ? false : short(reason)) return; void act("final", () => vectorApi.finalizeResolution(id, text ? { reason: text } : {}), move.done, true); };
  return <form className="ruling" onSubmit={send}><Reason label={free ? "Do you want to add something? You can leave it empty." : "Why?"} value={reason} onChange={setReason} tried={tried && !(free && !reason.trim())} hint="Everybody in the agreement reads it." /><Problem text={error} /><Button type="submit" look="main" busy={busy !== null}>{move.button}</Button></form>;
}

/** The accepted work, ready to be used. */
function Got({ id, submission, title }: { id: string; submission: string; title: string }) {
  const { data, error, again } = useDelivery(submission);
  return <section className="got"><header><h2>{title}</h2></header>{data ? <Delivered taskId={id} delivery={data} save /> : <div className="sheet">{error ? <Failed error={error} again={again} /> : <Loading lines={8} />}</div>}</section>;
}

/** Every transaction and signature, for whoever wants to compare it with the chain. */
function Ledger({ id, settlement, say }: StageProps & { settlement: NonNullable<StageProps["settlement"]> }) {
  const { history, authorizations, standing, resolutionHash, chainId, confirmations } = settlement, { busy, error, act } = useAct(id, say), wrong = settlement.status === "unrecognized-chain-record" || settlement.progress.state === "contradicted";
  const facts: [string, string, string?][] = [["Chain", `${upper(networkOf(chainId))}, number ${chainId}. A transaction counts after ${count(confirmations, "confirmation").toLowerCase()}.`], ...(resolutionHash ? [["Fingerprint of the outcome", resolutionHash, ""] as [string, string, string]] : []),
    ...authorizations.map((item): [string, string, string] => [`Signed by the ${item.stage === "primary" ? "first" : "second"} reviewer, ${day(item.recordedAt)}`, item.signer, ""]), ...(standing?.attestor ? [[`Attestor${standing.attestorWithdrawn ? ", withdrew" : ""}`, standing.attestor, ""] as [string, string, string]] : [])];
  return (
    <details className="history on-chain" open={wrong || undefined}><summary>On the chain, {count(history.length, "transaction").toLowerCase()}</summary>
      {history.length ? <table><thead><tr><th scope="col">What happened</th><th scope="col">Transaction</th><th scope="col">Block</th><th scope="col">Seen by Vector</th></tr></thead>
        <tbody>{history.map(item => <tr key={`${item.txHash}-${item.logIndex}`}><th scope="row">{eventText(item.event)}</th><td><Transaction hash={item.txHash} chainId={chainId} /></td><td data-name="Block">{Number(item.blockNumber).toLocaleString("en-GB")}</td><td data-name="Seen">{full(item.observedAt)}</td></tr>)}</tbody></table>
        : <p>Vector has not read a transaction of this agreement yet.</p>}
      <dl>{facts.map(([name, value, mono]) => <div key={`${name}${value}`}><dt>{name}</dt><dd>{mono === undefined ? value : <Print value={value} />}</dd></div>)}</dl>
      <div className="choices"><Button busy={busy !== null} onClick={() => void act("read", () => vectorApi.reconcileSettlement(id), "The chain was read again.", true)}>Read the chain again</Button></div><Problem text={error} />
    </details>
  );
}
