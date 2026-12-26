import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import solc from "solc";
import { decodeFunctionData, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { CONTRACT_GENERATIONS, contractGeneration, escrowCodeMatches, fallbackTransaction, stripMetadata } from "../../lib/competitive/contracts.ts";
import { deployableProfile, LEGACY_SETTLEMENT_PROFILES, registeredProfile, SETTLEMENT_PROFILES } from "../../lib/competitive/policies.ts";
import { settlementEnabled } from "../../lib/competitive/funding.ts";
import { settlementProfile } from "../../lib/competitive/validation.ts";

const TOKEN = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const OTHER = "0x0000000000000000000000000000000000000Bad";

/** The runtime code a deployment would hold: compiled runtime with the token address in every immutable slot. */
function deployedRuntime(source: string, token: string) {
  const path = `contracts/${source}`;
  const output = JSON.parse(solc.compile(JSON.stringify({ language: "Solidity", sources: { [path]: { content: readFileSync(path, "utf8") } }, settings: {
    optimizer: { enabled: true, runs: 200 }, evmVersion: "shanghai",
    outputSelection: { "*": { VectorCompetitionEscrow: ["evm.deployedBytecode.object", "evm.deployedBytecode.immutableReferences"] } },
  } })));
  const built = output.contracts[path].VectorCompetitionEscrow.evm.deployedBytecode;
  let code = built.object as string;
  const slot = token.slice(2).toLowerCase().padStart(64, "0");
  for (const { start, length } of Object.values(built.immutableReferences).flat() as { start: number; length: number }[]) {
    code = code.slice(0, start * 2) + slot + code.slice((start + length) * 2);
  }
  return `0x${code}`;
}

describe("escrow contract identity", () => {
  const v4 = deployedRuntime("src/VectorCompetitionEscrow.sol", TOKEN);
  const v3 = deployedRuntime("legacy/VectorCompetitionEscrowV3.sol", TOKEN);
  const v2 = deployedRuntime("legacy/VectorCompetitionEscrowV2.sol", TOKEN);
  const v1 = deployedRuntime("legacy/VectorCompetitionEscrowV1.sol", TOKEN);

  it("accepts each generation's compiled runtime constructed with the configured token", () => {
    expect(escrowCodeMatches(4, v4, TOKEN)).toBe(true);
    expect(escrowCodeMatches(3, v3, TOKEN)).toBe(true);
    expect(escrowCodeMatches(2, v2, TOKEN)).toBe(true);
    expect(escrowCodeMatches(1, v1, TOKEN)).toBe(true);
    expect(escrowCodeMatches(2, v2, TOKEN.toLowerCase())).toBe(true);
  });

  it("refuses another generation, another token, altered code and non-code", () => {
    expect(escrowCodeMatches(1, v2, TOKEN)).toBe(false);
    expect(escrowCodeMatches(2, v1, TOKEN)).toBe(false);
    expect(escrowCodeMatches(3, v2, TOKEN)).toBe(false);
    expect(escrowCodeMatches(2, v3, TOKEN)).toBe(false);
    expect(escrowCodeMatches(4, v3, TOKEN)).toBe(false);
    expect(escrowCodeMatches(3, v4, TOKEN)).toBe(false);
    expect(escrowCodeMatches(4, v4, OTHER)).toBe(false);
    expect(escrowCodeMatches(3, v3, OTHER)).toBe(false);
    expect(escrowCodeMatches(2, v2, OTHER)).toBe(false);
    const body = stripMetadata(v2);
    const flipped = body.slice(0, 200) + (body[200] === "0" ? "1" : "0") + body.slice(201);
    expect(escrowCodeMatches(2, `0x${flipped}${v2.slice(2 + body.length)}`, TOKEN)).toBe(false);
    expect(escrowCodeMatches(2, `${v2}00`, TOKEN)).toBe(false);
    expect(escrowCodeMatches(2, "0x", TOKEN)).toBe(false);
    expect(escrowCodeMatches(2, "not code", TOKEN)).toBe(false);
  });

  it("ignores only the metadata trailer, so a build with other source paths still matches", () => {
    const metadata = "a2646970667358221220" + "11".repeat(32) + "64736f6c634300081e0033";
    expect(escrowCodeMatches(2, `0x${stripMetadata(v2)}${metadata}`, TOKEN)).toBe(true);
    expect(escrowCodeMatches(3, `0x${stripMetadata(v3)}${metadata}`, TOKEN)).toBe(true);
    expect(escrowCodeMatches(4, `0x${stripMetadata(v4)}${metadata}`, TOKEN)).toBe(true);
  });

  it("keeps lib/competitive/escrow-code.json in step with the contract sources", () => {
    expect(() => execFileSync(process.execPath, ["scripts/escrow-code.mjs", "--check"], { stdio: "pipe" })).not.toThrow();
  }, 60_000);

  it.skipIf(!existsSync("contracts/out/VectorCompetitionEscrow.sol/VectorCompetitionEscrow.json"))("matches the Foundry build used by the deploy script", () => {
    const artifact = JSON.parse(readFileSync("contracts/out/VectorCompetitionEscrow.sol/VectorCompetitionEscrow.json", "utf8"));
    let code = artifact.deployedBytecode.object.replace(/^0x/, "") as string;
    const slot = TOKEN.slice(2).toLowerCase().padStart(64, "0");
    for (const { start, length } of Object.values(artifact.deployedBytecode.immutableReferences ?? {}).flat() as { start: number; length: number }[]) {
      code = code.slice(0, start * 2) + slot + code.slice((start + length) * 2);
    }
    expect(escrowCodeMatches(4, `0x${code}`, TOKEN)).toBe(true);
  });
});

describe("agreement compatibility across contract generations", () => {
  const key = `0x${"ab".repeat(32)}` as const;
  const recovery = parseAbi(["function recoverUnresolved(bytes32 id)", "function refundAfterReviewerTimeout(bytes32 id)", "function refundAfterAuthorizationTimeout(bytes32 id)", "function refundAfterTimeout(bytes32 id)"]);

  it("keeps agreements of generations 1 to 3 settleable with their committed rules", () => {
    for (const [version, generation] of [[1, CONTRACT_GENERATIONS[1]], [2, CONTRACT_GENERATIONS[2]], [3, CONTRACT_GENERATIONS[3]]] as const) {
      const legacy = LEGACY_SETTLEMENT_PROFILES.find(item => item.version === version)!;
      expect(registeredProfile(legacy)).toEqual(legacy);
      expect(settlementEnabled(legacy)).toBe(true);
      expect(settlementEnabled({ ...legacy, escalationRule: "edited" })).toBe(false);
      // Generations 1 and 2 never gain a recovery period, and generation 3 keeps its own.
      expect(settlementEnabled({ ...legacy, recoveryHours: version === 3 ? 73 : 72 })).toBe(false);
      expect(contractGeneration(legacy)).toBe(generation);
    }
    const current = SETTLEMENT_PROFILES[0];
    expect(settlementEnabled(current)).toBe(true);
    expect(settlementEnabled({ ...current, recoveryHours: 1 })).toBe(false);
    expect(contractGeneration(current)).toBe(CONTRACT_GENERATIONS[4]);
  });

  it("uses each agreement's own terminal recovery and timing", () => {
    const v1 = fallbackTransaction({ version: 1, contractAddress: TOKEN }, key);
    const v2 = fallbackTransaction({ version: 2, contractAddress: TOKEN }, key);
    const v3 = fallbackTransaction({ version: 3, contractAddress: TOKEN }, key);
    const v4 = fallbackTransaction({ version: 4, contractAddress: TOKEN }, key);
    expect(decodeFunctionData({ abi: recovery, data: v1.data as `0x${string}` }).functionName).toBe("recoverUnresolved");
    expect(decodeFunctionData({ abi: recovery, data: v2.data as `0x${string}` }).functionName).toBe("refundAfterReviewerTimeout");
    expect(decodeFunctionData({ abi: recovery, data: v3.data as `0x${string}` }).functionName).toBe("refundAfterAuthorizationTimeout");
    expect(decodeFunctionData({ abi: recovery, data: v4.data as `0x${string}` }).functionName).toBe("refundAfterTimeout");
    expect(CONTRACT_GENERATIONS[1].fallbackDelay).toBe(BigInt(32 * 86_400));
    expect(CONTRACT_GENERATIONS[2].fallbackDelay).toBe(BigInt(2 * 86_400));
    expect(CONTRACT_GENERATIONS[3].fallbackDelay).toBe(BigInt(5 * 86_400));
    expect(CONTRACT_GENERATIONS[4].fallbackDelay).toBe(BigInt(5 * 86_400));
    expect([1, 2, 3, 4].map(version => contractGeneration({ version }).domainVersion)).toEqual(["1", "1", "3", "4"]);
    expect(() => contractGeneration({ version: 5 })).toThrow();
  });

  it("never lets a deployment commit new agreements against a legacy profile", () => {
    const setting = (profile: { id: string; version: number; chainId: number }) => JSON.stringify({ ...profile, contractAddress: OTHER, tokenAddress: TOKEN });
    for (const legacy of LEGACY_SETTLEMENT_PROFILES) {
      expect(deployableProfile(legacy)).toBeNull();
      expect(() => settlementProfile(setting({ id: legacy.id, version: legacy.version, chainId: legacy.chainId }))).toThrow(/names the escrow of an earlier release/);
    }
    expect(deployableProfile(SETTLEMENT_PROFILES[0])).not.toBeNull();
    expect(settlementProfile(setting({ id: "local-competitive", version: 4, chainId: 31337 }))).toMatchObject({ id: "local-competitive", version: 4, recoveryHours: 72, attestor: null });
  });
});
