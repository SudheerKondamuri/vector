/**
 * Escrow contract generations this build can settle, and the identity check for a configured escrow address.
 *
 * A committed agreement names its settlement profile, and the profile names a contract generation. The generation fixes
 * how the agreement's terminal recovery works, so an agreement keeps the semantics it was committed under even after a
 * newer contract is deployed (an existing agreement is never moved to a new contract):
 *
 * - generation 1 (`local-competitive-v1`, local Anvil only): `recoverUnresolved`, open 30 days after the backup
 *   reviewer's window, status 4 "Unresolved". Settle-only: new agreements cannot be committed against it.
 * - generation 2 (`vector-competition-escrow/2`): `refundAfterReviewerTimeout`, open when the backup reviewer's window
 *   ends, status 4 "TimeoutRefunded" (policy sponsor-refund-after-reviewer-timeout@1). Settle-only since policy set @3.
 * - generation 3 (`vector-competition-escrow/3`): the lane (objective or judgment) is bound at funding; a 72-hour
 *   recovery period follows the 48-hour authorization period; `refundAfterAuthorizationTimeout` opens 5 days after the
 *   challenge window; status 5 "UnresolvedRefunded" is a reviewer-authorized unresolved-verification refund. Settle-only
 *   since policy set @4.
 * - generation 4 (`vector-competition-escrow/4`): an outcome signed by the agreement's attestor (or, without one, by the
 *   sponsor) is announced on chain and executable after 48 hours unless a reviewer settles first; `refundAfterTimeout` opens
 *   5 days after the challenge window without an announcement, or 30 days after an announced outcome became executable.
 *
 * `escrowCodeMatches` compares deployed runtime code with lib/competitive/escrow-code.json, generated from the contract
 * sources by scripts/escrow-code.mjs, ignoring only the CBOR metadata trailer and the immutable token slots, which must
 * hold the configured token address.
 */
import { encodeFunctionData, parseAbi, type Hex } from "viem";
import { FALLBACK_POLICY, STANDING_TIMEOUT_POLICY, TIMEOUT_POLICY } from "./policies.ts";
import escrowCode from "./escrow-code.json" with { type: "json" };

const DAY = BigInt(86_400);

export type GenerationNumber = 1 | 2 | 3 | 4;
export interface ContractGeneration {
  generation: GenerationNumber;
  /** The contract's VERSION() constant, or null for generation 1, which has none. */
  version: string | null;
  fallbackPolicy: string;
  fallbackFunction: "recoverUnresolved" | "refundAfterReviewerTimeout" | "refundAfterAuthorizationTimeout" | "refundAfterTimeout";
  /** The EIP-712 domain version of signed resolutions. */
  domainVersion: "1" | "3" | "4";
  /** Seconds after the challenge window ends when the terminal recovery opens (generation 4: unless an outcome was announced). */
  fallbackDelay: bigint;
  fallbackSummary: string;
}

export const CONTRACT_GENERATIONS: Record<GenerationNumber, ContractGeneration> = {
  1: { generation: 1, version: null, fallbackPolicy: "legacy-unresolved-recovery@1", fallbackFunction: "recoverUnresolved", domainVersion: "1",
    fallbackDelay: DAY * BigInt(32),
    fallbackSummary: "Agreement committed under escrow generation 1: 30 days after the backup reviewer's window, anyone may return unadjudicated funds to the sponsor." },
  2: { generation: 2, version: "vector-competition-escrow/2", fallbackPolicy: FALLBACK_POLICY, fallbackFunction: "refundAfterReviewerTimeout", domainVersion: "1",
    fallbackDelay: DAY * BigInt(2),
    fallbackSummary: "When both reviewer windows end without settlement, anyone may return the reward to the sponsor (no eligibility ruling)." },
  3: { generation: 3, version: "vector-competition-escrow/3", fallbackPolicy: TIMEOUT_POLICY, fallbackFunction: "refundAfterAuthorizationTimeout", domainVersion: "3",
    fallbackDelay: DAY * BigInt(5),
    fallbackSummary: "When neither the authorization period nor the recovery period ends in an executed settlement, anyone may return the reward to the sponsor (no eligibility ruling)." },
  4: { generation: 4, version: "vector-competition-escrow/4", fallbackPolicy: STANDING_TIMEOUT_POLICY, fallbackFunction: "refundAfterTimeout", domainVersion: "4",
    fallbackDelay: DAY * BigInt(5),
    fallbackSummary: "When no outcome was announced or settled within five days after the challenge window, anyone may return the reward to the sponsor (no eligibility ruling)." },
};

/** The generation of a settlement profile version (profile version N runs contract generation N). */
export function contractGeneration(profile: { version: number }): ContractGeneration {
  const generation = CONTRACT_GENERATIONS[profile.version as GenerationNumber];
  if (!generation) throw new Error(`No escrow contract generation for settlement profile version ${profile.version}.`);
  return generation;
}

const recoveryAbi = parseAbi(["function recoverUnresolved(bytes32 id)", "function refundAfterReviewerTimeout(bytes32 id)", "function refundAfterAuthorizationTimeout(bytes32 id)",
  "function refundAfterTimeout(bytes32 id)"]);

/** The terminal recovery transaction of the agreement's own contract generation. */
export function fallbackTransaction(profile: { version: number; contractAddress: string }, escrowKey: Hex) {
  const { fallbackFunction } = contractGeneration(profile);
  return { to: profile.contractAddress, data: encodeFunctionData({ abi: recoveryAbi, functionName: fallbackFunction, args: [escrowKey] }) };
}

/** Runtime code without the CBOR metadata trailer, whose byte length is the code's final two bytes. */
export function stripMetadata(hex: string): string {
  const code = hex.replace(/^0x/, "").toLowerCase();
  if (code.length < 4) return code;
  const length = parseInt(code.slice(-4), 16);
  const end = code.length - 4 - length * 2;
  return end > 0 ? code.slice(0, end) : code;
}

/**
 * Whether deployed runtime code is the registered contract of this generation, constructed with `token`.
 * Every immutable slot must hold the token address; every other byte must equal the compiled code.
 */
export function escrowCodeMatches(generation: GenerationNumber, deployed: string, token: string): boolean {
  const expected = escrowCode.generations.find(item => item.generation === generation);
  if (!expected || !/^0x[0-9a-fA-F]*$/.test(deployed) || !/^0x[0-9a-fA-F]{40}$/.test(token)) return false;
  let code = stripMetadata(deployed);
  if (code.length !== expected.runtime.length) return false;
  const slot = token.slice(2).toLowerCase().padStart(64, "0");
  for (const { start, length } of expected.immutables) {
    if (length !== 32 || code.slice(start * 2, (start + length) * 2) !== slot) return false;
    code = code.slice(0, start * 2) + "00".repeat(length) + code.slice((start + length) * 2);
  }
  return code === expected.runtime;
}
