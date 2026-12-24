/**
 * Provisional MVP policies (owner-approved 2026-12-05) and the settlement profile registry.
 *
 * Every policy that can change is defined here, versioned by ID, and copied into a task's manifest when the sponsor
 * commits it. Behaviour is always derived from the committed manifest, never from deployment settings, so a later
 * policy version cannot change an existing agreement. A manifest without `policies` was committed before these policies
 * existed and keeps its original semantics (see `policiesOf`).
 *
 * These are deliberately simple mechanisms for evaluating Vector as a working system. They are not final product
 * decisions: replace them by adding a new versioned ID, not by editing an existing one.
 */
import { PilotError } from "../platform/errors.ts";
import { formatDuration, stageBoundaries } from "./lifecycle.ts";
import type { AgreementDraft, ParticipationMode } from "./types.ts";

/** The policy set sealed into new commitments (with settlement profiles of version 3, escrow generation 3). */
export const POLICY_SET = "vector-mvp-provisional@4";
/** The policy set of agreements on escrow generation 2 (committed 2026-12-09 to 2026-12-10). */
export const LEGACY_POLICY_SET = "vector-mvp-provisional@2";
/**
 * Policy sets this build honours. `@1` (committed 2026-12-05 to 2026-12-09) differs from `@2` only in participation:
 * `per-task-reservation-limits@1` has a fixed 30-minute reservation, `per-task-reservation-terms@2` commits the duration,
 * `per-task-participation-terms@3` also how often a participant may submit.
 * `@3` replaces settlement, fallback and selection (see agreementPolicies); correction and participation are unchanged.
 * `@4` replaces participation: `per-task-participation-terms@3` commits how people take part (`mode`), how long a reservation
 * can be extended, and how often a participant may submit.
 */
export const POLICY_SETS = ["vector-mvp-provisional@1", LEGACY_POLICY_SET, "vector-mvp-provisional@3", POLICY_SET] as const;
export const SETTLEMENT_POLICY = "reviewer-signature@1";
export const FALLBACK_POLICY = "sponsor-refund-after-reviewer-timeout@1";
/** @3: objective lane (either reviewer) or judgment lane (primary, then backup), each with a 72-hour recovery period. */
export const LANE_SETTLEMENT_POLICY = "reviewer-authorization-lanes@1";
export const TIMEOUT_POLICY = "sponsor-refund-after-authorization-timeout@1";
/** @3: unresolved verification blocks selection only when it could change the outcome (lib/competitive/selection.ts). */
export const SELECTION_POLICY = "outcome-impact@1";
export const RECOVERY_HOURS = 72;
export const CORRECTION_POLICY = "reviewer-evidence-correction@1";
export const PARTICIPATION_POLICY = "per-task-participation-terms@3";
/** Sets @2 and @3: a committed reservation length, and one submission per participant. */
export const RESERVATION_POLICY = "per-task-reservation-terms@2";
export const LEGACY_PARTICIPATION_POLICY = "per-task-reservation-limits@1";
/** Reservation length when the sponsor sets none, and the fixed length under `per-task-reservation-limits@1`. */
export const DEFAULT_RESERVATION_MINUTES = 30;
export const MAX_CORRECTIONS_PER_SUBMISSION = 2;
export const CORRECTION_BASES = ["replay-mismatch", "environment-defect", "adapter-defect", "infrastructure-defect"] as const;
export type CorrectionBasis = typeof CORRECTION_BASES[number];

/** Settlement rule texts shared by every profile of contract version 2 (`VectorCompetitionEscrow` with the timeout refund). */
const RULES_V2 = {
  payoutRule: "Only the appointed independent reviewer active in the current window can authorize payment, by signing the frozen resolution that names the winner and the committed payout wallet. Any party may submit the signed authorization to the escrow. Vector holds no settlement key.",
  refundRule: "The active independent reviewer can authorize a refund to the sponsor only for a final resolution that found no eligible submission.",
  escalationRule: "The primary reviewer can authorize settlement for 24 hours after the challenge window closes, then the backup reviewer for 24 hours. When both windows end without an executed settlement, anyone can return the reward to the sponsor as a reviewer-timeout refund, which makes no ruling on eligibility.",
} as const;

/** Settlement rule texts of contract version 3 (`VectorCompetitionEscrow` generation 3: lanes and recovery period). */
const RULES_V3 = {
  payoutRule: "An appointed independent reviewer authorizes payment by signing the frozen resolution that names the winner and the committed payout wallet. In the objective lane either reviewer may sign; in the judgment lane only the reviewer whose turn it is. Any party may submit the signed authorization to the escrow. Vector holds no settlement key.",
  refundRule: "A reviewer can authorize a refund to the sponsor only for a frozen resolution that found no eligible submission, or that found verification unresolved in a way that could change the outcome. The two refunds are recorded separately.",
  escalationRule: "After the challenge window closes there are 48 hours to authorize settlement, then a 72-hour recovery period. Objective lane: either reviewer, throughout. Judgment lane: primary 24 hours, backup 24 hours, then primary 36 hours and backup 36 hours. When none of this ends in an executed settlement, anyone can return the reward to the sponsor as an authorization-timeout refund, which makes no ruling on eligibility.",
  recoveryHours: RECOVERY_HOURS,
} as const;

/** Settlement profiles a deployment can select for new commitments. The deployment supplies the contract and token addresses. */
export const SETTLEMENT_PROFILES = [
  { id: "local-competitive", version: 3, chainId: 31337, label: "Local Anvil (disposable)", confirmations: 2, ...RULES_V3 },
  { id: "base-sepolia-competitive", version: 3, chainId: 84532, label: "Base Sepolia testnet", confirmations: 10, ...RULES_V3 },
] as const;
export type RegisteredProfile = typeof SETTLEMENT_PROFILES[number] | typeof LEGACY_SETTLEMENT_PROFILES[number];

/**
 * Settle-only profiles. Agreements committed under them keep their committed rules and contract (generation 1 has the
 * 30-day `recoverUnresolved` instead of the reviewer-timeout refund; generation 2 has no lanes and no recovery period);
 * a deployment cannot select one for new commits. The rule texts are exactly those disclosed in the manifests committed
 * under the profile.
 */
export const LEGACY_SETTLEMENT_PROFILES = [
  { id: "local-competitive", version: 2, chainId: 31337, label: "Local Anvil (disposable), escrow generation 2", confirmations: 2, ...RULES_V2 },
  { id: "base-sepolia-competitive", version: 2, chainId: 84532, label: "Base Sepolia testnet, escrow generation 2", confirmations: 10, ...RULES_V2 },
  { id: "local-competitive-v1", version: 1, chainId: 31337, label: "Local Anvil (disposable), escrow generation 1", confirmations: 2,
    payoutRule: "The active independent reviewer signs the final winner and committed payout wallet after challenges close.",
    refundRule: "The active independent reviewer signs a refund only after a final no-eligible-submission resolution.",
    escalationRule: "Primary signs for 24 hours, then backup for 24 hours. After 30 further days anyone may return unadjudicated fixture funds to the sponsor as Unresolved." },
] as const;

/** A profile this build can settle: current or legacy. */
export function registeredProfile(profile: { id: string; version: number; chainId: number }): RegisteredProfile | null {
  return [...SETTLEMENT_PROFILES, ...LEGACY_SETTLEMENT_PROFILES]
    .find(item => item.id === profile.id && item.version === profile.version && item.chainId === profile.chainId) ?? null;
}

/** A profile a deployment may run for new commitments (never a legacy, settle-only profile). */
export function deployableProfile(profile: { id: string; version: number; chainId: number }) {
  return SETTLEMENT_PROFILES.find(item => item.id === profile.id && item.version === profile.version && item.chainId === profile.chainId) ?? null;
}

/**
 * Confirmation depth for chain reads: the profile default, or VECTOR_COMPETITIVE_CONFIRMATIONS, which may raise it (to
 * at most 64) but never lower it below the profile's default (2 locally, 10 on Base Sepolia).
 */
const LOOPBACK = ["127.0.0.1", "[::1]", "localhost"];

/**
 * A deployment that runs its own disposable test chain (31337) in a private container names that container's host
 * here (VECTOR_LOCAL_CHAIN_HOST, one DNS label such as "anvil"). Without it the local profile needs a loopback RPC and
 * is refused in production. Never applies to Base Sepolia, which needs HTTPS (or loopback for a local simulation).
 */
export function localChainHost(env: Record<string, string | undefined> = process.env): string | null {
  const value = env.VECTOR_LOCAL_CHAIN_HOST?.trim();
  if (!value) return null;
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(value)) throw new PilotError(503, "VECTOR_LOCAL_CHAIN_HOST must be one private host name, such as anvil.");
  return value;
}

/** Whether an RPC URL is acceptable for a chain: HTTPS, or HTTP on loopback, or HTTP on the hosted local chain for 31337. */
export function rpcProblem(rpc: URL, chainId: number | undefined, env: Record<string, string | undefined> = process.env): string | null {
  const loopback = LOOPBACK.includes(rpc.hostname);
  const hosted = chainId === 31337 && rpc.hostname === localChainHost(env);
  if (rpc.username || rpc.password || !(rpc.protocol === "https:" || (rpc.protocol === "http:" && (loopback || hosted)))) {
    return "must be an https URL, or http on loopback (or on VECTOR_LOCAL_CHAIN_HOST for the local chain).";
  }
  if (chainId === 31337 && !loopback && !hosted) return "must be a loopback URL, or the VECTOR_LOCAL_CHAIN_HOST container, for the local chain profile.";
  return null;
}

export function confirmationDepth(profile: { id: string; version: number; chainId: number }, env: Record<string, string | undefined> = process.env) {
  const floor = registeredProfile(profile)?.confirmations ?? 2;
  const raw = env.VECTOR_COMPETITIVE_CONFIRMATIONS;
  if (raw === undefined || raw === "") return floor;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < floor || value > 64) throw new PilotError(503, `VECTOR_COMPETITIVE_CONFIRMATIONS must be an integer from ${floor} to 64 for this settlement profile.`);
  return value;
}

export interface Participation { mode: ParticipationMode; maxReservationsPerAccount: number | null; cooldownSeconds: number; reservationSeconds: number;
  /** The longest one reservation can last by extending it. Null: it cannot be extended. */ maxHoldSeconds: number | null; maxRevisions: number }
export type Lane = "objective" | "judgment";
export interface Policies {
  set: string;
  provisional: true;
  /** `lane` and `recoveryHours` are present from policy set @3. */
  settlement: { id: typeof SETTLEMENT_POLICY | typeof LANE_SETTLEMENT_POLICY; summary: string; lane?: Lane; recoveryHours?: number };
  fallback: { id: typeof FALLBACK_POLICY | typeof TIMEOUT_POLICY; availableAt: string; summary: string; limitations: string[] };
  /** Present from policy set @3. Absent means `unresolved-blocks@1` (every unresolved entry blocks, except later ones under first-valid). */
  selection?: { id: typeof SELECTION_POLICY; unresolvedRefund: true; summary: string };
  correction: { id: typeof CORRECTION_POLICY; maxCorrectionsPerSubmission: number; bases: readonly string[]; summary: string };
  /** `reservationSeconds` is absent under the legacy policy, whose reservations last DEFAULT_RESERVATION_MINUTES. `mode`, `maxHoldSeconds` and `maxRevisions` are present from policy set @4; before, every task was an open competition with one submission each and no extension. */
  participation: { id: typeof PARTICIPATION_POLICY | typeof RESERVATION_POLICY | typeof LEGACY_PARTICIPATION_POLICY; summary: string } & Pick<Participation, "maxReservationsPerAccount" | "cooldownSeconds"> & Partial<Participation>;
}

/**
 * The lane of an agreement under @3, fixed at commitment and bound on-chain at funding. Objective: the winner or a justified
 * refund follows mechanically from automated evidence (first-valid or best-measured, no human criterion). Judgment: any
 * human criterion or sponsor-choice selection.
 */
export function settlementLane(draft: Pick<AgreementDraft, "criteria" | "selection">): Lane {
  return draft.selection?.method !== "sponsor-choice" && !(draft.criteria ?? []).some(item => item.method === "sponsor-review@1") ? "objective" : "judgment";
}

/** The committed lane; null for agreements before @3 (sequential primary then backup, no recovery period). */
export function laneOf(policies: Policies | null): Lane | null { return policiesOf(policies)?.settlement.lane ?? null; }

/** The committed rule for unresolved entries (lib/competitive/selection.ts). */
export function selectionRuleOf(policies: Policies | null) { return policiesOf(policies)?.selection ? "outcome-impact@1" as const : "unresolved-blocks@1" as const; }

/**
 * The policy terms written into a manifest at commitment. A profile of version 3 seals @4; the generation 2 terms (@2) are
 * reproduced only for agreements on a generation 2 profile, which this build no longer commits (test fixtures use them).
 */
export function agreementPolicies(draft: AgreementDraft, profile: { version: number } = { version: 3 }): Policies {
  const current = profile.version >= 3;
  const { backupEnd, terminalEnd } = stageBoundaries({ ...draft, recoveryHours: current ? RECOVERY_HOURS : undefined });
  const availableAt = new Date(Number(current ? terminalEnd : backupEnd) * 1000).toISOString();
  const lane = settlementLane(draft);
  const max = draft.participation?.maxReservationsPerAccount ?? null;
  const cooldownSeconds = (draft.participation?.cooldownMinutes ?? 0) * 60;
  const reservationMinutes = draft.participation?.reservationMinutes ?? DEFAULT_RESERVATION_MINUTES;
  const limits = max === null && !cooldownSeconds ? "No reservation limits. An account may release and reserve again while slots are open."
    : `Each account${max === null ? "" : ` may reserve at most ${max} time${max === 1 ? "" : "s"}`}${max !== null && cooldownSeconds ? " and" : ""}${cooldownSeconds ? ` must wait ${cooldownSeconds / 60} minute${cooldownSeconds === 60 ? "" : "s"} after a released or lapsed reservation before reserving again` : ""}. Limits count every credential of the account together.`;
  const revisions = draft.participation?.maxRevisions ?? 1;
  const mode = draft.participation?.mode ?? "open";
  const maxHold = draft.participation?.maxHoldMinutes ?? null;
  const period = current ? formatDuration(reservationMinutes * 60) : `${reservationMinutes} minute${reservationMinutes === 1 ? "" : "s"}`;
  const taking = {
    open: `A reservation holds a slot for ${period} or until the submission deadline, whichever is earlier.`,
    claim: `One participant at a time. Whoever claims the task first holds it for ${period} or until the submission deadline, whichever is earlier.`,
    assigned: `One participant at a time, chosen by the sponsor from the proposals that participants send. The sponsor's choice holds the task for ${period} or until the submission deadline, whichever is earlier.`,
  }[mode];
  const extending = maxHold === null ? "It cannot be extended." : `The participant can extend it, up to ${formatDuration(maxHold * 60)} in total.`;
  const passingOn = mode === "open" ? "" : ` If that time ends without a submission, the task is free for the next participant. The same happens when a submission failed a requirement and no further submission is allowed, or none arrived within ${period} of that result.`;
  const replacing = revisions === 1 ? "A participant submits once." : `A participant may submit up to ${revisions} times until the deadline, each time after the previous submission was checked. Only the latest one counts, from the time it was submitted. Earlier ones stay on record and cannot win.${
    draft.selection?.method === "first-valid" ? " A submission that already meets every requirement cannot be replaced." : ""} The sponsor may privately tell a participant what to change.`;
  const shared = {
    correction: {
      id: CORRECTION_POLICY, maxCorrectionsPerSubmission: MAX_CORRECTIONS_PER_SUBMISSION, bases: CORRECTION_BASES,
      summary: "During their window, the active independent reviewer may invalidate demonstrably incorrect automated evidence, which re-runs verification on the same submission bytes, or declare verification unrecoverable, which leaves it unresolved. Reviewers cannot set or override a deterministic result. Every receipt and correction is kept.",
    } as const,
    participation: {
      id: current ? PARTICIPATION_POLICY : RESERVATION_POLICY, maxReservationsPerAccount: max, cooldownSeconds, reservationSeconds: reservationMinutes * 60, ...(current ? { mode, maxHoldSeconds: maxHold === null ? null : maxHold * 60, maxRevisions: revisions } : {}),
      summary: current ? `${taking} ${extending}${passingOn}${mode === "assigned" ? "" : ` ${limits}`} ${replacing}` : `${taking} ${limits}`,
    } as const,
  };
  if (current) return {
    set: POLICY_SET,
    provisional: true,
    settlement: { id: LANE_SETTLEMENT_POLICY, lane, recoveryHours: RECOVERY_HOURS, summary: lane === "objective"
      ? "Objective lane: the outcome follows mechanically from the automated evidence and the committed selection rule. Once the challenge window has closed, no dispute is open and no unresolved result can change the outcome, the resolution is frozen and either appointed reviewer may authorize it by signature, for 48 hours and then a 72-hour recovery period. Disputes are still ruled by the primary, then the backup reviewer. Any party may execute the signed authorization. Vector holds no settlement key."
      : "Judgment lane: the outcome needs human judgment (a human criterion or sponsor choice). The primary reviewer holds authority for 24 hours, then the backup for 24 hours; in the 72-hour recovery period the primary holds it for 36 hours, then the backup for 36 hours. Exactly one reviewer holds authority at any time. Any party may execute a signed authorization. Vector holds no settlement key." },
    fallback: {
      id: TIMEOUT_POLICY, availableAt,
      summary: `If no settlement has been executed by the end of the recovery period (${availableAt}), anyone may return the full reward to the sponsor as an authorization-timeout refund. Payment to a winner is impossible from that moment.`,
      limitations: [
        "The refund makes no ruling on eligibility: a valid winning submission can go unpaid if both reviewers fail to act for five days after the challenge window.",
        "The escrow cannot check that a signed outcome is the one Vector computed: it trusts the appointed reviewers. In the objective lane it accepts either reviewer's signature, so a dishonest reviewer could sign a different outcome; the first executed authorization is final.",
        "A frozen resolution that names a winner is not paid unless a signed authorization is executed before the recovery period ends. Any party, including the winner, can execute it.",
      ],
    },
    selection: { id: SELECTION_POLICY, unresolvedRefund: true,
      summary: "An unresolved verification result blocks selection only when it could change the outcome under the committed rule and tie-break. When results that could change the outcome are declared unrecoverable, a reviewer may authorize an unresolved-verification refund to the sponsor, recorded separately from a no-winner refund." },
    ...shared,
  };
  return {
    set: LEGACY_POLICY_SET,
    provisional: true,
    settlement: { id: SETTLEMENT_POLICY, summary: "The appointed independent reviewer active in the current window authorizes settlement by signing the frozen resolution. Any party may execute the signed authorization on-chain. Vector holds no settlement key." },
    fallback: {
      id: FALLBACK_POLICY, availableAt,
      summary: `If no settlement has been executed when the backup reviewer's window ends (${availableAt}), anyone may return the full reward to the sponsor. Payment to a winner is impossible from that moment.`,
      limitations: [
        "The refund makes no ruling on eligibility: a valid winning submission can go unpaid if both reviewers fail to act.",
        "A frozen resolution that names a winner is not paid unless its signed authorization is executed before the backup window ends. Any party, including the winner, can execute it.",
        "A sponsor and absent reviewers could leave the outcome to this refund. Check the reviewers before you participate.",
      ],
    },
    ...shared,
  };
}

/** The committed policies, or null for a manifest committed before policies were recorded (original semantics). */
export function policiesOf(value: unknown): Policies | null {
  if (!value || typeof value !== "object") return null;
  const policies = value as Policies;
  if (!(POLICY_SETS as readonly string[]).includes(policies.set)) throw new PilotError(409, "This agreement uses a policy set this build does not support.");
  return policies;
}

/** The committed participation terms; agreements without policies, or under the legacy policy, reserve for 30 minutes. Before set @4 a participant submits once. */
export function participationLimits(value: Policies | null): Participation {
  const policies = policiesOf(value);
  const fixed = DEFAULT_RESERVATION_MINUTES * 60;
  const earlier = { mode: "open", maxHoldSeconds: null, maxRevisions: 1 } as const;
  if (!policies) return { ...earlier, maxReservationsPerAccount: null, cooldownSeconds: 0, reservationSeconds: fixed };
  const { id, maxReservationsPerAccount, cooldownSeconds, reservationSeconds, mode, maxHoldSeconds, maxRevisions } = policies.participation;
  return { ...(id === PARTICIPATION_POLICY ? { mode: mode ?? "open", maxHoldSeconds: maxHoldSeconds ?? null, maxRevisions: maxRevisions ?? 1 } : earlier), maxReservationsPerAccount, cooldownSeconds,
    reservationSeconds: id !== LEGACY_PARTICIPATION_POLICY && reservationSeconds ? reservationSeconds : fixed };
}

export function correctionsEnabled(policies: Policies | null) { return policiesOf(policies)?.correction.id === CORRECTION_POLICY; }
