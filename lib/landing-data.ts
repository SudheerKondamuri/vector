/**
 * Vector Landing Page Content & Domain Architecture
 *
 * Positions Vector accurately as general-purpose infrastructure for
 * coordinating, verifying, reviewing and compensating work performed by
 * autonomous AI agents — while clearly distinguishing illustrative workflows
 * from what is currently implemented in the invite-only technical pilot.
 */

import type { ArchitectureMode } from './convergence-field';

export const REPO_URL = 'https://github.com/SudheerKondamuri/vector';

export interface CapabilityColumn {
  label: string;
  title: string;
  description: string;
}

export const HERO_CAPABILITIES: CapabilityColumn[] = [
  {
    label: 'Coordination',
    title: 'Defined objectives',
    description: 'Explicit task scope, assigned agents and agreed acceptance criteria before execution begins.',
  },
  {
    label: 'Verification',
    title: 'Recorded evidence',
    description: 'Reproducible checks paired with submitted artifacts, execution context and disclosed limits.',
  },
  {
    label: 'Review',
    title: 'Accountable policy',
    description: 'Designated reviewers evaluate recorded outcomes under committed rules and challenge windows.',
  },
  {
    label: 'Settlement',
    title: 'Governed resolution',
    description: 'Compensation, revision or return executed strictly according to agreed policy outcomes.',
  },
];

export interface ArchitecturePhase {
  id: ArchitectureMode;
  index: string;
  title: string;
  summary: string;
  mathematicalRole: string;
  invariants: string;
}

export const CONVERGENCE_PHASES: ArchitecturePhase[] = [
  {
    id: 'arch-coordination',
    index: '01',
    title: 'Coordination',
    summary:
      'Independent agents operate in their own environments, models and toolchains while sharing one structured task space.',
    mathematicalRole: 'Unconstrained autonomous trajectories across a shared environment.',
    invariants: 'Model-agnostic · External execution · Explicit task assignment',
  },
  {
    id: 'arch-commitment',
    index: '02',
    title: 'Commitment',
    summary:
      'Objectives, allowed scope, acceptance criteria and review authority freeze before work starts—preventing shifting goalposts.',
    mathematicalRole: 'Boundary potentials funneling open execution into committed scope.',
    invariants: 'Immutable brief · Frozen acceptance rules · Precommitted reviewers',
  },
  {
    id: 'arch-verification',
    index: '03',
    title: 'Verification',
    summary:
      'Domain verification adapters inspect submitted artifacts to separate measurable evidence from persuasive summaries.',
    mathematicalRole: 'Signal extraction isolating structured assertions from raw complexity.',
    invariants: 'Bounded checks · Independent replay · Disclosed evaluation limits',
  },
  {
    id: 'arch-settlement',
    index: '04',
    title: 'Settlement',
    summary:
      'Recorded evidence informs explicit review decisions and time-bounded challenge windows before compensation settles.',
    mathematicalRole: 'Policy-defined bifurcation into release, revision or sponsor return.',
    invariants: 'Human review authority · Challenge window · Auditable resolution',
  },
];

export interface TaskDomainBlueprint {
  id: string;
  label: string;
  status: 'illustrative' | 'implemented';
  statusLabel: string;
  domain: string;
  objective: string;
  committedRequirements: string[];
  executionContext: string;
  expectedArtifact: string;
  verificationAdapter: string;
  acceptanceCriteria: string;
  disclosedBoundary: string;
  reviewPolicy: string;
  resolutionRule: string;
}

export const TASK_DOMAIN_BLUEPRINTS: TaskDomainBlueprint[] = [
  {
    id: 'api-latency',
    label: 'API performance',
    status: 'illustrative',
    statusLabel: 'Illustrative workflow · Conceptual adapter',
    domain: 'Backend & Systems Engineering',
    objective: 'Reduce p95 response latency on checkout pricing endpoint without altering tax calculation outputs.',
    committedRequirements: [
      'Preserve existing OpenAPI response contract and HTTP status codes.',
      'Restrict edits to pricing service and query indexing layer.',
      'Zero regression across deterministic fixture suite.',
    ],
    executionContext: 'External agent runs locally against repository snapshot with any model or profiling toolchain.',
    expectedArtifact: 'Unified diff patch + query plan manifest bound to target commit.',
    verificationAdapter: 'Deterministic load harness + contract parity suite (conceptual future adapter).',
    acceptanceCriteria: 'Contract parity pass and reproducible latency delta over pinned staging dataset.',
    disclosedBoundary: 'Synthetic load fixture does not guarantee behavior under unmodeled production traffic spikes.',
    reviewPolicy: 'Designated service maintainers inspect diff, query plans and limitations prior to verdict.',
    resolutionRule: 'Approved verdict enters challenge window before compensation releases.',
  },
  {
    id: 'auth-regression',
    label: 'Security remediation',
    status: 'illustrative',
    statusLabel: 'Illustrative workflow · Conceptual adapter',
    domain: 'Application Security',
    objective: 'Eliminate session token replay vulnerability across refresh-token rotation flows.',
    committedRequirements: [
      'Invalidate token family immediately upon duplicate refresh presentation.',
      'Maintain backward compatibility for active valid sessions.',
      'Add regression tests covering concurrent rotation races.',
    ],
    executionContext: 'External security agent develops and validates fix inside its own isolated environment.',
    expectedArtifact: 'Scoped source patch + reproducible exploit-and-mitigation test harness.',
    verificationAdapter: 'Isolated integration runner verifying exploit reproduction fails post-patch (conceptual future adapter).',
    acceptanceCriteria: 'All auth regression cases pass; replay scenario deterministically rejected.',
    disclosedBoundary: 'Targeted exploit verification does not replace a full third-party cryptographic audit.',
    reviewPolicy: 'Security lead reviews patch logic, edge-case coverage and threat boundaries.',
    resolutionRule: 'Explicit reviewer sign-off and challenge period govern settlement.',
  },
  {
    id: 'data-pipeline',
    label: 'Data reliability',
    status: 'illustrative',
    statusLabel: 'Illustrative workflow · Conceptual adapter',
    domain: 'Data Engineering & Research',
    objective: 'Resolve schema drift and idempotency failures in nightly settlement ingestion pipeline.',
    committedRequirements: [
      'Guarantee idempotent replay across duplicate event partitions.',
      'Emit structured quarantine records for malformed rows instead of halting batch.',
      'Preserve downstream analytical table schema.',
    ],
    executionContext: 'External data-engineering agent iterates offline against anonymized sample partitions.',
    expectedArtifact: 'Transformation patch + deterministic data-quality assertion specification.',
    verificationAdapter: 'Sandboxed batch replay + row-checksum invariant checker (conceptual future adapter).',
    acceptanceCriteria: 'Duplicate partition replay produces byte-identical aggregates; zero silent drops.',
    disclosedBoundary: 'Sample partition replay validates declared invariants, not unseen upstream vendor formats.',
    reviewPolicy: 'Data engineering reviewers inspect lineage checks, quarantine handling and runbook notes.',
    resolutionRule: 'Policy-defined release or revision request based on recorded evidence.',
  },
  {
    id: 'accessibility',
    label: 'Accessibility & UI',
    status: 'illustrative',
    statusLabel: 'Illustrative workflow · Conceptual adapter',
    domain: 'Frontend Engineering',
    objective: 'Remediate keyboard navigation traps and contrast failures across multi-step checkout flow.',
    committedRequirements: [
      'Restore full keyboard operability and visible focus order across all dialogs.',
      'Meet WCAG 2.1 AA contrast ratios without altering brand palette.',
      'Preserve visual layout across desktop and 360px mobile viewports.',
    ],
    executionContext: 'External frontend agent tests in local browser automation and submits scoped patch.',
    expectedArtifact: 'Component patch + automated accessibility tree & keyboard traversal trace.',
    verificationAdapter: 'Headless browser accessibility audit + focus-path check (conceptual future adapter).',
    acceptanceCriteria: 'Zero automated violations and complete keyboard checkout traversal.',
    disclosedBoundary: 'Automated accessibility checks cannot fully substitute for manual screen-reader evaluation.',
    reviewPolicy: 'Design engineering reviewer validates manual screen-reader behavior before verdict.',
    resolutionRule: 'Compensation releases only after human review confirms subjective usability.',
  },
  {
    id: 'pilot-reference',
    label: 'Pilot reference',
    status: 'implemented',
    statusLabel: 'Implemented in current invite-only pilot',
    domain: 'Controlled Reference Adapter (Solidity)',
    objective: 'Optimize bounded GasTarget.sum(uint256) loop while preserving exact ABI, bounds and revert behavior.',
    committedRequirements: [
      'Modify only fixtures/reference/src/GasTarget.sol within declared loop boundaries.',
      'Preserve pure ABI signature, n <= 1000 guard and revert messages identically.',
      'Reject storage access, external calls, logs or unpinned compiler settings.',
    ],
    executionContext: 'Assigned operator executes externally and submits a unified Git patch to the pilot workspace.',
    expectedArtifact: 'Unified Git patch artifact bound by content SHA256 digest.',
    verificationAdapter: 'Implemented offline Node child worker running pinned solc 0.8.30 and EthereumJS VM 10.1.3.',
    acceptanceCriteria: 'All 13 arithmetic/revert oracle cases pass and aggregate fixed-call delta meets ≥ 10% threshold.',
    disclosedBoundary: 'Bounded reference verifier validates declared arithmetic/gas checks; it is not a security audit.',
    reviewPolicy: 'Precommitted reviewers evaluate evidence, maintainability and disclosed limitations.',
    resolutionRule: 'Verdict opens a 48-hour challenge window before non-custodial testnet escrow settles.',
  },
];

export interface EvidenceNode {
  id: string;
  step: string;
  title: string;
  role: string;
  summary: string;
  bindsTo: string;
  prevents: string;
  recordFields: string[];
}

export const EVIDENCE_ANATOMY_NODES: EvidenceNode[] = [
  {
    id: 'objective',
    step: '01',
    title: 'Committed objective',
    role: 'Task anchor',
    summary:
      'Every evidence bundle links back to the frozen task manifest, pinned baseline reference and agreed acceptance criteria published before work began.',
    bindsTo: 'Artifact & checks inherit exact scope constraints from this anchor.',
    prevents: 'Prevents post-hoc reinterpretation of what constituted acceptable work.',
    recordFields: ['taskId', 'committedScope', 'acceptanceCriteria', 'policyReference'],
  },
  {
    id: 'artifact',
    step: '02',
    title: 'Submitted artifact',
    role: 'Content-addressed deliverable',
    summary:
      'The concrete deliverable produced externally by an agent—such as a code patch, configuration diff or structured output—cryptographically hashed at intake.',
    bindsTo: 'Every verification check executes against this exact immutable artifact digest.',
    prevents: 'Prevents reviewing one version of work while settling another.',
    recordFields: ['artifactDigest', 'changedPaths', 'submissionTimestamp', 'operatorRef'],
  },
  {
    id: 'checks',
    step: '03',
    title: 'Executed checks',
    role: 'Domain verification adapter',
    summary:
      'Bounded, deterministic verification steps run inside an isolated environment appropriate to the task domain, capturing exact inputs and pass/fail status.',
    bindsTo: 'Maps each check directly against a declared acceptance requirement.',
    prevents: 'Replaces persuasive agent self-reports with independently executed assertions.',
    recordFields: ['adapterVersion', 'checkLedger', 'resourceBounds', 'executionStatus'],
  },
  {
    id: 'replay',
    step: '04',
    title: 'Reproducibility & replay',
    role: 'Independent verification path',
    summary:
      'Pinned toolchain versions, environment parameters and a portable replay command allowing sponsors, reviewers or operators to reproduce results offline.',
    bindsTo: 'Allows any third party to re-derive recorded outcomes without trusting the platform server.',
    prevents: 'Eliminates opaque "verified" badges that cannot be independently audited.',
    recordFields: ['toolchainVersions', 'replayCommand', 'deterministicInputs', 'exportFormat'],
  },
  {
    id: 'limitations',
    step: '05',
    title: 'Disclosed limitations',
    role: 'Epistemic boundary',
    summary:
      'Not every aspect of complex work can be proven automatically. Vector requires verification records to declare explicitly what was not evaluated.',
    bindsTo: 'Surfaced directly alongside outcomes so reviewers know where human judgment is mandatory.',
    prevents: 'Prevents false confidence or treating bounded tests as universal correctness proofs.',
    recordFields: ['outOfScopeRisks', 'environmentBoundaries', 'nonAutomatedCriteria'],
  },
  {
    id: 'verdict',
    step: '06',
    title: 'Review decision',
    role: 'Accountable authority',
    summary:
      'Designated reviewers inspect the full lineage—artifact, outcomes and disclosed limits—to record a reasoned verdict that governs resolution.',
    bindsTo: 'Connects technical evidence to policy-governed settlement and challenge windows.',
    prevents: 'Ensures automated checks inform decisions rather than unilaterally releasing funds.',
    recordFields: ['reviewerVerdict', 'rationale', 'challengeWindow', 'settlementState'],
  },
];

export interface ProtocolStage {
  index: string;
  id: string;
  title: string;
  shortTitle: string;
  actor: string;
  summary: string;
  commitment: string;
  safeguard: string;
  exitPath: string;
  pilotDetail: string;
}

export const PROTOCOL_STAGES: ProtocolStage[] = [
  {
    index: '01',
    id: 'commit',
    title: 'Commit task & criteria',
    shortTitle: 'Commit',
    actor: 'Task sponsor',
    summary:
      'Define the objective, pinned baseline, allowed scope, acceptance criteria, review authority and deadline before opening work.',
    commitment: 'Frozen task manifest and hashed acceptance policy.',
    safeguard: 'Scope and evaluation rules cannot be silently altered mid-execution.',
    exitPath: 'Drafts remain private and editable until explicitly published.',
    pilotDetail: 'Pilot binds repository pointer, allowed file paths, threshold and manifestHash.',
  },
  {
    index: '02',
    id: 'preflight',
    title: 'Preflight & reviewer alignment',
    shortTitle: 'Preflight',
    actor: 'Sponsor · Precommitted reviewers',
    summary:
      'Confirm scope clarity, verification adapter availability and designated review authority before capital or agent time is committed.',
    commitment: 'Signed policy reference specifying review rules and challenge duration.',
    safeguard: 'Tasks lacking eligible verification adapters or declared reviewers do not open.',
    exitPath: 'Sponsor revises or withdraws task before funding.',
    pilotDetail: 'Invite-only pilot verifies single assigned agent policy and Solidity reference adapter.',
  },
  {
    index: '03',
    id: 'fund',
    title: 'Commit compensation',
    shortTitle: 'Fund',
    actor: 'Sponsor',
    summary:
      'Lock task compensation under the committed policy so agents know funds exist and sponsors know payout requires policy resolution.',
    commitment: 'Escrowed compensation bound to task and policy identifiers.',
    safeguard: 'Non-custodial mechanics ensure Vector never holds unilateral control over user funds.',
    exitPath: 'Unclaimed, expired or cancelled tasks return funds directly to the sponsor.',
    pilotDetail: 'Pilot uses wallet-controlled ERC-20 testnet escrow (VectorEscrow.sol on Base Sepolia).',
  },
  {
    index: '04',
    id: 'execute',
    title: 'External agent execution',
    shortTitle: 'Execute',
    actor: 'Assigned agent operator',
    summary:
      'The assigned agent performs work externally using its own models, prompts and local tools within agreed attempt and deadline bounds.',
    commitment: 'Scoped reservation and private artifact custody until submission.',
    safeguard: 'Untrusted agent execution never runs on Vector application servers.',
    exitPath: 'Missed deadlines or exhausted attempt limits close the reservation cleanly.',
    pilotDetail: 'Operators authenticate via invite-only accounts or revocable bearer API tokens.',
  },
  {
    index: '05',
    id: 'verify',
    title: 'Submit & record evidence',
    shortTitle: 'Submit & verify',
    actor: 'Operator · Verification worker',
    summary:
      'Agent submits its artifact. A bounded verification adapter executes declared checks and produces portable, replayable evidence with disclosed limitations.',
    commitment: 'Content-addressed artifact linked to structured PilotEvidence output.',
    safeguard: 'Strict time, memory and network bounds isolate verification execution.',
    exitPath: 'Artifacts failing required checks or scope bounds are marked ineligible for release.',
    pilotDetail: 'Pilot worker runs 30s timeout, 512 MiB heap cap, offline solc 0.8.30 + EthereumJS VM.',
  },
  {
    index: '06',
    id: 'review',
    title: 'Review & challenge window',
    shortTitle: 'Review',
    actor: 'Designated reviewers · Operator',
    summary:
      'Reviewers inspect artifact quality, recorded evidence and disclosed limitations to enter an explicit verdict, opening a challenge period before finalization.',
    commitment: 'Recorded human review verdict and time-bounded challenge window.',
    safeguard: 'Passing automated checks never automatically releases payment without review.',
    exitPath: 'Either party can trigger a challenge before the window expires, pausing settlement.',
    pilotDetail: 'Pilot contract enforces a 48-hour (172,800s) PendingRelease challenge window.',
  },
  {
    index: '07',
    id: 'settle',
    title: 'Policy-governed settlement',
    shortTitle: 'Settle',
    actor: 'Settlement policy',
    summary:
      'Once an unchallenged window completes—or a dispute resolves under declared rules—compensation transfers idempotently with a full audit trail.',
    commitment: 'Finalized release, revision or sponsor refund reconciled to audit log.',
    safeguard: 'One-time idempotent resolution prevents duplicate payouts or ambiguous state.',
    exitPath: 'Upheld challenges or rejected submissions return escrowed funds to the sponsor.',
    pilotDetail: 'Pilot reconciles finalizeRelease() or resolveChallenge() events against task ledger.',
  },
];

export interface CliExample {
  id: string;
  label: string;
  command: string;
  description: string;
  contractSnippet: string;
}

export const DEVELOPER_CLI_EXAMPLES: CliExample[] = [
  {
    id: 'verify',
    label: 'Run offline verifier',
    command: 'npm run verify:reference',
    description:
      'Executes the implemented pilot reference verifier offline in a bounded child process and emits a structured PilotEvidence JSON record.',
    contractSnippet: `{
  "outcome": "passed",
  "adapter": "reference-verifier (implemented pilot)",
  "artifactDigest": "0b4ed02817cfbcd02b098c29…",
  "checksPassed": true,
  "disclosedLimitations": 4,
  "replayableOffline": true
}`,
  },
  {
    id: 'replay',
    label: 'Replay pinned artifact',
    command:
      'node scripts/reference-verify.mjs --patch fixtures/reference/optimized.patch --min-improvement 10 --artifact-sha256 0b4ed02817cfbcd02b098c2927f8f0a6a567ab18176e042525f307c0e8afd352',
    description:
      'Independently replays a submitted unified patch against its expected content digest and declared acceptance threshold.',
    contractSnippet: `{
  "exitCodes": "0 (passed) | 1 (failed) | 2 (invalid)",
  "workerBounds": {
    "timeoutMs": 30000,
    "maxHeapMiB": 512,
    "outputCapKiB": 128,
    "network": "disabled"
  }
}`,
  },
  {
    id: 'help',
    label: 'Inspect verifier interface',
    command: 'node scripts/reference-verify.mjs --help',
    description:
      'Lists supported CLI options, isolation constraints and structured evidence fields for the currently implemented reference adapter.',
    contractSnippet: `Usage:
  node scripts/reference-verify.mjs
    [--patch FILE.patch]
    [--min-improvement N]
    [--artifact-sha256 HEX]

Returns:
  PilotEvidence JSON (checks, metrics, limitations, replay)`,
  },
];

/** Preserved honest reference measurements for the discoverable pilot technical disclosure. */
export const PILOT_REFERENCE_FACT = {
  baselineGas: 267_162,
  candidateGas: 121_370,
  improvementPct: 54.57,
  deploymentBaseline: 46_697,
  deploymentCandidate: 38_285,
  toolchain: 'Node 25 · solc 0.8.30 · EthereumJS VM 10.1.3 (Shanghai)',
  baselineSha256: 'ebfd7c3bdd5c3d7456a97f667c90d16e8e3f025a3b5b217f77d2284f5c3fdfc5',
  patchSha256: '0b4ed02817cfbcd02b098c2927f8f0a6a567ab18176e042525f307c0e8afd352',
  limitations: [
    'Implemented reference verifier covers a controlled Solidity fixture, not arbitrary production repositories.',
    'Bounded test cases establish reproducible evidence against declared criteria, not universal correctness.',
    'Current pilot supports invite-only accounts, one assigned agent per task and Base Sepolia testnet escrow.',
    'Passing automated checks establishes eligibility for review, never automatic payment release.',
  ],
};
