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
import { stageBoundaries } from "./lifecycle.ts";
import type { AgreementDraft } from "./types.ts";

/** The policy set sealed into new commitments. */
export const POLICY_SET = "vector-mvp-provisional@2";
/**
 * Policy sets this build honours. `@1` (committed 2026-12-05 to 2026-12-09) differs from `@2` only in participation:
 * `per-task-reservation-limits@1` has a fixed 30-minute reservation, `per-task-reservation-terms@2` commits the duration.
 */
export const POLICY_SETS = ["vector-mvp-provisional@1", POLICY_SET] as const;
export const SETTLEMENT_POLICY = "reviewer-signature@1";
export const FALLBACK_POLICY = "sponsor-refund-after-reviewer-timeout@1";
export const CORRECTION_POLICY = "reviewer-evidence-correction@1";
export const PARTICIPATION_POLICY = "per-task-reservation-terms@2";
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

/** Settlement profiles this build can settle. The deployment supplies the contract and token addresses. */
export const SETTLEMENT_PROFILES = [
  { id: "local-competitive", version: 2, chainId: 31337, label: "Local Anvil (disposable)", confirmations: 2, ...RULES_V2 },
  { id: "base-sepolia-competitive", version: 2, chainId: 84532, label: "Base Sepolia testnet", confirmations: 10, ...RULES_V2 },
] as const;
export type RegisteredProfile = typeof SETTLEMENT_PROFILES[number] | typeof LEGACY_SETTLEMENT_PROFILES[number];

/**
 * Settle-only profiles. Agreements committed under them keep their committed rules and contract (generation 1 has the
 * 30-day `recoverUnresolved` instead of the reviewer-timeout refund); a deployment cannot select one for new commits.
 * The rule texts are exactly those disclosed in the manifests committed under the profile.
 */
export const LEGACY_SETTLEMENT_PROFILES = [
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
export function confirmationDepth(profile: { id: string; version: number; chainId: number }, env: Record<string, string | undefined> = process.env) {
  const floor = registeredProfile(profile)?.confirmations ?? 2;
  const raw = env.VECTOR_COMPETITIVE_CONFIRMATIONS;
  if (raw === undefined || raw === "") return floor;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < floor || value > 64) throw new PilotError(503, `VECTOR_COMPETITIVE_CONFIRMATIONS must be an integer from ${floor} to 64 for this settlement profile.`);
  return value;
}

export interface Participation { maxReservationsPerAccount: number | null; cooldownSeconds: number; reservationSeconds: number }
export interface Policies {
  set: string;
  provisional: true;
  settlement: { id: typeof SETTLEMENT_POLICY; summary: string };
  fallback: { id: typeof FALLBACK_POLICY; availableAt: string; summary: string; limitations: string[] };
  correction: { id: typeof CORRECTION_POLICY; maxCorrectionsPerSubmission: number; bases: readonly string[]; summary: string };
  /** `reservationSeconds` is absent under the legacy policy, whose reservations last DEFAULT_RESERVATION_MINUTES. */
  participation: { id: typeof PARTICIPATION_POLICY | typeof LEGACY_PARTICIPATION_POLICY; summary: string } & Omit<Participation, "reservationSeconds"> & { reservationSeconds?: number };
}

/** The policy terms written into a manifest at commitment. */
export function agreementPolicies(draft: AgreementDraft): Policies {
  const { backupEnd } = stageBoundaries(draft);
  const availableAt = new Date(Number(backupEnd) * 1000).toISOString();
  const max = draft.participation?.maxReservationsPerAccount ?? null;
  const cooldownSeconds = (draft.participation?.cooldownMinutes ?? 0) * 60;
  const reservationMinutes = draft.participation?.reservationMinutes ?? DEFAULT_RESERVATION_MINUTES;
  const limits = max === null && !cooldownSeconds ? "No reservation limits. An account may release and reserve again while slots are open."
    : `Each account${max === null ? "" : ` may reserve at most ${max} time${max === 1 ? "" : "s"}`}${max !== null && cooldownSeconds ? " and" : ""}${cooldownSeconds ? ` must wait ${cooldownSeconds / 60} minute${cooldownSeconds === 60 ? "" : "s"} after a released or lapsed reservation before reserving again` : ""}. Limits count every credential of the account together.`;
  return {
    set: POLICY_SET,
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
    correction: {
      id: CORRECTION_POLICY, maxCorrectionsPerSubmission: MAX_CORRECTIONS_PER_SUBMISSION, bases: CORRECTION_BASES,
      summary: "During their window, the active independent reviewer may invalidate demonstrably incorrect automated evidence, which re-runs verification on the same submission bytes, or declare verification unrecoverable, which leaves it unresolved. Reviewers cannot set or override a deterministic result. Every receipt and correction is kept.",
    },
    participation: {
      id: PARTICIPATION_POLICY, maxReservationsPerAccount: max, cooldownSeconds, reservationSeconds: reservationMinutes * 60,
      summary: `A reservation holds a slot for ${reservationMinutes} minute${reservationMinutes === 1 ? "" : "s"} or until the submission deadline, whichever is earlier. ${limits}`,
    },
  };
}

/** The committed policies, or null for a manifest committed before policies were recorded (original semantics). */
export function policiesOf(value: unknown): Policies | null {
  if (!value || typeof value !== "object") return null;
  const policies = value as Policies;
  if (!(POLICY_SETS as readonly string[]).includes(policies.set)) throw new PilotError(409, "This agreement uses a policy set this build does not support.");
  return policies;
}

/** The committed participation terms; agreements without policies, or under the legacy policy, reserve for 30 minutes. */
export function participationLimits(value: Policies | null): Participation {
  const policies = policiesOf(value);
  const fixed = DEFAULT_RESERVATION_MINUTES * 60;
  if (!policies) return { maxReservationsPerAccount: null, cooldownSeconds: 0, reservationSeconds: fixed };
  const { maxReservationsPerAccount, cooldownSeconds, reservationSeconds } = policies.participation;
  return { maxReservationsPerAccount, cooldownSeconds,
    reservationSeconds: policies.participation.id === PARTICIPATION_POLICY && reservationSeconds ? reservationSeconds : fixed };
}

export function correctionsEnabled(policies: Policies | null) { return policiesOf(policies)?.correction.id === CORRECTION_POLICY; }
