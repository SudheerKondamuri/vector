export const ARTIFACT_FORMATS = ["json", "unified-diff", "text", "markdown", "csv"] as const;
export type ArtifactFormat = typeof ARTIFACT_FORMATS[number];
export const CRITERION_METHODS = ["sponsor-review@1", "artifact-format@1", "json-array-length@1"] as const;
export const SELECTION_METHODS = ["sponsor-choice", "first-valid", "best-measured"] as const;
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
  deliverables?: { name: string; format: ArtifactFormat }[];
  criteria?: { id: string; description: string; deliverable: string; method: typeof CRITERION_METHODS[number] }[];
  selection?: { method: typeof SELECTION_METHODS[number]; rules?: string; metric?: string; direction?: "min" | "max" };
}

export interface InputDescriptor {
  id: string;
  name: string;
  format: ArtifactFormat;
  sizeBytes: number;
  sha256: string;
}

export interface CompetitiveTask {
  id: string;
  revision: number;
  state: "draft" | "committed" | "abandoned";
  draft: AgreementDraft;
  createdAt: string;
  manifestHash: string | null;
  committedAt: string | null;
  inputs: InputDescriptor[];
}
