#!/usr/bin/env node
/**
 * Runs the hosted test chain: Anvil with its state on a volume, the one-time contract setup, and block production.
 *
 * Anvil keeps every block in memory and in its state file, so a block every 2 seconds would exhaust a small server
 * within hours. Here a transaction is mined at once, one confirmation block follows within about 2 seconds, and
 * otherwise one block a minute keeps the chain's clock (which task deadlines use) moving.
 *
 * Environment: ANVIL_MNEMONIC (private; never printed), ANVIL_STATE_FILE (default /data/anvil-state.json),
 * VECTOR_COMPETITIVE_CONFIRMATIONS (as Vector has it).
 */
import { execFile, spawn } from "node:child_process";
import { writeFile, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { ANVIL_MNEMONIC as PUBLIC_MNEMONIC } from "./local-fixtures.mjs";

const READY_FILE = "/tmp/chain-ready"; // the container's health check
const rpcUrl = "http://127.0.0.1:8545";
const mnemonic = process.env.ANVIL_MNEMONIC?.trim().replace(/\s+/g, " ");
if (!mnemonic) { process.stderr.write("Set ANVIL_MNEMONIC (create one with: node scripts/anvil-chain.mjs new).\n"); process.exit(2); }
if (mnemonic === PUBLIC_MNEMONIC && process.env.VECTOR_ALLOW_PUBLIC_MNEMONIC !== "true") {
  process.stderr.write("ANVIL_MNEMONIC is the public test phrase: anyone could sign as this chain's accounts. Create a private one with: node scripts/anvil-chain.mjs new\n");
  process.exit(2);
}

await rm(READY_FILE, { force: true });
const anvil = spawn("anvil", ["--host", "0.0.0.0", "--port", "8545", "--chain-id", "31337", "--mnemonic", mnemonic,
  "--mixed-mining", "--block-time", "60", "--prune-history", "64",
  "--state", process.env.ANVIL_STATE_FILE || "/data/anvil-state.json", "--state-interval", "60", "--silent"], { stdio: "inherit" });
let stopping = false;
anvil.once("error", error => { process.stderr.write(`Could not start Anvil (${error.message}).\n`); process.exit(1); });
anvil.once("exit", code => { if (!stopping) process.stderr.write(`Anvil exited with code ${code}.\n`); process.exit(stopping ? 0 : code || 1); });
// Anvil writes its state when it stops; wait for it.
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stopping = true; anvil.kill("SIGTERM"); });

const rpc = async (method, params = []) => {
  const response = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(10_000) });
  const body = await response.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
};
for (let attempt = 0; ; attempt++) {
  try { await rpc("eth_chainId"); break; } catch { if (attempt > 240) { process.stderr.write("Anvil did not start.\n"); anvil.kill("SIGKILL"); } await delay(500); }
}
try {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ["scripts/anvil-chain.mjs", "setup"],
    { env: { ...process.env, ANVIL_MNEMONIC: mnemonic, VECTOR_COMPETITIVE_RPC_URL: rpcUrl } });
  process.stdout.write(stderr + stdout);
} catch (error) {
  process.stderr.write(`Chain setup failed: ${error.stderr || error.message}\n`);
  stopping = true; anvil.kill("SIGTERM"); await delay(30_000); process.exit(1);
}
// After a restart Anvil knows the state of its last block only, and Vector reads a block below it (the confirmation depth).
for (let blocks = Number(process.env.VECTOR_COMPETITIVE_CONFIRMATIONS) || 2; blocks > 0; blocks--) await rpc("evm_mine");
await writeFile(READY_FILE, "");
while (!stopping) {
  await delay(2000);
  try {
    if ((await rpc("eth_getBlockByNumber", ["latest", false])).transactions.length) await rpc("evm_mine");
  } catch (error) { if (!stopping) process.stderr.write(`Block production: ${error.message}\n`); }
}
