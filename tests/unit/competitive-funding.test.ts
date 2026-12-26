import { describe, expect, it } from "vitest";
import { handleCompetitiveRequest } from "../../lib/competitive/http";
import { fundingKey, settlementEnabled, testPolicy, testPolicyV3, testPolicyV4 } from "../../lib/competitive/funding";
import { settlementProfile } from "../../lib/competitive/validation";

describe("competitive funding boundary", () => {
  it("uses different escrow keys for different sponsors and immutable manifests", () => {
    const wallet = `0x${"12".repeat(20)}` as const;
    const first = fundingKey(wallet, "ab".repeat(32));
    expect(first).toMatch(/^0x[0-9a-f]{64}$/);
    expect(first).not.toEqual(fundingKey(wallet, "b0".repeat(32)));
    expect(first).not.toEqual(fundingKey(`0x${"21".repeat(20)}`, "ab".repeat(32)));
  });

  it("settles only registered profiles with exactly the disclosed rules", () => {
    expect(settlementEnabled(testPolicy)).toBe(true);
    expect(settlementEnabled({ ...testPolicy, chainId: 84532 })).toBe(false);
    expect(settlementEnabled({ ...testPolicy, id: "fixture-only" })).toBe(false);
    expect(settlementEnabled({ ...testPolicy, version: 1 })).toBe(false); // v1 agreements fail closed in this build
    expect(settlementEnabled({ ...testPolicy, payoutRule: `${testPolicy.payoutRule} Edited.` })).toBe(false);
  });

  it("builds the settlement profile from the registry, not from deployment-supplied rule text", () => {
    const addresses = { contractAddress: `0x${"aB".repeat(20)}`, tokenAddress: `0x${"Cd".repeat(20)}` };
    const local = settlementProfile(JSON.stringify({ id: "local-competitive", version: 4, chainId: 31337, ...addresses }));
    expect(local).toMatchObject({ ...testPolicyV4, attestor: null, contractAddress: addresses.contractAddress.toLowerCase() });
    expect(settlementProfile(JSON.stringify({ id: "base-sepolia-competitive", version: 4, chainId: 84532, ...addresses }))?.chainId).toBe(84532);
    // The attestor is the deployment's choice, but never one of the contracts or the zero address.
    const attestor = `0x${"eF".repeat(20)}`;
    const current = { id: "local-competitive", version: 4, chainId: 31337, ...addresses };
    expect(settlementProfile(JSON.stringify({ ...current, attestor }))).toMatchObject({ attestor: attestor.toLowerCase() });
    for (const bad of [addresses.contractAddress, addresses.tokenAddress, `0x${"0".repeat(40)}`, "0x12", 7]) {
      expect(() => settlementProfile(JSON.stringify({ ...current, attestor: bad }))).toThrow(/settlement profile is invalid/);
    }
    for (const bad of [{ id: "local-competitive", version: 4, chainId: 84532 }, { id: "local-competitive", version: 1, chainId: 31337 }, { id: "local-competitive", version: 3, chainId: 84532 },
      { id: "base-sepolia-competitive", version: 4, chainId: 8453 }, { ...testPolicyV3 }, { ...testPolicyV4 }]) {
      expect(() => settlementProfile(JSON.stringify({ ...bad, ...addresses }))).toThrow(/settlement profile is invalid/);
    }
    // Profiles of earlier generations are settle-only: a deployment can no longer commit against them, and is told what to do.
    for (const version of [2, 3]) for (const earlier of [{ id: "local-competitive", chainId: 31337 }, { id: "base-sepolia-competitive", chainId: 84532 }]) {
      expect(() => settlementProfile(JSON.stringify({ ...earlier, version, ...addresses }))).toThrow(/names the escrow of an earlier release.*"Upgrading" in docs\/DEPLOYMENT\.md/);
    }
  });

  it("keeps anonymous discovery closed", async () => {
    const response = await handleCompetitiveRequest(new Request("http://127.0.0.1:3000/api/marketplace/v2/discovery"));
    expect(response.status).toBe(401);
  });
});
