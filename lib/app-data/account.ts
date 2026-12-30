/** What an account is for others, and what its wallet does for it, in words. */
import type { Lists } from "./board";
import type { Phase, SponsoredTaskSummary, SponsorRecord, TaskRole, WalletStatus } from "./types";
import { count, full } from "./words.ts";

/** What everybody can read about this account as a sponsor, from its own list. The server counts it in the same way for others. */
export function givenOf(tasks: Pick<SponsoredTaskSummary, "lifecycle">[]): SponsorRecord {
  const funded = tasks.filter(task => task.lifecycle.funded), at = (...phases: Phase[]) => funded.filter(task => phases.includes(task.lifecycle.phase)).length;
  return { funded: funded.length, paid: at("paid"), returned: at("refunded", "unresolved-refunded"), unsettled: at("timeout-refunded") };
}

/** What somebody has done here. An account can be all three, and nobody has to choose. */
export function rolesOf({ tasks, reservations, proposals, appointments }: Pick<Lists, "tasks" | "reservations" | "proposals" | "appointments">): TaskRole[] {
  return [...(tasks.some(task => task.lifecycle.funded) ? ["sponsor" as const] : []), ...(reservations.length || proposals.length ? ["participant" as const] : []), ...(appointments.some(item => item.accepted) ? ["reviewer" as const] : [])];
}

/** What the linked wallet is for, by what somebody does here. */
export function walletDoes(roles: TaskRole[]): string {
  const does = [roles.includes("participant") && "Rewards that you win go there.", roles.includes("sponsor") && "Rewards that you give are paid from it, and come back to it if nobody wins.", roles.includes("reviewer") && "You sign outcomes with it."].filter(Boolean);
  return does.length ? does.join(" ") : "Rewards that you win will go there, and rewards that you give will be paid from it.";
}

export const usedBy = (agreements: number) => agreements ? `${count(agreements, "running agreement uses", "running agreements use")} it.` : "No running agreement uses it.";
/** What still hangs on a wallet that was replaced: it is written into the terms of older agreements. */
export const formerText = ({ until, agreements }: WalletStatus["former"][number]) => `In use until ${full(until)}. ${agreements ? `${count(agreements, "running agreement", "running agreements")} still ${agreements === 1 ? "needs" : "need"} it. Keep it available to sign or receive funds.` : "Nothing needs it any more."}`;
