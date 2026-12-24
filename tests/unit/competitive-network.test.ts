/** What browser wallets are told about the settlement chain (lib/competitive/network.ts). */
import { describe, expect, it } from "vitest";
import { configurationReport } from "../../lib/competitive/config";
import { profileSetting, testPolicyV4 } from "../../lib/competitive/funding";
import { publicRpc, walletNetwork } from "../../lib/competitive/network";

const escrow = `0x${"1".repeat(40)}`, token = `0x${"2".repeat(40)}`;
const local = { VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: profileSetting(testPolicyV4, escrow, token), VECTOR_COMPETITIVE_RPC_URL: "http://127.0.0.1:8545" };

describe("the network that wallets are told about", () => {
  it("names the chain, an address to reach it, the token, and where test funds come from", () => {
    expect(walletNetwork({})).toBeNull();
    expect(walletNetwork({ ...local, VECTOR_COMPETITIVE_TOKEN_DISPLAY: '{"symbol":"TEST","decimals":6}' })).toEqual({
      chainId: 31337, name: "Vector test chain", rpcUrl: "http://127.0.0.1:8545", explorer: null, token: { address: token, symbol: "TEST", decimals: 6 }, funds: expect.stringContaining("whoever runs this deployment") });
  });

  it("never gives out the address that Vector itself uses, except on this machine", () => {
    const provider = { VECTOR_COMPETITIVE_RPC_URL: "https://base-sepolia.example.com/v2/provider-key" };
    expect(publicRpc(84532, provider)).toBe("https://sepolia.base.org");
    expect(publicRpc(31337, provider)).toBeNull();
    expect(publicRpc(31337, { VECTOR_COMPETITIVE_RPC_URL: "http://chain:8545" })).toBeNull();
    expect(publicRpc(31337, {})).toBeNull();
    expect(JSON.stringify(walletNetwork({ ...local, ...provider }))).not.toContain("provider-key");
  });

  it("uses the address that the operator names, if it is safe to publish", () => {
    expect(publicRpc(31337, { ...local, VECTOR_PUBLIC_RPC_URL: " https://vector.example.com/rpc " })).toBe("https://vector.example.com/rpc");
    expect(publicRpc(84532, { VECTOR_PUBLIC_RPC_URL: "http://localhost:9000/rpc" })).toBe("http://localhost:9000/rpc");
    for (const wrong of ["http://vector.example.com/rpc", "https://user:secret@vector.example.com", "vector.example.com", "ftp://127.0.0.1"]) {
      expect(() => publicRpc(31337, { VECTOR_PUBLIC_RPC_URL: wrong }), wrong).toThrow(/must be an https address/);
    }
  });

  it("is checked with the other settings, and mentioned when wallets are left without an address", () => {
    const note = expect.stringContaining("VECTOR_PUBLIC_RPC_URL is not set");
    expect(configurationReport({ ...local, VECTOR_PUBLIC_RPC_URL: "https://user:secret@vector.example.com" }).problems).toEqual(expect.arrayContaining([expect.stringMatching(/^VECTOR_PUBLIC_RPC_URL(?!.*secret)/)]));
    expect(configurationReport(local).notes).not.toContainEqual(note);
    expect(configurationReport({ ...local, VECTOR_COMPETITIVE_RPC_URL: "https://rpc.example.com" }).notes).toContainEqual(note);
  });
});
