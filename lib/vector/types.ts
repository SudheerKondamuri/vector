import type { PilotUser } from "../pilot-types.ts";
import type { EvidenceBundle, EvidenceDiagnosis } from "./evidence.ts";
import type { VectorRunResult } from "./runner.ts";

export interface VectorProfile {
  userId: string; name: string; walletAddress: string;
  role: "sponsor" | "agent" | "reviewer";
  conflictStatement: string; updatedAt: string;
}
export interface VectorManifest {
  [key: string]: unknown;
  schemaVersion: 1; taskId: string; title: string; description: string;
  sponsor: { id: string; address: string };
  agent: { id: string; address: string };
  reviewers: { primary: { id: string; address: string; feeAtomic: string; conflictStatement?: string }; backup: { id: string; address: string; feeAtomic: string; conflictStatement?: string } };
  acceptance: { minImprovementPct: number; criteria: { id: string; description: string }[] };
  inputs: { sourceSha256: string; baseCommit: string; sourcePath: string };
  adapter: { id: string; sourceDigest: string; imageDigest: string; dependencyDigest: string };
  environment: { architecture: string; seed: number; locale: string; timezone: string; compiler: string };
  deadlines: { submission: string; verification: string; proposal: string; challenge: string; primary: string; backup: string };
  settlement: { chainId: number; contractAddress: string; tokenAddress: string; rewardAtomic: string };
  limits: { timeMs: number; memoryMb: number; cpu: number; pids: number; patchBytes: number; outputBytes: number; scratchMb: number };
  retention: { days: number; terms: string };
}
export type VectorTaskStatus = "draft" | "funded" | "reserved" | "submitted" | "released" | "refunded" | "unresolved_timeout";
export interface VectorSubmission {
  id: string; taskId: string; agentId: string; patch: string; artifactHash: string; method: string; createdAt: string;
  runs: VectorRunResult[]; evidenceRoot?: string; bundle?: EvidenceBundle;
  job: { status: "queued" | "running" | "complete"; attempts: number; availableAt: string; lockedAt?: string; workerId?: string };
}
export interface VectorEvent {
  id: string; taskId: string; actorId: string; actorName: string; type: string; message: string; at: string;
  txHash?: string; blockNumber?: string; blockHash?: string;
  transactionStatus?: "pending" | "confirmed" | "failed" | "reorged";
}
export interface VectorChainState {
  escrowId: string; blockNumber: string; blockHash: string; timestamp?: string; status: number;
  reserved: boolean; submitted: boolean; verification: number; challenged: boolean;
  proposal: number; primaryReviewed: boolean; backupReviewed: boolean;
}
/** A participant's imported report; this does not attest that Vector executed a replay. */
export interface VectorReplayComparison {
  id: string; submissionId: string; evidenceRoot: string;
  actorId: string; actorName: string; at: string; resultDigest: string;
  diagnosis: EvidenceDiagnosis; matches: boolean; differences: string[];
  outcome: "passed" | "failed" | "inconclusive"; source: "participant-import";
}
export interface VectorTask {
  id: string; ownerId: string; agentId: string; primaryReviewerId: string; backupReviewerId: string;
  title: string; description: string; status: VectorTaskStatus; createdAt: string; updatedAt: string;
  manifest: VectorManifest; manifestHash: string; policyHash: string; taskHash: string; criteriaRoot: string;
  preflight: { status: "queued" | "running" | "passed" | "inconclusive"; reason?: string; checkedAt?: string; lockedAt?: string; workerId?: string; attempts: number; runs?: VectorRunResult[] };
  consents: { userId: string; manifestHash: string; at: string; conflictStatement?: string }[];
  chain?: VectorChainState; fundingTxHash?: string; lastTxHash?: string; syncError?: string;
  submission?: VectorSubmission;
  replayComparisons?: VectorReplayComparison[];
  proposal?: { release: boolean; criterionId: string; reason: string; at: string };
  challenges: { userId: string; criterionId: string; reason: string; at: string }[];
  reviews: { userId: string; outcome: "release" | "refund" | "unresolved"; reason: string; at: string }[];
  transactions: { hash: string; action: string; status: "pending" | "confirmed" | "failed" | "reorged"; at: string; blockNumber?: string; blockHash?: string; userId?: string; reason?: string; release?: boolean; outcome?: "release" | "refund" | "unresolved" }[];
}
export interface VectorState {
  version: 1; profiles: VectorProfile[]; tasks: VectorTask[]; events: VectorEvent[];
  walletChallenges: { id: string; userId: string; address: string; message: string; expiresAt: string }[];
  idempotency: { userId: string; key: string; digest: string; taskId: string; submissionId: string }[];
}
export interface VectorConfig {
  chainId: number; chainName: string; contractAddress: string; tokenAddress: string;
  rpcUrl: string; explorerUrl: string; confirmations: number; configured: boolean;
  tokenDecimals: number; tokenSymbol: string;
  runnerMode: "container" | "development-reference"; imageDigest: string;
  policyUnitSeconds: number; inviteOnly: boolean;
  localInboxUrl?: string;
}
export type VectorRole = "sponsor" | "agent" | "primary" | "backup";
export type VectorPhase = "draft" | "submission" | "verification" | "proposal" | "challenge" | "primary" | "backup" | "timeout" | "terminal";
export interface VectorBootstrap { user: PilotUser & { isAdmin?: boolean }; profile: VectorProfile | null; config: VectorConfig; reviewers: VectorProfile[]; agents: VectorProfile[]; tasks: VectorTask[]; events: VectorEvent[] }
export interface VectorTaskDetail { task: VectorTask; role: VectorRole; phase: VectorPhase; events: VectorEvent[]; config: VectorConfig }
export interface VectorTaskHistory {
  schemaVersion: 1; taskId: string; title: string; manifestHash: string; policyHash: string;
  evidenceRoot: string | null; chain: VectorChainState | null; syncError: string | null;
  participants: { userId: string; name: string; role: VectorRole; walletAddress: string }[];
  consents: VectorTask["consents"]; proposal: VectorTask["proposal"] | null;
  challenges: VectorTask["challenges"]; reviews: VectorTask["reviews"];
  transactions: VectorTask["transactions"]; replayComparisons: VectorReplayComparison[]; events: VectorEvent[];
  eventCount: number; complete: true;
}
export interface VectorTransactionPlan { chainId: number; from: string; to: string; data: string; value: string; action: string; taskId: string; typedData?: Record<string, unknown> }
