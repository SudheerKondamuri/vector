/**
 * What waits for the viewer in one agreement, as the head of the workspace says it: what happened, what to do, and what follows if nobody
 * does it. The rules behind it are those of the agreement (`line.rules`), not of the interface.
 */
import { verbOf, type Row } from "./board.ts";
import type { InboxItem } from "./types";
import { count, day, lower, noun } from "./words.ts";

export interface Asked { /** What happened. */ first: string; /** What to do about it. */ then: string; text: string; verb: string }

/** The transaction that is due, by the name that the server gives it. */
const SEND: Record<string, [first: string, then: string]> = {
  "Send the payment": ["The payment is ready.", "Send it."], "Take the reward back": ["The reward can come back to you.", "Take it back."],
  "Cancel a wrong announcement": ["A wrong outcome was announced.", "Cancel it."], "Announce the outcome": ["The outcome is signed.", "Announce it."],
};

export function askedOf(row: Row, item: InboxItem, now: number): Asked {
  const { line, place, role } = row, [one, many] = noun(line?.deliverables), verb = verbOf(item, line), when = item.due ? day(item.due, now) : null, by = when ? ` by ${when}` : "";
  const entries = line?.review?.candidates ?? [], all = entries.length, open = entries.filter(each => each.eligibility !== "ineligible" && each.outcomes.some(outcome => outcome.status === "pending-human-review")).length;
  const contested = line?.review?.disputes.filter(each => !each.outcome && !each.lapsed).length || 1;
  switch (item.action) {
    case "commit": return { first: "One draft is unfinished.", then: "Go on writing it.", text: "Nobody sees it before you fix it and pay the reward in.", verb };
    case "fund": return row.phase === "funding-unconfirmed"
      ? { first: "Vector has not seen your deposit yet.", then: "Send it, or wait for the chain.", text: "If you have sent it already, there is nothing to do: the chain is still confirming it.", verb }
      : { first: "Everything is agreed.", then: "Pay the reward in.", text: `Nobody can see the agreement or take part before that.${when ? ` It has to be in escrow before the work ends, ${when}.` : ""}`, verb };
    case "replace-reviewer": return { first: "A reviewer declined.", then: "Choose somebody else.", text: "The agreement names them, so it cannot open like this. Vector copies its terms into a new draft, and there you choose another reviewer.", verb };
    case "choose-participant": { const offers = line?.proposals.length ?? 1; return { first: `${count(offers, "person wants", "people want")} this work.`, then: "Choose who does it.", text: `Nobody can start before you choose.${when ? ` The time for the work ends ${when}.` : ""}`, verb }; }
    case "judge": {
      if (role === "reviewer") return { first: `The sponsor left ${lower(count(open || 1, one, many))} open.`, then: "Decide in their place.", text: `The outcome waits for you${when ? ` until ${when}` : ""}.`, verb };
      const choose = line?.selection.method === "sponsor-choice", first = open < all ? `${count(open, `${one} waits`, `${many} wait`)} for you.` : `${count(all || 1, `${one} is`, `${many} are`)} in.`;
      const then = all < 2 ? "Say whether it is good." : choose ? `Choose the ${all === 2 ? "better" : "best"} one.` : "Say which ones are good.";
      const text = line?.rules.silence === "accepted" ? `You have until ${when}. What you leave open then counts as good, if it passed every automatic check.` : line?.rules.silence === "open" ? `You have until ${when}. Without your decision the outcome stays open.` : `If you do not decide${by}, an independent reviewer does.`;
      return { first, then, text, verb };
    }
    case "choose-winner": return role === "reviewer" ? { first: "The sponsor chose nobody.", then: "Choose the winner.", text: `Without your choice${by} the reward goes back to the sponsor.`, verb }
      : { first: "Everything is judged.", then: "Choose the winner.", text: `If you do not choose${by}, an independent reviewer does.`, verb };
    case "answer-challenges": return { first: contested === 1 ? "A participant objects." : `${count(contested, "objection")} came in.`, then: "Give your side.", text: `You can answer until ${when}. A reviewer reads both sides and rules.`, verb };
    case "submit": return { first: place?.agent ? `Your agent ${place.agent} holds a place.` : "Your place is held.", then: `Deliver${by}.`, text: "If nothing comes in that time, the place is free for somebody else again.", verb };
    case "resubmit": {
      const own = entries.find(each => each.id === line?.review?.ownSubmission), failed = own?.outcomes.filter(each => each.status === "failed").length ?? 0;
      return { first: place?.changesRequested ? "The sponsor asks for changes." : `Your ${one} fails ${failed ? lower(count(failed, "check")) : "a check"}.`, then: "Send a better version.", text: `It replaces this one, if you send it${by}.`, verb: place?.changesRequested ? "See what to change" : verb };
    }
    case "retry-check": return { first: "The checks could not finish.", then: "Start them again.", text: "There was a technical problem. It does not count against your work.", verb };
    case "accept-appointment": return { first: "You are asked to review.", then: "Read the terms, then answer.", text: "The agreement cannot open before you say yes or no.", verb };
    case "rule": return { first: contested === 1 ? "A result is disputed." : `${count(contested, "result is", "results are")} disputed.`, then: "Read both sides.", text: line?.rules.lapses ? `If nobody rules${by}, the result stands as it is.` : `The outcome waits for your ruling${when ? ` until ${when}` : ""}.`, verb };
    case "finalize": return { first: "Nothing is open any more.", then: "Make the outcome final.", text: "It can be signed after that, and then the money can move.", verb };
    case "sign-payment": return { first: "The outcome is final.", then: "Sign the payment.", text: `If neither you nor a reviewer signs${by}, the reward comes back to you and the winner is not paid.`, verb };
    case "sign-settlement": return { first: "The outcome is final.", then: "Sign it.", text: item.text, verb };
    case "send-transaction": { const [first, then] = SEND[item.label] ?? ["A transaction is due.", "Send it."]; return { first, then, text: item.text, verb: item.label }; }
    // Nobody waits for these, so they never stand at the head of the workspace. They are said in short somewhere else.
    default: return { first: row.title, then: `${item.label}.`, text: item.text, verb };
  }
}
