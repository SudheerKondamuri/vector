/**
 * The way of the reward as steps that everybody in an agreement can follow, and what the viewer can do on it. A step is done only when a
 * recorded outcome, signature or transaction says so: the settlement view of the server is what the chain and the records say now.
 */
import type { Phase } from "../competitive/lifecycle.ts";
import type { Funds } from "./funds.ts";
import { endOf, wins } from "./judge.ts";
import { isOpenResult, whom } from "./decide.ts";
import type { DiscoveryTask, ReviewView, SettlementView } from "./types";
import { count, day, noun } from "./words.ts";

type Task = Pick<DiscoveryTask, "title" | "policies" | "deliverables" | "selection" | "schedule">;
type Settling = Pick<SettlementView, "status" | "progress" | "history" | "authorization" | "authorizations" | "standing" | "next">;
export interface Reward { task: Task; phase: Phase; funds: Funds; review: ReviewView | null; settlement: Settling | null }

export interface Step { id: "in" | "final" | "signed" | "confirmed" | "announced" | "out"; title: string; text: string; state: "done" | "now" | "later" | "missed"; hash?: string }
const ENDS = ["paid", "refunded", "unresolved-refunded", "timeout-refunded", "unresolved"], NEVER: Phase[] = ["abandoned", "funding-lapsed"];
/** Nobody settled it in time, so it can only go back, whatever the outcome was. */
const isLate = ({ phase, settlement }: Pick<Reward, "phase" | "settlement">) => settlement ? settlement.status === "timeout-refunded" || settlement.progress.state === "refundable" : phase === "timeout-refunded" || phase === "resolution-overdue";
const hours = ({ policies }: Pick<Task, "policies">) => policies?.settlement.proposalHours ?? 48;

export function wayOf({ task, phase, funds, review, settlement }: Reward): Step[] {
  const [one] = noun(task.deliverables), seen = (names: string[]) => settlement?.history.filter(item => names.includes(item.event)).at(-1), paidIn = seen(["funded"]), sent = seen(ENDS), announcement = seen(["proposed"]);
  if (NEVER.includes(phase)) return [{ id: "in", title: "Never paid in", text: funds.text, state: "missed" }];
  const resolution = review?.resolution ?? null, standing = settlement?.standing ?? null, state = settlement?.progress.state, late = isLate({ phase, settlement }), ended = funds.kind === "paid" || funds.kind === "returned", over = ended || funds.kind === "unknown";
  const paying = funds.kind === "paid" || (funds.kind !== "returned" && !late && (!resolution || Boolean(resolution.winner))), closes = endOf(task, "challenge");
  const steps: (Omit<Step, "state"> & { done?: boolean; missed?: boolean })[] = [
    funds.kind === "none" ? { id: "in", title: "Into escrow", text: "The sponsor pays the reward in before the agreement opens." }
      : { id: "in", title: "In escrow", done: true, hash: paidIn?.txHash, text: `${paidIn ? `Paid in ${day(paidIn.observedAt)}.` : "The whole reward was paid in."} Neither side can take it out alone.` },
    resolution ? { id: "final", title: "Outcome final", done: true, text: resolution.winner ? resolution.winner === review!.ownSubmission ? "You win." : `${whom(review!, resolution.winner).replace(/^./, first => first.toUpperCase())} wins.` : resolution.status === "pending" ? "A check that decides never came to a result." : `No ${one} meets every requirement.` }
      : late ? { id: "final", title: "Outcome final", missed: true, text: "Nobody made it final in time." }
        : { id: "final", title: "Outcome final", done: over || phase === "resolved" || phase === "announced", text: over || phase === "resolved" || phase === "announced" ? "" : state === "undecided" ? standing ? "An objection, a decision or a check is still open." : "A reviewer makes it final once no objection, decision or check is open any more." : closes ? `After ${day(closes)}, when nobody can object any more.` : "When nobody can object any more." },
  ];
  if (settlement && !late && funds.kind !== "unknown") {
    const byReviewer = Boolean(settlement.authorization) || (over && settlement.authorizations.length > 0 && !announcement), what = paying ? "payment" : "refund";
    if (byReviewer || !standing) steps.push({ id: "signed", title: "Signed by a reviewer", done: byReviewer || over, text: settlement.authorization ? `Anybody in the agreement can send it until ${day(settlement.authorization.validUntil)}.` : over ? "" : `A reviewer signs the ${what} with their own wallet. Vector has no key that could.` });
    else if (standing.releaseRequested) steps.push({ id: "signed", title: "Signed by the sponsor", done: true, text: "So that it is paid without waiting." }, { id: "confirmed", title: "Confirmed by the attestor", done: standing.releaseAgreed || over, text: standing.releaseAgreed || over ? "" : "The attestor compares it with the records first." });
    else {
      const who = standing.proposer?.role, announced = standing.announced;
      steps.push({ id: "signed", title: who === "attestor" ? "Signed by the attestor" : who ? "Signed by the sponsor or a reviewer" : "Signed by a reviewer", done: standing.signed || Boolean(announced) || over, text: "" });
      if (who) steps.push({ id: "announced", title: "Announced on the chain", done: Boolean(announced) || over, hash: announcement?.txHash, text: over ? "" : announced ? `It can be sent from ${day(announced.readyAt)}.` : `Everybody can then see it for ${hours(task)} hours before it moves.${standing.reviewed ? " A reviewer can settle it sooner." : ""}` });
    }
  }
  steps.push({ id: "out", title: paying ? "Paid out" : "Back to the sponsor", done: ended, hash: ended ? sent?.txHash : undefined, text: ended ? `It went ${paying ? "to the winner’s wallet" : "back to the sponsor’s wallet"}${sent ? ` ${day(sent.observedAt)}` : ""}.`
    : funds.kind === "unknown" ? "The contract has moved it. Vector is still reading how." : paying ? "The contract sends it straight to the winner’s wallet." : "The contract sends it straight to the sponsor’s wallet." });
  const now = steps.findIndex(item => !item.done && !item.missed);
  return steps.map(({ done, missed, ...item }, index) => ({ ...item, state: done ? "done" : missed ? "missed" : index === now ? "now" : "later" }));
}

/** What stands under the sum. */
export function standsOf({ task, phase, funds, review, settlement }: Reward): { title: string; text: string } {
  const winner = review?.resolution?.winner ?? null, own = winner !== null && winner === review!.ownSubmission, state = settlement?.progress.state;
  if (funds.kind === "paid") return { title: own ? "Paid to you" : "Paid to the winner", text: task.title };
  if (funds.kind === "returned") return { title: "Returned to the sponsor", text: winner ? `${funds.text} ${own ? "You had won, but you were not paid." : `${whom(review!, winner).replace(/^./, first => first.toUpperCase())} had won, but was not paid.`}` : funds.text };
  if (funds.kind === "none") return { title: NEVER.includes(phase) ? "Never paid in" : "Not paid in yet", text: funds.text };
  if (funds.kind === "unknown") return { title: "Not known right now", text: funds.text };
  return { title: "Waits in escrow", text: !state || state === "held" ? wins(task) : funds.text };
}

export interface Move { kind: "rule" | "judge" | "choose" | "final" | "sign" | "sign-payment" | "send" | "pay-now"; title: string; text: string; button: string; /** What to say when it is done. */ done: string }
/** What the viewer can do for the money now, the most urgent first. Some of it has to happen on another stage. */
export function movesOf({ task, review, settlement }: Pick<Reward, "task" | "review" | "settlement">): Move[] {
  if (!review || !settlement) return [];
  const { actions, resolution, current } = review, { next, standing } = settlement, [one] = noun(task.deliverables), moves: Move[] = [], winner = resolution?.winner ?? null, what = !resolution || winner ? "payment" : "refund", moved = !resolution || winner ? "The reward is paid." : "The reward went back to the sponsor.";
  const waiting = review.disputes.filter(item => !item.outcome && !item.lapsed).length, open = review.candidates.filter(isOpenResult).length;
  const send = (title: string, text: string, button: string, done: string) => moves.push({ kind: "send", title, text, button, done });
  if (next?.action === "withdraw-attestor") send("A wrong outcome was announced", "Somebody announced an outcome on the chain that is not the recorded one. This transaction cancels it.", "Cancel the announcement", "The announcement is cancelled.");
  if (!resolution) {
    if (actions.rule && waiting) moves.push({ kind: "rule", title: `${count(waiting, "objection")} ${waiting === 1 ? "waits" : "wait"} for your ruling`, text: "The outcome cannot become final before that.", button: waiting === 1 ? "Go to the objection" : "Go to the objections", done: "" });
    if (actions.assessIndependently && open) moves.push({ kind: "judge", title: "The sponsor left a decision open", text: "You judge what is still open. The outcome cannot become final before that.", button: "Go to the decision", done: "" });
    if (actions.finalize) moves.push(review.choosing ? { kind: "choose", title: "You choose the winner", text: `The sponsor has no choice that stands, and at least one ${one} meets every requirement.`, button: "Go to the decision", done: "" }
      : { kind: "final", title: "Make the outcome final", text: `${current?.winner ? `${whom(review, current.winner).replace(/^./, first => first.toUpperCase())} wins.` : current?.status === "pending" ? "A check that decides never came to a result, so the reward goes back to the sponsor." : `No ${one} meets every requirement, so the reward goes back to the sponsor.`} Nothing about it can change afterwards. Then you can sign it.`, button: "Make it final", done: "The outcome is final." });
  }
  if (actions.sign && !settlement.authorization) moves.push({ kind: "sign", title: `Sign the ${what}`, text: `Sign only if the recorded outcome is right. Your wallet shows who gets the reward. Anybody in the agreement can send it then.`, button: "Sign with your wallet", done: "It is signed. Anybody in the agreement can send it now." });
  if (standing?.sponsorCanAnnounce && review.role === "sponsor") moves.push({ kind: "sign-payment", title: "Sign the payment", text: `No reviewer has settled it yet, so you can sign the payment to the winner yourself. It is announced on the chain, and ${hours(task)} hours later it can be sent.`, button: "Sign with your wallet", done: "It is signed. It can be announced on the chain now." });
  if (next?.action === "settle" || next?.action === "release" || next?.action === "execute") send(`The ${what} can be sent`, `Anybody in the agreement can send this transaction. It costs a small network fee, and the contract pays only ${what === "payment" ? "the winner" : "the sponsor"}.`, what === "payment" ? "Send the payment" : "Send the refund", moved);
  if (next?.action === "announce") send("Announce it on the chain", `Everybody can then see the outcome for ${hours(task)} hours. After that it can be sent.`, "Announce it", `It is announced. It can be sent in ${hours(task)} hours.`);
  if (next?.action === "timeout-refund") send("Nobody settled it in time", "The reward can only go back to the sponsor now. Anybody in the agreement can send that transaction.", "Return the reward", "The reward went back to the sponsor.");
  if (actions.release && !standing?.releaseRequested) moves.push({ kind: "pay-now", title: `Pay ${current?.winner ? whom(review, current.winner) : "it"} without waiting`, text: "This makes the outcome final. You cannot ask for changes or take it back afterwards. You sign with the wallet that paid the reward in, and the attestor confirms and sends it.", button: "Pay now", done: "It is signed. The attestor confirms it next." });
  return moves;
}

/** Who can move the reward, and what happens when nobody does, as the terms say it. Null where an old agreement does not say. */
export function moneyRules(policies: DiscoveryTask["policies"]): { who: string; late: string | null } {
  const settlement = policies?.settlement, only = "Only the escrow contract can, and it asks nobody at Vector.", wait = settlement?.proposalHours ?? 48, seen = `everybody can see it on the chain for ${wait} hours, and then it can be sent`;
  const signs = settlement?.id !== "standing-outcome@1" ? `It needs the signature of ${settlement?.lane === "objective" ? "one of the two reviewers" : "the reviewer whose turn it is"}. Vector has no key to it.`
    : !settlement.reviewed ? `Vector’s attestor signs the outcome that follows from the rules, ${seen}.`
      : `When a reviewer signs the outcome, it moves at once.${settlement.attestor ? ` If none of them does, Vector’s attestor signs it: ${seen}.` : settlement.lane === "judgment" ? ` If none of them does, the sponsor can sign the payment to the winner: ${seen}.` : ""}`;
  const late = policies ? `From ${day(policies.fallback.availableAt)} anybody can send the whole reward back to the sponsor. That says nothing about the work, and a winner then goes unpaid.${settlement?.id === "standing-outcome@1" ? " Once an outcome was announced, this is only possible 30 days after it could have been sent." : ""}` : null;
  return { who: `${settlement?.attestor ? "Only the escrow contract can." : only} ${signs}${settlement?.release ? " The sponsor can have accepted work paid sooner, together with the attestor." : ""}`, late };
}

const EVENTS: Record<string, string> = { funded: "Reward paid in", paid: "Paid to the winner", refunded: "Returned to the sponsor", "unresolved-refunded": "Returned, a check had no result", "timeout-refunded": "Returned, not settled in time", unresolved: "Returned, not settled in time", proposed: "Outcome announced", "attestor-retired": "Announcement cancelled, the attestor withdrew" };
/** What a transaction in the record did. */
export const eventText = (event: string) => EVENTS[event] ?? event.replace(/-/g, " ").replace(/^./, first => first.toUpperCase());
