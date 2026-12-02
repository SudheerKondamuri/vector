import { PilotError } from "../pilot-server/errors.ts";
import { hasReviewerGrant } from "../pilot-server/marketplace-access.ts";
import type { PilotState } from "../pilot-server/store.ts";
import type { VectorTask } from "./types.ts";

export function requireTaskReviewer(state: PilotState, task: VectorTask, userId: string, stage: "primary" | "backup") {
  const primary = stage === "primary";
  const assignment = task.manifest.reviewers[stage];
  const assignedUser = primary ? task.primaryReviewerId : task.backupReviewerId;
  const other = task.manifest.reviewers[primary ? "backup" : "primary"];
  const parties = [task.manifest.sponsor, task.manifest.agent, other];
  if (!hasReviewerGrant(state, userId) || assignedUser !== userId || assignment.id !== userId
    || [task.ownerId, task.agentId, primary ? task.backupReviewerId : task.primaryReviewerId].includes(userId)
    || parties.some(party => party.id === userId || party.address.toLowerCase() === assignment.address.toLowerCase())) {
    throw new PilotError(403, "The committed reviewer requires active authority and must be independent of the task participants.");
  }
}

export function requireFundingReviewers(state: PilotState, task: VectorTask) {
  requireTaskReviewer(state, task, task.primaryReviewerId, "primary");
  requireTaskReviewer(state, task, task.backupReviewerId, "backup");
  if (![task.primaryReviewerId, task.backupReviewerId].every(id => task.consents.some(consent => consent.userId === id && consent.manifestHash === task.manifestHash))) {
    throw new PilotError(409, "Both reviewers must consent to the exact manifest before funding.");
  }
}
