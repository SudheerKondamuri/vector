import { describe, expect, it } from "vitest";
import { handleCompetitiveRequest } from "../../lib/competitive/http";
import { localCompetitionProfile, fundingKey } from "../../lib/competitive/funding";

describe("competitive funding boundary", () => {
  it("uses different escrow keys for different sponsors and immutable manifests", () => {
    const wallet = `0x${"12".repeat(20)}` as const;
    const first = fundingKey(wallet, "ab".repeat(32));
    expect(first).toMatch(/^0x[0-9a-f]{64}$/);
    expect(first).not.toEqual(fundingKey(wallet, "b0".repeat(32)));
    expect(first).not.toEqual(fundingKey(`0x${"21".repeat(20)}`, "ab".repeat(32)));
  });

  it("permits the fixture policy only on the disposable local chain", () => {
    const profile = { id: "local-competitive-v1", version: 1, chainId: 31337 };
    expect(localCompetitionProfile(profile)).toBe(true);
    expect(localCompetitionProfile({ ...profile, chainId: 84532 })).toBe(false);
    expect(localCompetitionProfile({ ...profile, id: "fixture-only" })).toBe(false);
  });

  it("keeps anonymous discovery closed", async () => {
    const response = await handleCompetitiveRequest(new Request("http://127.0.0.1:3000/api/marketplace/v2/discovery"));
    expect(response.status).toBe(401);
  });
});
