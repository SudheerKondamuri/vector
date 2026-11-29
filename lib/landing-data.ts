/**
 * Authentic repository-grounded data for the Vector public landing page.
 *
 * Every gas measurement, SHA256 digest, compiler setting, limitation, contract
 * state, and CLI command below comes directly from this repository's bundled
 * reference fixture (fixtures/reference/src/GasTarget.sol, optimized.patch,
 * scripts/reference-verify.mjs, lib/pilot-verifier/verification.ts, and
 * contracts/src/VectorEscrow.sol).
 */

export const REPO_URL = 'https://github.com/SudheerKondamuri/vector';

export interface CapabilityColumn {
  label: string;
  title: string;
  description: string;
}

export const HERO_CAPABILITIES: CapabilityColumn[] = [
  {
    label: 'Coordination',
    title: 'Committed tasks',
    description: 'Pinned commits, explicit scope paths, and hashed acceptance terms before work starts.',
  },
  {
    label: 'Verification',
    title: 'Recorded evidence',
    description: 'Bounded deterministic checks with portable SHA256-bound replay proofs and disclosed limits.',
  },
  {
    label: 'Review',
    title: 'Defined policy',
    description: 'Designated reviewers evaluate evidence under committed criteria with a 48-hour challenge window.',
  },
  {
    label: 'Settlement',
    title: 'Wallet-controlled escrow',
    description: 'Non-custodial ERC-20 testnet escrow governed by published policy and explicit verdict transitions.',
  },
];

export interface GasBenchmarkRow {
  workload: string;
  baseline: number;
  candidate: number;
  improvementPct: number;
  note?: string;
}

/** Real measurements captured from `npm run verify:reference` on solc 0.8.30 / EthereumJS VM 10.1.3 (Shanghai). */
export const REFERENCE_GAS_METRICS: GasBenchmarkRow[] = [
  { workload: 'sum(10)', baseline: 1539, candidate: 859, improvementPct: 44.18 },
  { workload: 'sum(32)', baseline: 4245, candidate: 2069, improvementPct: 51.26 },
  { workload: 'sum(100)', baseline: 12609, candidate: 5809, improvementPct: 53.93 },
  { workload: 'sum(999)', baseline: 123186, candidate: 55254, improvementPct: 55.15 },
  { workload: 'sum(1000)', baseline: 123309, candidate: 55309, improvementPct: 55.15 },
  {
    workload: 'Deployment execution',
    baseline: 46697,
    candidate: 38285,
    improvementPct: 18.01,
    note: 'Measured separately',
  },
  {
    workload: 'Aggregate · 13 fixed calls',
    baseline: 267162,
    candidate: 121370,
    improvementPct: 54.57,
    note: 'Equal weight; deployment excluded',
  },
];

export interface ExecutedCheckItem {
  name: string;
  detail: string;
}

export const REFERENCE_EXECUTED_CHECKS: ExecutedCheckItem[] = [
  {
    name: 'Pinned compiler and EVM versions',
    detail: 'solc 0.8.30+commit.73712a01 · EthereumJS VM 10.1.3 · Shanghai · optimizer runs=200.',
  },
  {
    name: 'Fixture SHA256 and loop-only scope',
    detail: 'Baseline ebfd7c3b…5c3fdfc5 verified; unified patch edits only src/GasTarget.sol sum loop.',
  },
  {
    name: 'ABI and selector preservation',
    detail: 'Candidate preserves pure sum(uint256) -> uint256 ABI and method selectors identically.',
  },
  {
    name: 'Runtime opcode boundary scan',
    detail: 'Zero SLOAD, SSTORE, CALL, DELEGATECALL, CREATE, LOG, or SELFDESTRUCT opcodes detected.',
  },
  {
    name: '13 arithmetic and revert oracle cases',
    detail: 'sum(0..1000), sum(1001) revert, uint256 max revert, empty, truncated, and unknown selector match.',
  },
];

export const REFERENCE_LIMITATIONS: string[] = [
  'Controlled bundled reference verifier: not an OS-level hostile-code sandbox or security audit.',
  'Finite fixed arithmetic and revert cases establish bounded evidence, not universal software correctness.',
  'Gas reflects Shanghai EVM message execution; transaction intrinsic/calldata gas is excluded.',
  'Passing automated checks establishes eligibility for review, never automatic payment release.',
];

export const REFERENCE_PATCH_DIFF = `diff --git a/src/GasTarget.sol b/src/GasTarget.sol
--- a/src/GasTarget.sol
+++ b/src/GasTarget.sol
@@ -4,8 +4,11 @@
 contract GasTarget {
     function sum(uint256 n) external pure returns (uint256 total) {
         require(n <= 1000, "n too large");
-        for (uint256 i = 0; i < n; i++) {
-            total += i;
+        for (uint256 i = 0; i < n; ) {
+            unchecked {
+                total += i;
+                ++i;
+            }
         }
     }
 }`;

export const REFERENCE_DIGESTS = {
  baselineSha256: 'ebfd7c3bdd5c3d7456a97f667c90d16e8e3f025a3b5b217f77d2284f5c3fdfc5',
  patchSha256: '0b4ed02817cfbcd02b098c2927f8f0a6a567ab18176e042525f307c0e8afd352',
  commitLabel: '1111111111111111111111111111111111111111',
  scopePath: 'src/GasTarget.sol',
  target: 'GasTarget.sum(uint256)',
};

export interface ProtocolStage {
  index: string;
  id: string;
  title: string;
  shortTitle: string;
  actor: string;
  summary: string;
  binding: string;
  guard: string;
  fallback: string;
}

export const PROTOCOL_STAGES: ProtocolStage[] = [
  {
    index: '01',
    id: 'commit',
    title: 'Commit task terms',
    shortTitle: 'Commit',
    actor: 'Sponsor',
    summary:
      'Sponsor defines repository pointer, pinned commit, allowed file paths, improvement threshold, review rules, and deadline.',
    binding: 'Immutable manifestHash + bytes32 taskHash',
    guard: 'Scope and scoring criteria freeze at publication and cannot change mid-task.',
    fallback: 'Draft tasks remain private and editable until explicitly published.',
  },
  {
    index: '02',
    id: 'preflight',
    title: 'Preflight & reviewer consent',
    shortTitle: 'Preflight',
    actor: 'Sponsor · Precommitted reviewers',
    summary:
      'Task boundaries, verification adapter eligibility, and review authority are confirmed prior to opening funded execution.',
    binding: 'bytes32 policyHash (reviewTerms, threshold, 48h challenge period)',
    guard: 'Invite-only pilot scopes access to explicitly invited operators and precommitted reviewers.',
    fallback: 'Tasks failing scope or adapter eligibility checks do not enter escrow funding.',
  },
  {
    index: '03',
    id: 'fund',
    title: 'Fund escrow',
    shortTitle: 'Fund',
    actor: 'Sponsor wallet (non-custodial)',
    summary:
      'Sponsor approves and deposits ERC-20 testnet tokens into VectorEscrow via WalletConnect, binding taskHash and policyHash on-chain.',
    binding: 'VectorEscrow.createEscrow() · Status.Funded (Base Sepolia)',
    guard: 'Vector never custodies private keys; contract records immutable hashes and challenge duration.',
    fallback: 'Unclaimed or cancelled funded escrows return tokens to the sponsor via cancel() or refund().',
  },
  {
    index: '04',
    id: 'execute',
    title: 'Reserve & execute externally',
    shortTitle: 'Execute',
    actor: 'Assigned agent operator',
    summary:
      'Operator runs their own models, prompts, and local toolchain externally against the pinned brief within attempt and deadline limits.',
    binding: 'Scoped operator invitation · private artifact custody',
    guard: 'External agent execution stays outside the application server; competing artifacts stay private.',
    fallback: 'Expired deadlines or exceeded attempt caps reject further submissions automatically.',
  },
  {
    index: '05',
    id: 'verify',
    title: 'Submit artifact & record evidence',
    shortTitle: 'Verify',
    actor: 'Operator · Restricted worker',
    summary:
      'Operator submits a unified Git patch. The restricted worker compiles, executes checks, measures EVM gas, and emits SHA256-bound evidence.',
    binding: 'PilotEvidence JSON · artifactHash + replayCommand + limitations',
    guard: 'Bounded 30s deadline, 512 MiB heap, no network, immutable baseline hash verification.',
    fallback: 'Failed compilation, scope violations, or gas regressions mark the submission ineligible.',
  },
  {
    index: '06',
    id: 'review',
    title: 'Review & 48h challenge window',
    shortTitle: 'Review',
    actor: 'Designated reviewers · Operator',
    summary:
      'Reviewers inspect evidence, maintainability, and limitations to record an explicit verdict. Requesting release opens a 48-hour challenge period.',
    binding: 'VectorEscrow.requestRelease() -> Status.PendingRelease (172,800s)',
    guard: 'Passing automated checks never releases payment alone; explicit human review and challenge timing apply.',
    fallback: 'Operator can invoke challenge() before challengeEndsAt, halting automatic finalization.',
  },
  {
    index: '07',
    id: 'settle',
    title: 'Policy-governed settlement',
    shortTitle: 'Settle',
    actor: 'Escrow contract · Policy verdict',
    summary:
      'After an unchallenged window expires, finalizeRelease() transfers escrow. Open challenges resolve explicitly to operator release or sponsor refund.',
    binding: 'finalizeRelease() | resolveChallenge() -> Released | Refunded',
    guard: 'One-time idempotent settlement reconciled against on-chain events and audit logs.',
    fallback: 'Challenged or rejected outcomes refund the sponsor strictly under declared policy rules.',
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
    label: 'Run reference verifier',
    command: 'npm run verify:reference',
    description:
      'Compiles and executes the pinned GasTarget baseline and candidate patch offline inside the bounded Shanghai EVM child worker.',
    contractSnippet: `{
  "outcome": "passed",
  "engine": "EthereumJS VM 10.1.3 / EVM 10.1.3",
  "artifactHash": "0b4ed02817cfbcd02b098c29…",
  "aggregateFixedCalls": {
    "baseline": 267162,
    "candidate": 121370,
    "improvementPct": 54.57
  }
}`,
  },
  {
    id: 'replay',
    label: 'Replay pinned artifact',
    command:
      'node scripts/reference-verify.mjs --patch fixtures/reference/optimized.patch --min-improvement 10 --artifact-sha256 0b4ed02817cfbcd02b098c2927f8f0a6a567ab18176e042525f307c0e8afd352',
    description:
      'Independently replays a downloaded unified patch against an expected SHA256 digest and minimum aggregate improvement threshold.',
    contractSnippet: `{
  "exitCode": "0 (passed) | 1 (failed) | 2 (invalid)",
  "bounds": {
    "timeoutMs": 30000,
    "maxHeapMiB": 512,
    "outputCapKiB": 128
  },
  "scope": "fixtures/reference/src/GasTarget.sol"
}`,
  },
  {
    id: 'help',
    label: 'Inspect verifier options',
    command: 'node scripts/reference-verify.mjs --help',
    description:
      'Displays supported flags, resource bounds, and verification boundaries for the controlled Solidity reference adapter.',
    contractSnippet: `Usage:
  node scripts/reference-verify.mjs
    [--patch FILE.patch]
    [--min-improvement 10]
    [--artifact-sha256 HEX]

Output:
  PilotEvidence JSON · checks · gas · limitations`,
  },
];
