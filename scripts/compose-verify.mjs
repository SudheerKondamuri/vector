#!/usr/bin/env node
/**
 * Builds and runs the production Docker Compose stack (docker-compose.yml) against a disposable local Anvil chain,
 * then checks it end to end: readiness, sign-in, task commitment and funding, an agent submission verified by the
 * containerized worker (including node-test@1 in a sandbox started through the host's Docker), settlement on chain
 * and reconciliation. Everything is removed afterwards (containers, volumes, chain, scratch files).
 *
 *   node scripts/compose-verify.mjs            build, verify, tear down
 *   node scripts/compose-verify.mjs --keep     leave the stack running and print how to stop it
 *
 * Needs Docker with Compose v2.24+, and anvil (VECTOR_ANVIL_BINARY or on PATH). The sandbox image is
 * node:25-bookworm-slim pinned to the digest present locally (pulled if missing).
 */
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { profileSetting, testPolicyV3 } from "../lib/competitive/funding.ts";
import { ANVIL_MNEMONIC, compile, DEMO_ACCOUNTS, seed } from "./local-fixtures.mjs";

const run = promisify(execFile);
const keep = process.argv.includes("--keep");
const project = `vector-verify-${randomBytes(3).toString("hex")}`;
const scratch = await mkdtemp(join(tmpdir(), "vector-compose-"));
const say = line => process.stdout.write(`${line}\n`);
const step = async (name, work) => { const started = Date.now(); const value = await work(); say(`ok  ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`); return value; };
let anvil;

async function port() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return value;
}
async function until(name, probe, seconds = 120) {
  for (let elapsed = 0; elapsed < seconds * 2; elapsed++) {
    try { const value = await probe(); if (value) return value; } catch { /* still starting */ }
    await delay(500);
  }
  throw new Error(`Timed out waiting for ${name}.`);
}

const [webPort, dbPort, rpcPort] = [await port(), await port(), await port()];
const origin = `http://127.0.0.1:${webPort}`;
const rpcUrl = `http://127.0.0.1:${rpcPort}`;
const envFile = join(scratch, "compose.env");
const compose = (...args) => run("docker", ["compose", "-p", project, "--env-file", envFile, "-f", "docker-compose.yml", "-f", "docker-compose.verify.yml", ...args],
  { maxBuffer: 64 * 1024 * 1024 });

try {
  const chain = createPublicClient({ chain: foundry, transport: http(rpcUrl, { timeout: 3000 }) });
  const deployer = createWalletClient({ account: mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 0 }), chain: foundry, transport: http(rpcUrl) });
  const { tokenAddress, contractAddress } = await step("local chain and escrow generation 3", async () => {
    anvil = spawn(process.env.VECTOR_ANVIL_BINARY || "anvil", ["--host", "127.0.0.1", "--port", String(rpcPort), "--chain-id", "31337", "--silent",
      "--mnemonic", ANVIL_MNEMONIC, "--block-time", "2"], { stdio: "ignore" });
    await until("Anvil", async () => await chain.getChainId() === 31337);
    const [escrow, token] = await compile();
    const deploy = async (artifact, args = []) => (await chain.waitForTransactionReceipt({
      hash: await deployer.deployContract({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}`, args }) })).contractAddress;
    const tokenAddress = await deploy(token);
    const contractAddress = await deploy(escrow, [tokenAddress]);
    await chain.waitForTransactionReceipt({ hash: await deployer.writeContract({ address: tokenAddress, abi: parseAbi(["function mint(address,uint256)"]),
      functionName: "mint", args: [deployer.account.address, 1_000_000_000n] }) });
    return { tokenAddress, contractAddress };
  });

  const sandboxImage = await step("sandbox image pinned by digest", async () => {
    await run("docker", ["image", "inspect", "node:25-bookworm-slim"]).catch(() => run("docker", ["pull", "node:25-bookworm-slim"]));
    const { stdout } = await run("docker", ["image", "inspect", "--format", "{{index .RepoDigests 0}}", "node:25-bookworm-slim"]);
    return `node@${stdout.trim().split("@")[1]}`;
  });
  const snapshots = join(scratch, "evaluator-snapshots");
  await mkdir(snapshots);
  await chmod(snapshots, 0o1777); // the worker runs as uid 1001 inside its container
  const { stdout: dockerGroup } = await run("stat", ["-c", "%g", "/var/run/docker.sock"]);
  const password = randomBytes(18).toString("hex");
  const settings = {
    POSTGRES_PASSWORD: randomBytes(18).toString("hex"), SESSION_SECRET: randomBytes(32).toString("hex"), VECTOR_APP_ORIGIN: origin,
    VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: profileSetting(testPolicyV3, contractAddress, tokenAddress), VECTOR_COMPETITIVE_RPC_URL: rpcUrl,
    VECTOR_COMPETITIVE_TOKEN_DISPLAY: JSON.stringify({ symbol: "TEST", decimals: 6 }), VECTOR_SANDBOX_IMAGE: sandboxImage,
    VECTOR_EVALUATOR_SNAPSHOT_DIR: snapshots, DOCKER_GID: dockerGroup.trim(), VECTOR_DOMAIN: "verify.invalid",
    VERIFY_DB_PORT: String(dbPort), VERIFY_WEB_PORT: String(webPort), EMAIL_PROVIDER: "log",
  };
  await writeFile(envFile, Object.entries(settings).map(([key, value]) => `${key}='${value}'`).join("\n") + "\n", { mode: 0o600 });

  await step("docker compose build and start (db, migrate, web, worker)", async () => {
    // docker build (the image docker-compose.yml names), then start without building.
    await run("docker", ["build", "-q", "-t", "vector-app:local", "."], { maxBuffer: 64 * 1024 * 1024 });
    await compose("up", "-d", "--no-build", "--wait", "--wait-timeout", "240", "db", "migrate", "web", "worker", "sandbox-image");
  });
  const database = `postgresql://vector:${settings.POSTGRES_PASSWORD}@127.0.0.1:${dbPort}/vector`;
  const accounts = DEMO_ACCOUNTS.map((name, addressIndex) => ({ id: `fixture-${name}`, name, email: `${name}@example.test`,
    session: randomBytes(32).toString("base64url"), key: mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex }) }));
  await step("demo accounts", () => seed(database, accounts, password));

  await step("/api/ready reports configuration, database and worker", () => until("readiness", async () => {
    const response = await fetch(`${origin}/api/ready`);
    const body = await response.json();
    return response.ok && body.checks.configuration && body.checks.database && body.checks.worker;
  }, 90));

  const accessPath = join(scratch, "access.json");
  await writeFile(accessPath, JSON.stringify({ origin, rpcUrl, chainId: 31337, tokenAddress, contractAddress,
    accounts: accounts.map((account, index) => ({ email: account.email, password, wallet: account.key.address, anvilIndex: index })) }), { mode: 0o600 });
  const seeded = await step("sponsor commits and funds two tasks through the API (seed script)", async () => {
    const { stdout } = await run(process.execPath, ["scripts/competitive-seed.mjs", accessPath], { maxBuffer: 8 * 1024 * 1024 });
    return JSON.parse(stdout);
  });
  const token = JSON.parse(await readFile(seeded.operators[0].credentialFile, "utf8")).token;
  const agent = async (path, body) => {
    const response = await fetch(`${origin}/api/marketplace/v2${path}`, { method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await response.json();
    if (!response.ok) throw new Error(`${path}: ${response.status} ${data.error ?? JSON.stringify(data)}`);
    return data;
  };
  const submit = async (title, artifacts) => {
    const task = seeded.tasks.find(item => item.title === title);
    if (!task) throw new Error(`The seed did not create "${title}".`);
    const { task: detail } = await agent(`/discovery/${task.id}`);
    await agent(`/discovery/${task.id}/reserve`, { manifestHash: detail.manifestHash });
    const { submission } = await agent(`/discovery/${task.id}/submissions`, { manifestHash: detail.manifestHash,
      artifacts: artifacts.map(item => ({ name: item.name, base64: Buffer.from(item.content).toString("base64") })) });
    return { taskId: task.id, submissionId: submission.id };
  };
  const verified = async ({ submissionId }) => until(`verification of ${submissionId}`, async () => {
    const view = await agent(`/submissions/${submissionId}`);
    if (view.verification?.status === "unresolved") throw new Error(`Verification unresolved: ${view.verification.lastError}`);
    return view.verification?.status === "complete" ? view : null;
  }, 180);

  const summary = JSON.stringify({ customers: [{ customer: "ACME", orders: 2, totalCents: 16800 }, { customer: "GLOBEX", orders: 1, totalCents: 2100 },
    { customer: "INITECH", orders: 1, totalCents: 15000 }] });
  const orders = await submit("Summarize paid orders by customer", [{ name: "summary.json", content: summary }]);
  const ordersView = await step("agent submission verified by the containerized worker", () => verified(orders));
  const receipt = ordersView.receipts.find(item => item.evidenceHash === ordersView.verification.currentEvidence);
  if (!receipt.results.every(item => item.status === "passed")) throw new Error(`Expected every criterion to pass: ${JSON.stringify(receipt.results)}`);

  const patch = ["--- a/slugify.mjs", "+++ b/slugify.mjs", "@@ -1,4 +1,4 @@", " /** Converts a title into a URL slug. */", " export function slugify(text) {",
    "-  return text.toLowerCase().replace(\" \", \"-\");", "+  return text.toLowerCase().replace(/[^a-z0-9\\s-]/g, \"\").trim().split(/\\s+/).join(\"-\");", " }", ""].join("\n");
  const code = await submit("Fix slugify", [{ name: "fix.patch", content: patch }]);
  const codeView = await step("node-test@1 ran in a sandbox started by the worker container through the host's Docker", () => verified(code));
  const codeReceipt = codeView.receipts.find(item => item.evidenceHash === codeView.verification.currentEvidence);
  if (codeReceipt.results[0]?.status !== "passed" || !JSON.stringify(codeReceipt.environment).includes("docker sandbox")) {
    throw new Error(`Expected the sandboxed tests to pass: ${JSON.stringify(codeReceipt.results)}`);
  }

  await step("review, reviewer-signed settlement, payout on chain and reconciliation", async () => {
    const { stdout } = await run(process.execPath, ["scripts/competitive-seed.mjs", accessPath, "--settle", orders.taskId], { maxBuffer: 8 * 1024 * 1024 });
    const settled = JSON.parse(stdout.slice(stdout.indexOf("{")));
    if (settled.settlement !== "paid" || settled.decision !== "pay") throw new Error(`Settlement did not complete: ${stdout.slice(0, 400)}`);
  });
  const { stdout: logs } = await compose("logs", "--no-color", "worker");
  if (/Configuration problem|could not process a job/.test(logs)) throw new Error(`The worker reported problems:\n${logs.slice(-2000)}`);
  say(`\nThe production compose stack passed every check (project ${project}).`);
  if (keep) say(`Left running: ${origin}/workspace (password ${password}). Stop: docker compose -p ${project} --env-file ${envFile} -f docker-compose.yml -f docker-compose.verify.yml down -v`);
} catch (error) {
  process.stderr.write(`\nFAILED: ${error.message}\n`);
  try { process.stderr.write((await compose("logs", "--no-color", "--tail", "60", "web", "worker", "migrate")).stdout.slice(-6000)); } catch { /* no stack */ }
  process.exitCode = 1;
} finally {
  if (!keep || process.exitCode) {
    await compose("down", "-v", "--remove-orphans").catch(() => undefined);
    anvil?.kill("SIGTERM");
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}
