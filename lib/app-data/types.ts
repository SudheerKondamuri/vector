import type { AdapterId, ArtifactFormat } from "@/lib/verification/methods";
import type { AgreementDraft, DeliverableFormat, InputDescriptor } from "@/lib/competitive/types";
import type { ChangeSummary } from "@/lib/work/changes";
import type { Continuation, Material, WorkTerms } from "@/lib/work/records";
import type { SetupCheck, SetupOutcome } from "@/lib/work/setup";
import type { Lifecycle, Phase, ReviewStage } from "@/lib/competitive/lifecycle";
import type { MarketplaceScope } from "@/lib/marketplace-access";
import type { PilotUser } from "@/lib/pilot-types";

export type {
  AdapterId,
  ArtifactFormat,
  AgreementDraft,
  DeliverableFormat,
  InputDescriptor,
  Material,
  WorkTerms,
  SetupCheck,
  SetupOutcome,
  Lifecycle,
  Phase,
  ReviewStage,
  MarketplaceScope,
  PilotUser,
};

export interface TokenDisplayConfig {
  symbol: string;
  decimals: number;
}

export interface RewardDisplay {
  atomic: string;
  display: string;
  symbol: string;
  decimals: number;
}

export interface CommittedPolicies {
  set: string;
  provisional: boolean;
  /** `lane` and `recoveryHours` from policy set @3. */
  settlement: { id: string; summary: string; lane?: "objective" | "judgment"; recoveryHours?: number;
    /** From policy set @4: who signs an outcome that nobody else settled, and whether there are reviewers. */
    attestor?: string | null; reviewed?: boolean; silenceAccepts?: boolean; release?: boolean; proposalHours?: number };
  fallback: { id: string; availableAt: string; summary: string; limitations: string[] };
  /** From policy set @3: unresolved results block only when they could change the outcome. */
  selection?: { id: string; unresolvedRefund: boolean; summary: string };
  correction: {
    id: string;
    maxCorrectionsPerSubmission: number;
    bases: ("replay-mismatch" | "environment-defect" | "adapter-defect" | "infrastructure-defect")[];
    summary: string;
  };
  participation: {
    id: string;
    maxReservationsPerAccount: number | null;
    cooldownSeconds: number;
    /** Committed reservation length (from per-task-reservation-terms@2 on); absent for agreements under the legacy policy (30 minutes). */
    reservationSeconds?: number;
    /** How people take part, and the longest one reservation can last by extending it (null: not at all). Both from per-task-participation-terms@3 on. */
    mode?: ParticipationMode;
    maxHoldSeconds?: number | null;
    /** How often a participant may submit (from per-task-participation-terms@3 on); absent means once. */
    maxRevisions?: number;
    summary: string;
  };
}

/** Several at once, whoever comes first (one at a time), or whom the sponsor chooses from proposals (one at a time). */
export type ParticipationMode = "open" | "claim" | "assigned";

export interface AdapterCapability {
  id: AdapterId;
  name: string;
  version: string;
  title: string;
  description: string;
  configHelp: string;
  available: boolean;
  unavailableReason?: string;
  limits: { maxArtifactBytes: number; timeoutMs: number };
  capabilities: {
    category: "human" | "integrity" | "structured-data" | "document" | "metric" | "software";
    formats: ArtifactFormat[];
    verdict: boolean;
    metric: string | null;
    usesInputs: boolean;
    executesSubmission: boolean;
    deterministic: boolean;
  };
}

export interface DiscoveryCriterion {
  id: string;
  description: string;
  deliverable: string;
  method: AdapterId;
  config?: unknown;
}

/** Discovery search parameters, validated by the server (unknown values are refused with 400). */
export interface DiscoveryQuery {
  q?: string;
  mode?: "automatic" | "sponsor-reviewed" | "hybrid";
  selection?: "sponsor-choice" | "first-valid" | "best-measured";
  participation?: ParticipationMode;
  open?: boolean;
  /** One or more deliverable formats, with commas between them. */
  format?: string;
  minRewardAtomic?: string;
  sort?: "newest" | "reward" | "deadline" | "places";
  limit?: number;
  cursor?: string;
}

/** How the original repository did in the checks before the agreement was committed. */
export interface OriginalResult { criterion: string; status: "passed" | "failed"; score?: number }

/** Other tasks of the sponsor whose reward was in escrow: paid to a winner, returned because nothing qualified, returned because nobody settled in time. */
export interface SponsorRecord { funded: number; paid: number; returned: number; unsettled: number }

export interface DiscoveryTask {
  setupCheck?: { finishedAt: string; results: OriginalResult[] } | null;
  /** Materials that are accepted work of an earlier task. */
  continues?: { name: string }[] | null;
  id: string;
  title: string;
  objective: string;
  scope: string;
  deliverables: { name: string; format: DeliverableFormat }[];
  criteria: DiscoveryCriterion[];
  selection: {
    method: "sponsor-choice" | "first-valid" | "best-measured";
    rules?: string;
    metric?: string;
    direction?: "min" | "max";
  };
  capacity: number;
  availableSlots: number;
  submissionDeadline: string;
  rewardAtomic: string;
  reward: RewardDisplay;
  schedule: { stage: ReviewStage; endsAt: string }[];
  mode: "automatic" | "sponsor-reviewed" | "hybrid";
  chainId: number;
  tokenAddress: string;
  manifestHash: string;
  /** `unfunded` and `settled` are only shown to people of the agreement. */
  status: "unfunded" | "funded" | "settled";
  /** What became of the sponsor's other funded tasks on this platform. Only in the view of one task. */
  sponsorRecord?: SponsorRecord;
  policies: CommittedPolicies | null;
  sponsorName?: string;
  /** How the work is done, as the sponsor states it. Null for agreements made before manifest schema 5. */
  work?: WorkTerms | null;
  /** What the work starts from; null when the sponsor shows it only to participants and the caller is not one. */
  /** Without an account only names, sizes and the number of files are sent. */
  materials?: Material[] | null;
  /** What anyone can know about the materials before reserving. */
  feasibility?: { count: number; sizeBytes: number; hiddenChecks: number; repository?: { fileCount: number; contentBytes: number; types: { type: string; files: number; bytes: number }[] } | null };
  inputs?: InputDescriptor[];
  /** The caller's relation to the task, derived by the server. */
  role?: TaskRole | null;
}

/** What this deployment allows without an account, and what creating one takes. */
export interface AccessTerms { browsing: boolean; signUp: "open" | "invitation" }

export type TaskRole = "sponsor" | "reviewer" | "participant";

/** The chain that holds the rewards, as a browser wallet needs to know it. `rpcUrl` is null if the deployment does not say. */
export interface WalletNetwork {
  chainId: number;
  name: string;
  rpcUrl: string | null;
  explorer: string | null;
  token: { address: string; symbol: string; decimals: number };
  /** Where test funds come from. */
  funds: string;
}

/** The wallet of the account. `agreements` counts the running ones that use an address. */
export interface WalletStatus {
  address: string | null;
  agreements: number;
  network: WalletNetwork | null;
  /** A new wallet that does not count before `effectiveAt`. */
  change: { address: string; requestedAt: string; effectiveAt: string } | null;
  former: { address: string; until: string; agreements: number }[];
}
/** A new wallet that has signed, with the text that the old one can sign too. */
export interface SignedWallet { address: string; message: string; signature: string }

/** Whether the caller may reserve now, computed by the server with the rules the reserve endpoint enforces. */
export interface ReservationEligibility {
  role: TaskRole;
  canReserve: boolean;
  reason: "sponsor" | "reviewer" | "submitted" | "reserved" | "closed" | "wallet-required" | "wallet-changing" | "full" | "assigned-by-sponsor" | "reservation-limit" | "reservation-cooldown" | "sign-in" | null;
  message: string | null;
  retryAfter?: number;
}

/** What a participant has in a task: the latest of up to `maxRevisions` submissions. */
export interface Entry {
  submissionId: string;
  revision: number;
  maxRevisions: number;
  canRevise: boolean;
  reason: "last-revision" | "still-checking" | "already-valid" | "passed-on" | "closed" | null;
  message: string;
}

export interface ChangeRequest { message: string; criteria: string[]; createdAt: string }
export interface Revision { id: string; revision: number; createdAt: string; changeRequest: ChangeRequest | null }

export interface Proposal { id: string; message: string; state: "open" | "withdrawn" | "declined" | "accepted"; reply: string | null; createdAt: string; closedAt: string | null }
/** As the sponsor sees it. `record` counts what this platform has recorded about the author. */
export interface ReceivedProposal extends Proposal {
  participant: string;
  reservation: "active" | "consumed" | "released" | "expired" | null;
  holdsUntil: string | null;
  record: WorkRecord;
}
export interface WorkRecord { submitted: number; won: number; lapsed: number }
export interface ParticipantActions { extend?: { allowed: boolean; reason: string | null; until?: string }; propose?: { allowed: boolean; reason: string | null } }
/** One task as a participant sees it. */
export interface TaskDetail { task: DiscoveryTask; lifecycle: Lifecycle; reservation: ReservationRecord | null; eligibility: ReservationEligibility; entry?: Entry; proposal?: Proposal; actions: ParticipantActions }
/** The caller's latest proposal for a task, in their own list. */
export interface SentProposal { taskId: string; title: string; manifestHash: string; state: Proposal["state"]; reply: string | null; createdAt: string; lifecycle: ParticipationEntry["lifecycle"] }

export interface ReservationRecord {
  id: string;
  taskId: string;
  payoutAddress: string;
  createdAt: string;
  expiresAt: string;
  state: "active" | "consumed" | "released" | "expired";
}

export interface ParticipationEntry extends ReservationRecord {
  title: string;
  manifestHash: string;
  submissionId: string | null;
  revision: number | null;
  /** The sponsor asked for changes to the latest submission. */
  changesRequested: boolean;
  verification: "queued" | "running" | "complete" | "unresolved" | null;
  escalated: boolean | null;
  outcome: "won" | "not-selected" | null;
  /** The credential whose agent took the place or delivered; null when the account's owner did it in a browser. */
  agent: string | null;
  lifecycle: Lifecycle & { reward?: RewardDisplay | null };
}

/** Work that was accepted and paid for, for the sponsor who received it or the participant who delivered it. */
export interface AcceptedWork {
  taskId: string;
  title: string;
  manifestHash: string;
  role: "sponsor" | "participant";
  submissionId: string;
  participant: string | null;
  recordedAt: string;
  transactionHash: string;
  reward: RewardDisplay;
  deliverables: { name: string; format: DeliverableFormat; sha256: string; sizeBytes: number; change: { added: number; modified: number; deleted: number; resultTree: string } | null }[];
  followUps: { taskId: string; title: string }[];
}

/** A transaction that Vector recorded for an agreement of the account. */
export interface MoneyEntry {
  taskId: string;
  title: string;
  manifestHash: string;
  role: TaskRole;
  event: string;
  transactionHash: string;
  blockNumber: string;
  chainId: number;
  recordedAt: string;
  reward: RewardDisplay;
}

export interface SponsoredTaskSummary {
  id: string;
  state: "draft" | "committed" | "abandoned";
  title: string | null;
  /** Null while the agreement is a draft. */
  manifestHash: string | null;
  createdAt: string;
  submissions: number;
  /** Proposals that the sponsor can choose from now. */
  proposals: number;
  lifecycle: Lifecycle & { reward: RewardDisplay | null };
  actions: {
    edit: boolean;
    commit: boolean;
    fund: boolean;
    abandon: boolean;
    review: boolean;
    submissions: boolean;
  };
}

export interface SponsoredTaskDetail {
  id: string;
  revision: number;
  state: "draft" | "committed" | "abandoned";
  draft: AgreementDraft;
  createdAt: string;
  manifestHash: string | null;
  committedAt: string | null;
  inputs: InputDescriptor[];
  materials: Material[];
  continues?: Continuation | null;
  lifecycle: Lifecycle & { reward: RewardDisplay | null };
  actions: SponsoredTaskSummary["actions"];
  policies?: CommittedPolicies | null;
  /** For a committed agreement: when the primary and backup reviewers accepted (null until they do). */
  reviewerAcceptance?: { primary: string | null; backup: string | null } | null;
  /** Reviewers who declined and have not accepted since. */
  reviewerRefusals?: { primary: Refusal | null; backup: Refusal | null } | null;
}
export interface Refusal { at: string; reason: string | null }

export interface ReviewerOption {
  id: string;
  name: string;
  /** Whether the reviewer has linked a wallet; acceptance of an appointment requires one. */
  walletLinked: boolean;
}

export interface ReviewerAppointment {
  id: string;
  title: string;
  manifestHash: string;
  accepted: boolean;
  declined: boolean;
  role: "primary" | "backup";
  lifecycle: Lifecycle & { reward?: RewardDisplay | null };
}

/** What a sponsor asks of a reviewer, and what the reviewer answered. The task itself comes with `getDiscoveryTask`. */
export interface Appointment {
  role: "primary" | "backup";
  answer: { state: "pending" | "accepted" | "declined"; at: string | null; reason: string | null };
  sponsorName: string;
  wallet: string | null;
  accept: { allowed: boolean; message: string | null };
  manifestHash: string;
}

export interface FundingTransactionStep {
  to: string;
  data: string;
  value?: string;
}

export interface FundingPlanResponse {
  escrowKey: string;
  chainId: number;
  from: string;
  approval: FundingTransactionStep | null;
  funding: FundingTransactionStep;
}

export interface FundingStatusView {
  status: "awaiting-funding" | "awaiting-confirmation" | "confirmed" | "paid" | "refunded" | "timeout-refunded" | "unresolved-refunded";
  escrowKey?: string;
  enabled: boolean;
  chainId: number;
  label: string | null;
  txHash?: string | null;
}

export type CriterionOutcomeStatus =
  | "passed"
  | "failed"
  | "inconclusive"
  | "execution-error"
  | "pending-human-review"
  | "not-evaluated"
  | "re-executing"
  | "unresolved";

export interface CriterionOutcomeView {
  criterion: string;
  status: CriterionOutcomeStatus;
  metric?: number;
  /** `silence`: the sponsor did not decide in time, and the agreement then counts the work as accepted. */
  source?: "automated" | "sponsor" | "reviewer" | "silence" | null;
  supersedes?: { source: "sponsor"; outcome: string };
  escalated?: boolean;
}

export interface CandidateView {
  id: string;
  operatorLabel?: string;
  at: string;
  /** Absent for a first submission. */
  revision?: number;
  eligibility: "eligible" | "ineligible" | "pending";
  metric?: number;
  outcomes: CriterionOutcomeView[];
}

export interface OutcomeSnapshot {
  winner: string | null;
  status: string;
  candidates: CandidateView[];
}

export interface DisputeRecord {
  id: string;
  kind: "rejection" | "eligibility" | "selection";
  upholdable?: boolean;
  submissionId: string;
  criterion: string | null;
  targetSubmissionId: string | null;
  targetCriterion: string | null;
  reason: string;
  at: string;
  counterargument: string | null;
  outcome: "upheld" | "dismissed" | null;
  /** Nobody ruled in time, so the contested result stands. */
  lapsed?: boolean;
  ruling: string | null;
  ruledAt: string | null;
}

/** Why a reviewer sets evidence aside. */
export type CorrectionBasis = "replay-mismatch" | "environment-defect" | "adapter-defect" | "infrastructure-defect";

export interface VerificationCorrection {
  id: string;
  submissionId: string;
  sequence: number;
  invalidatedEvidence: string | null;
  disposition: "re-execute" | "unrecoverable";
  /** `contested-result`: without reviewers, a contested check is repeated once by the rules. */
  basis: CorrectionBasis | "contested-result";
  reason: string;
  actorId: string;
  disputeId: string | null;
  createdAt: string;
}

export interface AuditDecision {
  kind: string;
  actorId: string | null;
  actorLabel?: string;
  at: string;
  subject: string;
  outcome: string | null;
  reason: string | null;
}

export interface ReviewView {
  title: string;
  stage: ReviewStage;
  chainStatus: number;
  chainTime: string;
  schedule: { stage: ReviewStage; endsAt: string }[];
  /** Whether the agreement has reviewers. */
  reviewed: boolean;
  /** Set when reviewers got more time because an announced outcome was cancelled. */
  reviewersActUntil?: string;
  role: "participant" | "sponsor" | "reviewer";
  manifestHash: string;
  activeReviewer: boolean;
  /** Committed lane (@3); null for earlier agreements, which settle like the judgment lane without a recovery period. */
  lane?: "objective" | "judgment" | null;
  /** True during the recovery period (escrow generation 3). */
  recovery?: boolean;
  ownSubmission: string | null;
  /** Nobody chose a winner that stands, and an eligible submission exists. */
  choosing: boolean;
  /** The caller is the sponsor of a task that takes proposals. */
  choosesParticipant: boolean;
  maxRevisions: number;
  /** Every submission of a participant, by the ID of the latest. Empty when a participant submits once. */
  revisions: Record<string, Revision[]>;
  candidates: CandidateView[];
  /** The results of a measured competition, best first. Participants see them without names once submissions are closed. */
  standings: { result: number; own: boolean; id?: string }[] | null;
  /** For participants whose work is not ahead: why another submission is, in the words of those who decided. */
  leading: { submissionId: string; chosen: { by: "sponsor" | "reviewer"; reason: string } | null; decisions: { criterion: string; by: "sponsor" | "reviewer" | "silence" | null; reason: string | null }[] } | null;
  /** What each participant delivered, by the ID of the latest submission. */
  deliveries: Record<string, { name: string; format: DeliverableFormat; sizeBytes: number; change: { added: number; modified: number; deleted: number } | null }[]>;
  actions: {
    requestChanges: boolean;
    assess: boolean;
    nominate: boolean;
    counter: boolean;
    challenge: boolean;
    rule: boolean;
    assessIndependently: boolean;
    finalize: boolean;
    sign: boolean;
    correct: boolean;
    release: boolean;
  };
  nomination: { id: string; reason: string; superseded: boolean; supersededBy: string | null } | null;
  selection: {
    method: "sponsor-choice" | "first-valid" | "best-measured";
    rules?: string;
    metric?: string;
    direction?: "min" | "max";
  };
  criteria: DiscoveryCriterion[];
  provisional: OutcomeSnapshot | null;
  provisionalRecorded: boolean;
  current: OutcomeSnapshot | null;
  resolution: OutcomeSnapshot | null;
  resolutionHash: string | null;
  disputes: DisputeRecord[];
  audit?: { decisions: AuditDecision[] };
  corrections: VerificationCorrection[];
  policies: Pick<CommittedPolicies, "settlement" | "fallback" | "selection" | "correction"> | null;
}

export interface VerificationAttempt {
  attempt: number;
  round: number;
  outcome: string;
  errorCode: string | null;
  diagnostic: string | null;
  startedAt: string;
  finishedAt: string | null;
  evidenceHash: string | null;
  current: boolean;
  invalidated?: boolean;
}

/** One run of the automatic checks, as its fingerprint covers it. The oldest ones do not name the evaluator. */
export interface EvidenceReceipt {
  status: string;
  attempt: number;
  round?: number;
  evidenceHash: string;
  bundleHash?: string;
  manifestHash?: string;
  evaluator?: { id: string; version: string; digest: string };
  /** `isolation` is missing when no submitted program ran. */
  environment?: { runtime?: string; boundary?: string; isolation?: "container" | "microvm" };
  hiddenMaterials?: { name: string }[];
  limitations?: string[];
  logs?: string[];
  results: {
    criterion: string;
    method?: AdapterId;
    status: CriterionOutcomeStatus;
    summary?: string;
    metric?: number;
    details?: Record<string, unknown>;
  }[];
}

export interface SubmissionEvidenceView {
  /** Full results of checks that use hidden files. Only the sponsor and the reviewers receive it. */
  restricted?: { attempt: number; logs?: string[] }[];
  submission: { id: string; taskId: string; revision: number; createdAt: string; operatorLabel?: string };
  /** Set once the participant has replaced this submission. */
  supersededBy: string | null;
  /** Which of your own agents delivered it, by the name of its credential. */
  agent?: string;
  changeRequest: ChangeRequest | null;
  manifestHash: string;
  artifacts: { name: string; format: DeliverableFormat; sha256: string; sizeBytes?: number;
    /** Present for repository changes. */
    change?: ChangeSummary;
    /** Where the participant says the work came from. */
    source?: { pullRequest?: string; commit?: string } }[];
  /** For repository changes: the commit that the sponsor says participants got. */
  startedFrom?: string;
  job: { status: string };
  verification: {
    status: "queued" | "running" | "complete" | "unresolved";
    currentEvidence: string | null;
    escalated: boolean;
    round: number;
    maxRounds: number;
    roundAttempts: number;
    maxRoundAttempts: number;
    nextAttemptAt: string | null;
    lastError: string | null;
    guidance: string | null;
    retriesRemaining: number | null;
    attempts: VerificationAttempt[];
    retries: { round: number; actorId: string; reason: string; at: string }[];
    corrections?: {
      sequence: number;
      disposition: VerificationCorrection["disposition"];
      basis: VerificationCorrection["basis"];
      reason: string;
      evidenceHash: string | null;
      createdAt: string;
    }[];
    unrecoverable?: boolean;
  } | null;
  assessments: { criterion: string; outcome: "passed" | "failed"; reason: string; at?: string }[];
  reviewerAssessments: { criterion: string; outcome: "passed" | "failed"; reason: string; at?: string }[];
  receipts: EvidenceReceipt[];
}

export interface SettlementTransaction {
  to: string;
  data: string;
}

/** Where an outcome that stands without anybody responding is on its way to being executed (policy set @4). */
export interface StandingSettlement {
  lane: "objective" | "judgment";
  attestor: string | null;
  reviewed: boolean;
  proposer: { role: "attestor" | "sponsor"; address: string } | null;
  attestorWithdrawn: boolean;
  signed: boolean;
  /**
   * `matches` is false when the outcome announced on chain is not the recorded one. `recordsLost` is set if that may only be so because
   * the server was restored from a backup, with what the announcement says as far as it has been read.
   */
  announced: { readyAt: string; executable: boolean; matches: boolean; recordsLost: { decision: "pay" | "refund" | "unresolved-refund" | null; recipient: string | null } | null } | null;
  releaseRequested: boolean;
  releaseAgreed: boolean;
  sponsorCanAnnounce: boolean;
  /** What anybody can send now. */
  transactions: Partial<Record<StandingTransaction, SettlementTransaction>>;
}
export type StandingTransaction = "announce" | "execute" | "release" | "withdrawAttestor";

export interface SettlementView {
  status:
    | "awaiting-confirmation"
    | "confirmed"
    | "awaiting-reconciliation"
    | "paid"
    | "refunded"
    | "unresolved-refunded"
    | "timeout-refunded"
    | "unrecognized-chain-record";
  reward: RewardDisplay;
  /** Where the reward is, in one sentence. `until` is when that changes by itself. */
  progress: { state: "unconfirmed" | "held" | "undecided" | "unsigned" | "signed" | "announced" | "contradicted" | "release-requested" | "ready" | "refundable" | "settled" | "unread"; text: string; until?: string };
  /** The one transaction that moves the money on from here, or null. */
  next: { action: "withdraw-attestor" | "settle" | "release" | "execute" | "announce" | "timeout-refund"; transaction: { to: string; data: string } } | null;
  resolutionHash: string | null;
  events: { txHash: string; event: string; blockNumber: string; observedAt?: string }[];
  /** Every escrow event that Vector has read, in order. */
  history: { txHash: string; event: string; blockNumber: string; logIndex: number; observedAt: string }[];
  confirmations: number;
  chainId: number;
  policy: string;
  lane?: "objective" | "judgment" | null;
  authorization: {
    stage: "primary" | "backup";
    reviewerId: string;
    signer: string;
    validUntil: string;
    transaction: SettlementTransaction;
  } | null;
  authorizations: {
    stage: "primary" | "backup";
    reviewerId: string;
    signer: string;
    resolutionDigest?: string;
    validUntil: string;
    recordedAt: string;
  }[];
  fallback: {
    policy: string;
    availableAt: string;
    available: boolean;
    recipient?: string;
    transaction?: SettlementTransaction;
  };
  /** Null for agreements before policy set @4. */
  standing: StandingSettlement | null;
  reconciliation?: {
    scannedThrough: string;
    complete: boolean;
    lastError: string | null;
    updatedAt: string;
  } | null;
}

/** Something that waits for this account, as the server computes it. */
export interface InboxItem {
  taskId: string;
  title: string;
  role: TaskRole;
  action: string;
  label: string;
  text: string;
  due: string | null;
  /** False for something this account may do, but that nobody waits for. */
  expected: boolean;
  submissionId?: string;
  reward: RewardDisplay | null;
}
/**
 * What the picture of one agreement needs (course.ts): its requirements, its places, and how everybody stands. The server tells a viewer
 * in it what the review of the agreement tells them, in short.
 */
export interface AgreementLine {
  taskId: string;
  deliverables: { name: string; format: string }[];
  selection: { method: string; direction?: string };
  capacity: number;
  availableSlots: number;
  criteria: { id: string; method: string; description: string }[];
  /** What becomes of a delivery that the sponsor does not judge in time, and whether an objection that nobody rules on lapses. */
  rules: { silence: "accepted" | "open" | "reviewer"; lapses: boolean };
  /** The viewer holds a place and has not delivered yet. */
  place: { until: string } | null;
  /** Who offers to do an assigned task and waits for an answer: everybody for the sponsor, one's own offer for a participant. */
  proposals: { id: string; participant: string; own: boolean }[];
  review: {
    stage: ReviewStage; ownSubmission: string | null; criteria: { id: string; method: string }[];
    candidates: { id: string; at: string; eligibility: CandidateView["eligibility"]; metric?: number; outcomes: { criterion: string; status: CriterionOutcomeStatus }[] }[];
    revisions: Record<string, { id: string; createdAt: string }[]>;
    nomination: { id: string; superseded: boolean } | null; current: { winner: string | null } | null; resolution: { winner: string | null } | null;
    disputes: { submissionId: string; criterion: string | null; outcome: string | null; lapsed: boolean }[];
  } | null;
}
export interface Inbox {
  items: InboxItem[];
  /** Only when they were asked for. */
  lines?: AgreementLine[];
  incomplete: boolean;
  /** Set for two weeks after the server was restored from a backup: what was recorded in this time is missing. */
  restored: { from: string; until: string; text: string } | null;
}

/** One part of the deployment, for administrators (lib/competitive/operations.ts). `off`: not set up, or not known. */
export interface OperationPart {
  name: string;
  state: "ok" | "attention" | "off";
  text: string;
  at?: string;
  todo?: string;
  commands?: string[];
  tasks?: { id: string; note?: string }[];
}

export interface NotificationItem {
  id: string;
  taskId: string;
  taskTitle: string | null;
  kind: string;
  message: string;
  detail: Record<string, unknown> | null;
  createdAt: string;
  readAt: string | null;
}

export interface ApiCredentialRecord {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string | null;
  scopes: MarketplaceScope[];
  revokedAt?: string | null;
}

export interface ReviewerGrantRecord {
  userId: string;
  email?: string;
  grantedBy: string;
  grantedAt: string;
  revokedBy?: string;
  revokedAt?: string;
}

export interface UnifiedWorkspaceTask {
  taskId: string;
  title: string;
  roles: ("sponsor" | "participant" | "reviewer")[];
  phase: Phase;
  phaseLabel: string;
  terminal: boolean;
  rewardDisplay: string;
  nextDeadline: string | null;
  submissionsCount: number | null;
  href: string;
  state?: "draft" | "committed" | "abandoned";
  outcome?: "won" | "not-selected" | null;
  /** Which of the account's agents takes part. */
  agent?: string | null;
  verificationStatus?: string | null;
  appointmentAccepted?: boolean;
  reviewerRole?: "primary" | "backup";
}

export interface ServiceIssue {
  status: number;
  message: string;
  retryAfter?: number;
  fields?: Record<string, string>;
}
