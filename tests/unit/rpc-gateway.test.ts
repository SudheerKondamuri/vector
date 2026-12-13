/** The hosted test chain's public RPC gateway passes only wallet calls; Anvil's control and signing methods are refused. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
// @ts-expect-error -- plain ESM script without type declarations
import { gateway, limiter, screen } from "../../scripts/rpc-gateway.mjs";

describe("rpc gateway", () => {
  let upstream: Server, proxy: Server, url = "";
  const seen: string[] = [];
  beforeAll(async () => {
    upstream = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const calls = JSON.parse(body) as { id: number; method: string }[];
      seen.push(...calls.map(call => call.method));
      response.end(JSON.stringify(calls.map(call => ({ jsonrpc: "2.0", id: call.id, result: call.method === "eth_chainId" ? "0x7a69" : "0x1" }))));
    });
    await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
    proxy = gateway({ upstream: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, perMinute: 8, env: {} });
    await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  });
  afterAll(() => { proxy.close(); upstream.close(); });
  const post = (body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("refuses test-control and account-signing methods without forwarding them", () => {
    for (const method of ["anvil_setBalance", "anvil_mine", "evm_increaseTime", "evm_revert", "hardhat_setBalance", "eth_sendTransaction", "eth_sign", "eth_signTypedData_v4", "personal_sign", "anvil_impersonateAccount", "debug_traceTransaction"]) {
      expect(screen({ jsonrpc: "2.0", id: 1, method }).items[0].answer.error.code).toBe(-32601);
    }
    expect(screen({ jsonrpc: "2.0", id: 1, method: "eth_accounts" }).items[0].answer.result).toEqual([]);
    expect(screen({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: ["0x"] }).items[0].forward).toBeDefined();
    expect(screen([]).error).toBeDefined();
    expect(screen(Array.from({ length: 51 }, (_, id) => ({ jsonrpc: "2.0", id, method: "eth_chainId" }))).error).toBeDefined();
  });

  it("forwards allowed calls, answers refused ones in place within a batch, and rate-limits per client", async () => {
    const single = await (await post({ jsonrpc: "2.0", id: 7, method: "eth_chainId" })).json();
    expect(single).toEqual({ jsonrpc: "2.0", id: 7, result: "0x7a69" });
    const batch = await (await post([
      { jsonrpc: "2.0", id: 1, method: "eth_blockNumber" },
      { jsonrpc: "2.0", id: 2, method: "anvil_setBalance", params: [] },
      { jsonrpc: "2.0", id: 3, method: "eth_getBalance", params: [] },
    ])).json();
    expect(batch.map((item: { id: number }) => item.id)).toEqual([1, 2, 3]);
    expect(batch[1].error.code).toBe(-32601);
    expect(seen).not.toContain("anvil_setBalance");
    expect((await fetch(url)).status).toBe(405);
    const statuses = [];
    // 4 calls used so far (one single, a batch of 3). Forged forwarding headers do not buy a new allowance.
    for (let i = 0; i < 5; i += 1) {
      statuses.push((await fetch(url, { method: "POST", headers: { "x-forwarded-for": `198.51.100.${i}` }, body: JSON.stringify({ jsonrpc: "2.0", id: i, method: "eth_chainId" }) })).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 429]);
  });

  it("limits each client and the total, without letting a limited client use up the total", () => {
    let time = 0;
    const limited = limiter({ perMinute: 5, totalPerMinute: 12, now: () => time });
    expect(limited("a", 5)).toBe(false);
    expect(limited("a", 1)).toBe(true);
    expect(limited("a", 50)).toBe(true);
    expect(limited("b", 5)).toBe(false);
    expect(limited("c", 2)).toBe(false);
    expect(limited("d", 1)).toBe(true); // total reached
    time = 60_000;
    expect(limited("a", 5)).toBe(false);
  });

  it("uses the trusted proxy's entry, not one the client prepended", async () => {
    const trusted = gateway({ upstream: "http://127.0.0.1:1", perMinute: 1, env: { VECTOR_TRUSTED_PROXY_HOPS: "1" } });
    await new Promise<void>(resolve => trusted.listen(0, "127.0.0.1", resolve));
    const call = async (forwarded: string) => (await fetch(`http://127.0.0.1:${(trusted.address() as AddressInfo).port}`, { method: "POST",
      headers: { "x-forwarded-for": forwarded }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_accounts" }) })).status;
    expect(await call("1.1.1.1, 203.0.113.7")).toBe(200);
    expect(await call("2.2.2.2, 203.0.113.7")).toBe(429);
    expect(await call("2.2.2.2, 203.0.113.8")).toBe(200);
    trusted.close();
  });
});
