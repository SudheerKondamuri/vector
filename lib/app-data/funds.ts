/**
 * Where the reward of an agreement is. Every page takes it from here, so that no two places can say different things about the same
 * money. The settlement view is what the chain says now, so where it is known it decides. Otherwise the phase does, which the server
 * derives from the escrow state that it read last.
 */
import type { Phase } from "../competitive/lifecycle.ts";
import type { SettlementView } from "./types";
import { day } from "./words.ts";

export interface Funds {
  /** The whole reward lies in the escrow contract. */
  held: boolean;
  /** A few words under an amount. */
  short: string;
  /** One sentence. */
  text: string;
  kind: "none" | "held" | "paid" | "returned" | "unknown";
  /** Something is not as it should be, and somebody has to act. */
  trouble?: boolean;
}

const none = (short: string, text: string): Funds => ({ held: false, kind: "none", short, text });
const held = (text: string, short = "in escrow"): Funds => ({ held: true, kind: "held", short, text });
const returned = (why: string): Funds => ({ held: false, kind: "returned", short: "returned", text: `${why}, so the reward went back to the sponsor.` });
const PAID: Funds = { held: false, kind: "paid", short: "paid", text: "The reward was paid to the winner." };
const REFUNDED = returned("No delivery met every requirement"), UNRESOLVED = returned("The checks could not reach a result"), TIMED_OUT = returned("Nobody settled it in time");
const UNSEEN = none("deposit not seen yet", "Vector has not seen a confirmed deposit yet. The chain may still be confirming it.");
const RETURNABLE: Funds = { held: true, kind: "held", trouble: true, short: "can go back", text: "Nobody settled it in time. The reward is still in escrow, and anyone can send the transaction that returns it to the sponsor." };

const PHASES: Record<Phase, (deadline: string | null) => Funds> = {
  draft: () => none("nothing paid in", "Nothing is paid in. You do that when the agreement is fixed."),
  "awaiting-funding": () => none("not paid in yet", "The reward is not in escrow yet. Nobody can take part before it is."),
  "funding-unconfirmed": () => UNSEEN,
  "funding-lapsed": () => none("never paid in", "The deadline passed before the reward was in escrow."),
  abandoned: () => none("never paid in", "The agreement was cancelled before the reward was paid in."),
  open: () => held("The whole reward is in escrow."),
  "sponsor-review": () => held("The whole reward is in escrow."),
  challenge: () => held("The whole reward is in escrow."),
  "primary-review": () => held("The whole reward is in escrow."),
  "backup-review": () => held("The whole reward is in escrow."),
  "recovery-review": () => held("The whole reward is in escrow."),
  resolved: () => held("The outcome is final. The reward stays in escrow until the payment is sent."),
  announced: deadline => held(deadline ? `The outcome is announced. The reward stays in escrow and can move from ${day(deadline)}.` : "The outcome is announced. The reward stays in escrow until the payment is sent."),
  "resolution-overdue": () => RETURNABLE,
  paid: () => PAID,
  refunded: () => REFUNDED,
  "unresolved-refunded": () => UNRESOLVED,
  "timeout-refunded": () => TIMED_OUT,
};

/** The server writes for agents too and uses the names of the API. The pages say "objection" where it says "challenge". */
const ours = (text: string) => text.replace("The reward is held in escrow. The outcome becomes final after the challenge window.", "The whole reward is in escrow. The outcome becomes final when nobody can object any more.").replace(/, because a challenge, a decision or a check is still open/, ": an objection, a decision or a check is still open").replace("When no challenge, decision", "When no objection, decision");

export function fundsOf({ phase, nextDeadline }: { phase: Phase; nextDeadline?: string | null }, settlement?: Pick<SettlementView, "status" | "progress"> | null): Funds {
  const settled = settlement && ({ paid: PAID, refunded: REFUNDED, "unresolved-refunded": UNRESOLVED, "timeout-refunded": TIMED_OUT } as Partial<Record<SettlementView["status"], Funds>>)[settlement.status];
  if (settled) return settled;
  // Before a deposit was seen there is nothing that a settlement could add.
  if (!settlement || ["draft", "awaiting-funding", "funding-lapsed", "abandoned"].includes(phase)) return PHASES[phase](nextDeadline ?? null);
  const { state } = settlement.progress, text = ours(settlement.progress.text);
  if (state === "unconfirmed") return UNSEEN;
  if (state === "unread") return { held: false, kind: "unknown", short: "not read now", text };
  if (state === "refundable") return { ...RETURNABLE, text };
  if (state === "contradicted") return { ...held(text), trouble: true };
  // The chain records an end that the statuses above do not name.
  if (state === "settled") return { held: false, kind: "unknown", short: "no longer in escrow", text };
  return held(text);
}
