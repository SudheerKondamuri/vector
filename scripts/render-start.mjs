#!/usr/bin/env node
/**
 * Start command for the Render services in render.yaml. Render can pass another service's private host name but cannot
 * build a URL from it, so this derives the chain settings from VECTOR_CHAIN_HOST and then runs the service.
 *
 *   node scripts/render-start.mjs web | worker | rpc
 *
 * Without VECTOR_CHAIN_HOST (Base Sepolia) the configured VECTOR_COMPETITIVE_RPC_URL is used unchanged.
 */
import { spawn } from "node:child_process";

const COMMANDS = {
  web: ["node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0", "--port", process.env.PORT || "10000"],
  worker: ["worker/competitive.ts"],
  rpc: ["scripts/rpc-gateway.mjs"],
};
const command = COMMANDS[process.argv[2]];
if (!command) { process.stderr.write("Usage: node scripts/render-start.mjs web | worker | rpc\n"); process.exit(2); }
const env = { ...process.env };
const host = env.VECTOR_CHAIN_HOST?.trim();
if (host) {
  env.VECTOR_LOCAL_CHAIN_HOST = host;
  env.VECTOR_COMPETITIVE_RPC_URL = env.VECTOR_RPC_UPSTREAM = `http://${host}:8545`;
}
const child = spawn(process.execPath, command, { stdio: "inherit", env });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.once("error", error => { process.stderr.write(`${error.message}\n`); process.exit(1); });
child.once("exit", (code, signal) => process.exit(signal ? 1 : code ?? 1));
