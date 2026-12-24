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

/** The policy set sealed into new commitments (with settlement profiles of version 4, escrow generation 4). */
export const POLICY_SET = "vector-mvp-provisional@4";
/** The policy sets of agreements on escrow generation 3 (committed 2026-12-10 to 2026-12-24) and 2 (2026-12-09 to 2026-12-10). */
export const LANE_POLICY_SET = "vector-mvp-provisional@3";
export const LEGACY_POLICY_SET = "vector-mvp-provisional@2";
/**
 * Policy sets this build honours. `@1` (committed 2026-12-05 to 2026-12-09) differs from `@2` only in participation:
 * `per-task-reservation-limits@1` has a fixed 30-minute reservation, `per-task-reservation-terms@2` commits the duration,
 * `per-task-participation-terms@3` also how often a participant may submit.
 * `@3` replaces settlement, fallback and selection (see agreementPolicies); correction and participation are unchanged.
 * `@4` replaces participation: `per-task-participation-terms@3` commits how people take part (`mode`), how long a reservation
 * can be extended, and how often a participant may submit. It also replaces settlement and fallback: an established outcome
 * stands unless a reviewer decides differently (`standing-outcome@1`, escrow generation 4, docs/VECTOR_SETTLEMENT_DESIGN.md).
 */
export const POLICY_SETS = ["vector-mvp-provisional@1", LEGACY_POLICY_SET, LANE_POLICY_SET, POLICY_SET] as const;
export const SETTLEMENT_POLICY = "reviewer-signature@1";
export const FALLBACK_POLICY = "sponsor-refund-after-reviewer-timeout@1";
/** @3: objective lane (either reviewer) or judgment lane (primary, then backup), each with a 72-hour recovery period. */
export const LANE_SETTLEMENT_POLICY = "reviewer-authorization-lanes@1";
export const TIMEOUT_POLICY = "sponsor-refund-after-authorization-timeout@1";
/** @4: an outcome that the agreement's rules establish is signed, announced on chain, and executed after 48 hours unless a reviewer settles differently. */
export const STANDING_SETTLEMENT_POLICY = "standing-outcome@1";
export const STANDING_TIMEOUT_POLICY = "sponsor-refund-after-timeout@1";
/** @3 and @4: unresolved verification blocks selection only when it could change the outcome (lib/competitive/selection.ts). */
export const SELECTION_POLICY = "outcome-impact@1";
export const RECOVERY_HOURS = 72;
/** @4: how long an announced outcome waits on chain before anybody can execute it. */
export const PROPOSAL_HOURS = 48;
/** @4: how long after the challenge window a challenge waits for a ruling before the contested result stands. */
export const CHALLENGE_LAPSE_HOURS = 48;
export const CORRECTION_POLICY = "reviewer-evidence-correction@1";
export const PARTICIPATION_POLICY = "per-task-participation-terms@3";
/** Sets @2 and @3: a committed reservation length, and one submission per participant. */
export const RESERVATION_POLICY = "per-task-reservation-terms@2";
export const LEGACY_PARTICIPATION_POLICY = "per-task-reservation-limits@1";
/** Reservation length when the sponsor sets none, and the fixed length under `per-task-reservation-limits@1`. */
export const DEFAULT_RESERVATION_MINUTES = 30;
/** Least and most of every number a sponsor can set in a new agreement. The server enforces them and the composer shows them. */
export const TERM_LIMITS = {
  capacity: [1, 1000], reviewHours: [1, 720], challengeHours: [1, 720],
  maxReservationsPerAccount: [1, 1000], cooldownMinutes: [0, 1440], reservationMinutes: [5, 10_080], maxHoldMinutes: [5, 43_200], maxRevisions: [1, 10],
} as const satisfies Record<string, readonly [number, number]>;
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

/** Settlement rule texts of contract version 4 (`VectorCompetitionEscrow` generation 4). Each agreement's policies say how they apply to it. */
const RULES_V4 = {
  payoutRule: "The escrow pays the committed payout wallet of the winner. An appointed reviewer whose turn it is can sign that outcome, and it executes at once. Otherwise the outcome that the agreement's rules establish is signed by the attestor named in the agreement, or by the sponsor where none is named, announced on chain, and can be executed by anyone after 48 hours. In an agreement for one participant at a time, the sponsor and the attestor can also sign together to pay accepted work at once.",
  refundRule: "The same signatures can return the reward to the sponsor when no submission was eligible, or when verification that could change the outcome stayed unresolved. The two refunds are recorded separately. A sponsor's own signature can only pay a participant.",
  escalationRule: "Nothing is settled before the challenge window closes, except accepted work that the sponsor and the attestor release together. Then reviewers have turns for five days. Objective lane: either reviewer, throughout. Judgment lane: primary 24 hours, backup 24 hours, primary 36 hours, backup 36 hours. An announced outcome can be replaced by a reviewer during its whole 48-hour wait. If nothing was announced within the five days, anyone can return the reward to the sponsor, without a ruling on eligibility. After an announcement that is only possible 30 days after the outcome became executable.",
  recoveryHours: RECOVERY_HOURS,
} as const;

/** Settlement profiles a deployment can select for new commitments. The deployment supplies the contract, token and attestor addresses. */
export const SETTLEMENT_PROFILES = [
  { id: "local-competitive", version: 4, chainId: 31337, label: "Local Anvil (disposable)", confirmations: 2, ...RULES_V4 },
  { id: "base-sepolia-competitive", version: 4, chainId: 84532, label: "Base Sepolia testnet", confirmations: 10, ...RULES_V4 },
] as const;
export type RegisteredProfile = typeof SETTLEMENT_PROFILES[number] | typeof LEGACY_SETTLEMENT_PROFILES[number];

/**
 * Settle-only profiles. Agreements committed under them keep their committed rules and contract (generation 1 has the
 * 30-day `recoverUnresolved` instead of the reviewer-timeout refund; generation 2 has no lanes and no recovery period;
 * generation 3 pays nobody without a reviewer's signature);
 * a deployment cannot select one for new commits. The rule texts are exactly those disclosed in the manifests committed
 * under the profile.
 */
export const LEGACY_SETTLEMENT_PROFILES = [
  { id: "local-competitive", version: 3, chainId: 31337, label: "Local Anvil (disposable), escrow generation 3", confirmations: 2, ...RULES_V3 },
  { id: "base-sepolia-competitive", version: 3, chainId: 84532, label: "Base Sepolia testnet, escrow generation 3", confirmations: 10, ...RULES_V3 },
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
/** How an established outcome is settled under @4. */
export interface StandingTerms {
  lane: Lane;
  /** Who signs established outcomes besides reviewers: the deployment's attestor, or null (then the sponsor can sign payments in the judgment lane). */ attestor: string | null;
  /** Whether independent reviewers were appointed. Only an objective agreement with an attestor can do without. */ reviewed: boolean;
  proposalHours: number;
  /** Work that the sponsor left undecided in the review window counts as accepted, if it passed every automatic check. */ silenceAccepts: boolean;
  /** The sponsor can have accepted work paid at once. */ release: boolean;
}
export interface Policies {
  set: string;
  provisional: true;
  /** `lane` and `recoveryHours` are present from policy set @3, the terms of a standing outcome from @4. */
  settlement: { id: typeof SETTLEMENT_POLICY | typeof LANE_SETTLEMENT_POLICY | typeof STANDING_SETTLEMENT_POLICY; summary: string; lane?: Lane; recoveryHours?: number } & Partial<StandingTerms>;
  fallback: { id: typeof FALLBACK_POLICY | typeof TIMEOUT_POLICY | typeof STANDING_TIMEOUT_POLICY; availableAt: string; summary: string; limitations: string[] };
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

/** The committed terms of a standing outcome (@4); null for earlier agreements, where only a reviewer's signature settles. */
export function standingTerms(policies: Policies | null): StandingTerms | null {
  const settlement = policiesOf(policies)?.settlement;
  if (settlement?.id !== STANDING_SETTLEMENT_POLICY) return null;
  const { lane = "judgment", attestor = null, reviewed = true, proposalHours = PROPOSAL_HOURS, silenceAccepts = false, release = false } = settlement;
  return { lane, attestor, reviewed, proposalHours, silenceAccepts, release };
}

/** The committed rule for unresolved entries (lib/competitive/selection.ts). */
export function selectionRuleOf(policies: Policies | null) { return policiesOf(policies)?.selection ? "outcome-impact@1" as const : "unresolved-blocks@1" as const; }

/**
 * The policy terms written into a manifest at commitment. A profile of version 4 seals @4. The terms of generation 3 (@3) and 2
 * (@2) are reproduced only for agreements on those profiles, which this build no longer commits (test fixtures use them).
 */
export function agreementPolicies(draft: AgreementDraft, profile: { version: number; attestor?: string | null } = { version: 4 }): Policies {
  const current = profile.version >= 4;
  const lanes = profile.version >= 3;
  const { backupEnd, terminalEnd } = stageBoundaries({ ...draft, recoveryHours: lanes ? RECOVERY_HOURS : undefined });
  const availableAt = new Date(Number(lanes ? terminalEnd : backupEnd) * 1000).toISOString();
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
  const selecting = { id: SELECTION_POLICY, unresolvedRefund: true,
    summary: "An unresolved verification result blocks selection only when it could change the outcome under the committed rule and tie-break. When results that could change the outcome are declared unrecoverable, a reviewer may authorize an unresolved-verification refund to the sponsor, recorded separately from a no-winner refund.",
  } as const;
  if (current) {
    const reviewed = Boolean(draft.primaryReviewerId);
    return { set: POLICY_SET, provisional: true, ...standingPolicies(draft, lane, availableAt, profile.attestor ?? null), participation: shared.participation,
      selection: { ...selecting, summary: `A check that cannot be completed holds the outcome up only if its result could change it under the selection rule. ${reviewed ? "If a reviewer then declares it beyond repair"
        : "If it is still not completed 48 hours after the challenge window"}, the reward goes back to the sponsor. That is recorded as a check that could not be completed, not as failed work.` },
      correction: { ...shared.correction, summary: reviewed
        ? "From the challenge window on, the reviewer whose turn it is can set aside an automatic result that is demonstrably wrong, and the check runs again on the same files. They can also declare that it cannot be completed. They cannot set a result themselves. Every result and correction is kept."
        : "This agreement has no reviewers, so nobody can correct an automatic result. A check that a participant contests runs once more on the same files. Every result is kept." } };
  }
  if (lanes) return {
    set: LANE_POLICY_SET,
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
    selection: selecting,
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

/** Settlement and fallback under @4, in words that say who can move the reward, when, and what nobody guarantees. */
function standingPolicies(draft: AgreementDraft, lane: Lane, availableAt: string, attestor: string | null): Pick<Policies, "settlement" | "fallback"> {
  const reviewed = Boolean(draft.primaryReviewerId);
  const mode = draft.participation?.mode ?? "open";
  const automatic = (draft.criteria ?? []).some(item => item.method !== "sponsor-review@1");
  const human = (draft.criteria ?? []).some(item => item.method === "sponsor-review@1");
  // Silence can accept work of a participant the sponsor chose, or work that automatic checks vouch for. Never in a competition.
  const silenceAccepts = human && (mode === "assigned" || (mode === "claim" && automatic));
  const release = mode !== "open" && attestor !== null;
  const deciding = lane === "objective" ? "The automatic checks and the selection rule decide the outcome."
    : draft.selection?.method === "sponsor-choice" ? "The sponsor chooses among the submissions that meet every requirement, for the stated reasons." : "The sponsor decides what the automatic checks cannot.";
  const silence = !human ? "" : silenceAccepts ? ` What the sponsor leaves undecided in the review window counts as accepted${automatic ? ", if the submission passed every automatic check" : ""}. A request for changes counts as a decision.`
    : " What the sponsor leaves undecided in the review window goes to the reviewers.";
  const contested = reviewed ? "A participant can contest a result in the challenge window, and a reviewer rules on it. A challenge without a ruling lapses 48 hours after the window, and the contested result stands."
    : "A participant can contest an automatic result in the challenge window. The check then runs once more, and that result stands, because this agreement has no reviewers.";
  const settling = reviewed ? `Once the outcome is final, a reviewer can sign it, and the reward moves at once: ${lane === "objective" ? "either reviewer, for five days after the challenge window" : "the primary reviewer for 24 hours after the challenge window, the backup for the next 24, then each for another 36 hours in the same order"}.` : "";
  const standing = attestor ? `${reviewed ? "If they stay silent, the outcome stands" : "Once the outcome is final, it stands"}: Vector's attestor signs it and announces it on chain, and 48 hours later anyone can send the payment or refund. Normally the attestor sends that too, so the winner needs no ether.${reviewed ? " Until then a reviewer can still settle instead." : ""}`
    : lane === "judgment" ? "If they stay silent, the sponsor can sign the payment to the winner. It is announced on chain, and 48 hours later anyone can send it." : "";
  const releasing = release ? " The sponsor can also have accepted work paid at once, together with the attestor, unless somebody else has submitted or is working on the task." : "";
  const limitations = [
    ...(attestor ? [`The escrow cannot check that a signed outcome is right. Whoever has the attestor's key (${attestor}) could announce a payment to themselves. The attestor watches for announcements that it did not sign and cancels them. ${
      reviewed ? "A reviewer can also settle the right outcome before the 48 hours end. If neither happens, the wrong payment goes through."
        : "Without reviewers, the reward then returns to the sponsor, even if there is a winner. If the attestor is not running, the wrong payment goes through."}`]
      : [`This agreement names no attestor. ${lane === "objective" ? "If both reviewers fail to act for five days after the challenge window, a valid winner goes unpaid." : "If the sponsor does not sign and both reviewers fail to act for five days after the challenge window, a valid winner goes unpaid."}`]),
    ...(reviewed ? ["A dishonest reviewer could sign a wrong outcome in their turn, and it would execute at once. The sponsor appoints the reviewers. Check them before you take part."]
      : ["Nobody can overrule an automatic result. Contesting it only repeats the check."]),
    ...(automatic ? ["If a check cannot be completed and its result could change the outcome, the reward goes back to the sponsor."] : []),
    ...(lane === "judgment" ? [`A participant whose work was wrongly rejected needs a reviewer who acts.${silenceAccepts ? "" : " If the sponsor leaves a decision open and both reviewers stay silent, the reward returns to the sponsor, whatever was submitted."}`] : []),
  ];
  return {
    settlement: { id: STANDING_SETTLEMENT_POLICY, lane, recoveryHours: RECOVERY_HOURS, proposalHours: PROPOSAL_HOURS, attestor, reviewed, silenceAccepts, release,
      summary: [`${deciding}${silence}`, contested, settling, `${standing}${releasing}`].map(item => item.trim()).filter(Boolean).join(" ") },
    fallback: { id: STANDING_TIMEOUT_POLICY, availableAt,
      summary: `If nothing was announced or settled by ${availableAt.slice(0, 10)} at ${availableAt.slice(11, 16)} UTC, anyone can return the full reward to the sponsor. That says nothing about the submissions. After an announcement, this is only possible 30 days after the payment could have been sent.`,
      limitations },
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
