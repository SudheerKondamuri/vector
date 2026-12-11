#!/usr/bin/env node
/**
 * Public JSON-RPC gateway for a hosted test chain (Anvil). Browser wallets need an RPC URL to read the chain and
 * broadcast transactions they signed; Anvil itself also answers test-control methods (anvil_*, evm_*: set balances,
 * move time, impersonate accounts) and signs for its unlocked accounts (eth_sendTransaction, eth_sign). Only the
 * read and raw-broadcast methods a wallet needs pass through; everything else is refused. Requests are size- and
 * rate-limited per client address.
 *
 *   VECTOR_RPC_UPSTREAM=http://anvil:8545 node scripts/rpc-gateway.mjs      (listens on 0.0.0.0:8546)
 */
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const ALLOWED_METHODS = new Set([
  "eth_chainId", "net_version", "web3_clientVersion", "eth_syncing", "eth_blockNumber", "eth_gasPrice", "eth_maxPriorityFeePerGas",
  "eth_feeHistory", "eth_getBalance", "eth_getCode", "eth_getStorageAt", "eth_getTransactionCount", "eth_call", "eth_estimateGas",
  "eth_getBlockByNumber", "eth_getBlockByHash", "eth_getTransactionByHash", "eth_getTransactionReceipt", "eth_getLogs",
  "eth_sendRawTransaction",
]);
const MAX_BODY = 256 * 1024;
const MAX_BATCH = 50;

const failure = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** Splits a parsed request into calls to forward and immediate answers. `eth_accounts` answers empty: no unlocked accounts are exposed. */
export function screen(parsed) {
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  if (!calls.length || calls.length > MAX_BATCH) return { error: failure(null, -32600, `A batch holds 1 to ${MAX_BATCH} calls.`) };
  return {
    batch: Array.isArray(parsed),
    items: calls.map(call => {
      if (!call || typeof call !== "object" || call.jsonrpc !== "2.0" || typeof call.method !== "string") return { answer: failure(call?.id, -32600, "Invalid request.") };
      if (call.method === "eth_accounts") return { answer: { jsonrpc: "2.0", id: call.id ?? null, result: [] } };
      if (!ALLOWED_METHODS.has(call.method)) return { answer: failure(call.id, -32601, `Method ${call.method.slice(0, 60)} is not available on this endpoint.`) };
      return { forward: call };
    }),
  };
}

export function gateway({ upstream, perMinute = 600 }) {
  const usage = new Map();
  const limited = address => {
    const minute = Math.floor(Date.now() / 60_000);
    const entry = usage.get(address);
    if (!entry || entry.minute !== minute) { usage.set(address, { minute, count: 1 }); if (usage.size > 10_000) usage.clear(); return false; }
    return ++entry.count > perMinute;
  };
  return createServer(async (request, response) => {
    const reply = (status, body, headers = {}) => { if (!response.destroyed) response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body)); };
    if (request.method === "OPTIONS") { response.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" }).end(); return; }
    if (request.method !== "POST") return reply(405, failure(null, -32600, "Use POST."));
    // Behind Caddy, the first X-Forwarded-For entry is the client (Caddy replaces client-supplied values).
    const client = String(request.headers["x-forwarded-for"] ?? request.socket.remoteAddress ?? "").split(",")[0].trim();
    if (limited(client)) return reply(429, failure(null, -32005, "Rate limit exceeded."), { "retry-after": "60" });
    const chunks = [];
    let size = 0;
    for await (const chunk of request) { size += chunk.length; if (size > MAX_BODY) return reply(413, failure(null, -32600, "Request too large.")); chunks.push(chunk); }
    let parsed;
    try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return reply(400, failure(null, -32700, "Parse error.")); }
    const screened = screen(parsed);
    if (screened.error) return reply(400, screened.error);
    const forward = screened.items.filter(item => item.forward).map(item => item.forward);
    let results = [];
    if (forward.length) {
      try {
        const upstreamResponse = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(forward), signal: AbortSignal.timeout(15_000) });
        results = await upstreamResponse.json();
        if (!Array.isArray(results)) results = [results];
      } catch { return reply(502, failure(null, -32603, "The chain is unavailable.")); }
    }
    let next = 0;
    const answers = screened.items.map(item => item.answer ?? results[next++] ?? failure(item.forward.id, -32603, "No response."));
    reply(200, screened.batch ? answers : answers[0], { "access-control-allow-origin": "*" });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const upstream = process.env.VECTOR_RPC_UPSTREAM;
  if (!upstream) { process.stderr.write("Set VECTOR_RPC_UPSTREAM (for example http://anvil:8545).\n"); process.exit(2); }
  const server = gateway({ upstream, perMinute: Number(process.env.VECTOR_RPC_PER_MINUTE || 600) });
  server.listen(Number(process.env.PORT || 8546), "0.0.0.0", () => process.stdout.write(`RPC gateway listening on ${server.address().port}\n`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close(() => process.exit(0)));
}
