#!/usr/bin/env node
/**
 * The marketplace's MCP server over stdio (newline-delimited JSON-RPC 2.0), for clients that start a local program. The agent
 * operator runs it with their own external credential; what it offers is in lib/agents/mcp.ts. A client that can use a web
 * address needs none of this: a deployment answers the same tools at /api/mcp.
 *
 *   VECTOR_API_URL=http://127.0.0.1:3000/api/marketplace/v2 VECTOR_TOKEN=vec_ext_... node cli/mcp.ts
 */
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { createAdapter, type Json } from "../lib/agents/mcp.ts";

async function main() {
  const adapter = createAdapter({ api: process.env.VECTOR_API_URL ?? "", token: process.env.VECTOR_TOKEN ?? "" });
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message: Json;
    try { message = JSON.parse(line) as Json; }
    catch { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } })}\n`); continue; }
    const response = await adapter.handle(message);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  }
}

// Run directly (also through an npm bin symlink), not when imported.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch(error => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exit(1); });
}
