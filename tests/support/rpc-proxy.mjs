import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

/**
 * A loopback JSON-RPC forwarder placed between one web process and the disposable chain.
 * Tests set `state.delayMs` to simulate a slow provider and read `state.calls` to count requests.
 */
export async function rpcProxy(target) {
  const state = { delayMs: 0, calls: 0 };
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    try {
      const parsed = JSON.parse(body.toString("utf8"));
      state.calls += Array.isArray(parsed) ? parsed.length : 1;
    } catch { state.calls += 1; }
    if (state.delayMs) await delay(state.delayMs);
    try {
      const upstream = await fetch(target, { method: "POST", headers: { "content-type": "application/json" }, body });
      const payload = Buffer.from(await upstream.arrayBuffer());
      if (!response.destroyed) response.writeHead(upstream.status, { "content-type": "application/json" }).end(payload);
    } catch {
      if (!response.destroyed) response.writeHead(502).end();
    }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    state,
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}
