import type { Continuation, Material, WorkTerms } from "../work/records.ts";
import { LARGE_FORMATS, type LargeFormat } from "../work/formats.ts";
import { ADAPTER_IDS, ARTIFACT_FORMATS, type ArtifactFormat } from "../verification/methods.ts";

export { ARTIFACT_FORMATS, type ArtifactFormat };
/** What a task can ask for: evaluator text formats, a change set against the task's repository, or a file of any type. */
export const DELIVERABLE_FORMATS = [...ARTIFACT_FORMATS, ...LARGE_FORMATS] as const;
export type DeliverableFormat = ArtifactFormat | LargeFormat;
export const CRITERION_METHODS = ADAPTER_IDS;
export const SELECTION_METHODS = ["sponsor-choice", "first-valid", "best-measured"] as const;
/** How people take part: several at once, whoever comes first (one at a time), or whom the sponsor chooses from proposals (one at a time). */
export const PARTICIPATION_MODES = ["open", "claim", "assigned"] as const;
export type ParticipationMode = typeof PARTICIPATION_MODES[number];
export const MAX_INPUT_BYTES = 1024 * 1024;
export const MAX_TASK_INPUT_BYTES = 4 * MAX_INPUT_BYTES;
export const MAX_TASK_INPUTS = 16;

export interface AgreementDraft {
  title?: string;
  objective?: string;
  scope?: string;
  capacity?: number;
  submissionDeadline?: string;
  reviewHours?: number;
  challengeHours?: number;
  primaryReviewerId?: string;
  backupReviewerId?: string;
  rewardAtomic?: string;
  deliverables?: { name: string; format: DeliverableFormat }[];
  /** `unfinished`: only in a draft, where the settings of a check are still being written. It says what is wrong with them. */
  criteria?: { id: string; description: string; deliverable: string; method: typeof CRITERION_METHODS[number]; config?: unknown; unfinished?: string }[];
  selection?: { method: typeof SELECTION_METHODS[number]; rules?: string; metric?: string; direction?: "min" | "max" };
  /** U-8 (provisional): optional per-task terms, fixed at commitment. Absent means an open competition, no reservation limits, no extension and one submission. */
  participation?: { mode?: ParticipationMode; maxReservationsPerAccount?: number; cooldownMinutes?: number; reservationMinutes?: number; maxHoldMinutes?: number; maxRevisions?: number };
  /** Manifest schema 5: how the work is done and who may see its materials before reserving. */
  work?: WorkTerms;
  /**
   * The recovery period of the committed settlement profile (escrow generation 3). Never sponsor input: read queries merge
   * it from the manifest (`committedDraft` in funding.ts). Absent for agreements without a recovery period.
   */
  recoveryHours?: number;
}

export interface InputDescriptor {
  id: string;
  name: string;
  format: ArtifactFormat;
  sizeBytes: number;
  sha256: string;
  /** Hidden inputs (manifest schema 3) are evaluation material participants can never download. Absent means public. */
  visibility?: "public" | "hidden";
}

export interface Refusal { at: string; reason: string | null }

export interface CompetitiveTask {
  id: string;
  revision: number;
  state: "draft" | "committed" | "abandoned";
  draft: AgreementDraft;
  createdAt: string;
  manifestHash: string | null;
  committedAt: string | null;
  inputs: InputDescriptor[];
  /** The repository snapshot and large files (lib/work). Small text inputs are in `inputs`. */
  materials: Material[];
  /** For a follow-up task: the accepted work it started from, and which attachments are still exactly that work. */
  continues?: Continuation | null;
  /** For a committed agreement: when the primary and backup reviewers accepted (null until they do). */
  reviewerAcceptance?: { primary: string | null; backup: string | null } | null;
  /** A reviewer who declined, until they accept after all. The task cannot open with them. */
  reviewerRefusals?: { primary: Refusal | null; backup: Refusal | null } | null;
  lifecycle?: import("./lifecycle.ts").Lifecycle & { reward: { atomic: string; display: string; symbol: string; decimals: number } | null };
  actions?: { edit: boolean; commit: boolean; fund: boolean; abandon: boolean; review: boolean; submissions: boolean };
}
