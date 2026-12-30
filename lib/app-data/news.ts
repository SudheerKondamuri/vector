/** What happened to the agreements of an account, for people: one entry for each agreement, the newest first. */
import type { NotificationItem, TaskRole } from "./types";
import { count } from "./words.ts";

export interface News { id: string; title: string; at: string; fresh: boolean; text: string; unread: string[] }

const TOLD: Record<string, string | ((times: number, role: TaskRole | null) => string)> = {
  appointed: "A sponsor asks you to review it.",
  "appointment-accepted": times => times > 1 ? "Both reviewers accepted." : "A reviewer accepted.",
  "appointment-declined": "A reviewer declined. It cannot open with them.",
  "proposal-received": times => `${count(times, "person wants", "people want")} to do it.`,
  "proposal-accepted": "The sponsor chose you. Your time has started.",
  "proposal-declined": "The sponsor did not choose your offer.",
  "reservation-ending": "The time that your place is held is almost over.",
  "changes-requested": "The sponsor asks for changes.",
  "verification-complete": (times, role) => role === "participant" ? "Your work is checked." : `${count(times, "delivery is", "deliveries are")} checked.`,
  "verification-unresolved": "A check could not finish because of a technical problem. Somebody has to start it again.",
  "verification-escalated": "A check has no result after every permitted try.",
  "verification-retry-requested": "The checks run again.",
  "sponsor-review-open": "The time to decide has started.",
  "sponsor-review-overdue": "The sponsor's time to decide is over, and something is still open.",
  "challenge-window-open": "Participants can object to the result now.",
  "dispute-opened": times => `${count(times, "objection")} came in.`,
  "dispute-countered": "The sponsor answered an objection.",
  "dispute-ruled": "A reviewer ruled on an objection.",
  "review-window-open": "The reviewer's turn has started.",
  "review-escalated-backup": "The first reviewer did not finish in time. The second reviewer's turn has started.",
  "resolution-overdue": "Nobody settled it in time. The reward can go back to the sponsor.",
  "verification-corrected": "The result of a check was set aside.",
  "settlement-authorized": "A reviewer signed the outcome. The transaction can be sent now.",
  "resolution-finalized": "The outcome is final.",
  "outcome-signed": "The outcome is signed. Somebody has to announce it on the chain.",
  "outcome-announced": "The outcome is announced on the chain. The money can move 48 hours later.",
  "outcome-executable": "The wait is over. The money can move now.",
  "release-requested": "The sponsor agreed to pay at once.",
  "release-ready": "The payment can be sent now.",
  "announcement-disputed": "Somebody announced an outcome that the attestor does not confirm. Its transaction cancels that. Send it now.",
  "attestor-withdrawn": "The attestor withdrew, and the announcement that was waiting is cancelled.",
  "settlement-recorded": "The money has moved.",
};

/** What makes older news about the same agreement untrue: a payment that was ready is sent, a time that was running is over. */
const REPLACES: Record<string, string[]> = {
  "settlement-recorded": ["settlement-authorized", "resolution-finalized", "outcome-signed", "outcome-announced", "outcome-executable", "release-requested", "release-ready", "review-window-open", "challenge-window-open", "resolution-overdue", "announcement-disputed"], "announcement-disputed": ["outcome-announced", "outcome-signed"], "attestor-withdrawn": ["announcement-disputed", "outcome-announced", "outcome-signed"],
  "outcome-executable": ["outcome-signed", "outcome-announced", "resolution-finalized"], "outcome-announced": ["outcome-signed", "resolution-finalized"], "release-ready": ["release-requested", "outcome-signed", "resolution-finalized"],
  "resolution-finalized": ["review-window-open", "challenge-window-open", "review-escalated-backup", "sponsor-review-open"], "review-escalated-backup": ["review-window-open"], "dispute-ruled": ["dispute-countered"], "challenge-window-open": ["sponsor-review-open", "sponsor-review-overdue"],
};

/** Three sentences are enough for one agreement. The rest stands in the agreement itself. */
const MOST = 3;

export function newsOf(notifications: NotificationItem[], roleOf: (taskId: string) => TaskRole | null = () => null): News[] {
  const tasks = new Map<string, NotificationItem[]>();
  for (const item of notifications) tasks.set(item.taskId, [...tasks.get(item.taskId) ?? [], item]);
  return [...tasks.values()].map(list => {
    const kinds = new Map<string, NotificationItem[]>();
    for (const item of list) kinds.set(item.kind, [...kinds.get(item.kind) ?? [], item]);
    for (const kind of [...kinds.keys()]) if (kinds.has(kind)) for (const old of REPLACES[kind] ?? []) kinds.delete(old);
    const text = [...kinds].slice(0, MOST).map(([kind, same]) => { const told = TOLD[kind]; return typeof told === "function" ? told(same.length, roleOf(same[0].taskId)) : told ?? same[0].message; });
    return { id: list[0].taskId, title: list[0].taskTitle ?? "Untitled draft", at: list[0].createdAt, fresh: list.some(item => !item.readAt), text: text.join(" "), unread: list.filter(item => !item.readAt).map(item => item.id) };
  }).sort((a, b) => b.at.localeCompare(a.at));
}
