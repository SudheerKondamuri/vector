#!/usr/bin/env node
/**
 * Builds and runs the production Docker Compose stack with its hosted test chain (docker-compose.yml +
 * docker-compose.anvil.yml) and checks it end to end, the way an operator deploys it: one-time chain setup, readiness,
 * sign-in, the demonstration tasks, two deliveries of an agent verified by the containerized worker (one of them with the
 * repository's tests in a sandbox of the separate sandbox service), reviewer-signed settlement paid on chain and
 * reconciled, the public wallet RPC gateway, the faucet, chain state surviving a restart, and recovery from a backup:
 * once with the chain still there, as a public one would be, and once with nothing left. Everything is removed
 * afterwards (containers, volumes, scratch files).
 *
 *   node scripts/compose-verify.mjs            build, verify, tear down
 *   node scripts/compose-verify.mjs --keep     leave the stack running and print how to stop it
 *   node scripts/compose-verify.mjs --reuse-images  verify the images of an earlier run, without building them again
 *   node scripts/compose-verify.mjs --microvm  run submitted code in virtual machines (docker-compose.microvm.yml; needs /dev/kvm)
 *
 * Needs Docker with Compose v2.24+. The sandbox image is node:25-bookworm-slim pinned to the digest present locally.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createPublicClient, http, parseAbi } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { shopOrders, SOLUTIONS, summarizeOrders } from "../tests/support/demo-content.mjs";
import { ANVIL_MNEMONIC, DEMO_ACCOUNTS, seed } from "./local-fixtures.mjs";

const run = promisify(execFile);
const keep = process.argv.includes("--keep");
const microvm = process.argv.includes("--microvm");
const project = `vector-verify-${randomBytes(3).toString("hex")}`;
const scratch = await mkdtemp(join(tmpdir(), "vector-compose-"));
const say = line => process.stdout.write(`${line}\n`);
const step = async (name, work) => { const started = Date.now(); const value = await work(); say(`ok  ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`); return value; };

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

const [webPort, dbPort, rpcPort, gatewayPort] = [await port(), await port(), await port(), await port()];
const origin = `http://127.0.0.1:${webPort}`;
const rpcUrl = `http://127.0.0.1:${rpcPort}`;
const envFile = join(scratch, "compose.env");
const imagesVolume = `${project}-sandbox-images`;
const files = ["-f", "docker-compose.yml", ...(microvm ? ["-f", "docker-compose.microvm.yml"] : []), "-f", "docker-compose.anvil.yml", "-f", "docker-compose.verify.yml"];
const compose = (...args) => run("docker", ["compose", "-p", project, "--env-file", envFile, ...files, ...args], { maxBuffer: 64 * 1024 * 1024 });
/** The backup scripts, as an operator runs them in a checkout whose .env describes this deployment. */
const onHost = async (script, ...args) => (await run(script, args, { maxBuffer: 64 * 1024 * 1024, env: { ...process.env, COMPOSE_PROJECT_NAME: project, COMPOSE_ENV_FILES: envFile,
  COMPOSE_FILE: files.filter(item => item !== "-f").join(":"), COMPOSE_PROFILES: "attestor", VECTOR_BACKUP_PASSPHRASE_FILE: join(scratch, "passphrase") } })).stdout.trim();
const writeSettings = settings => writeFile(envFile, Object.entries(settings).map(([key, value]) => `${key}='${value}'`).join("\n") + "\n", { mode: 0o600 });

try {
  const chain = createPublicClient({ chain: foundry, transport: http(rpcUrl, { timeout: 3000 }) });
  const sandboxImage = await step("sandbox image pinned by digest", async () => {
    await run("docker", ["image", "inspect", "node:25-bookworm-slim"]).catch(() => run("docker", ["pull", "node:25-bookworm-slim"]));
    const { stdout } = await run("docker", ["image", "inspect", "--format", "{{index .RepoDigests 0}}", "node:25-bookworm-slim"]);
    return `node@${stdout.trim().split("@")[1]}`;
  });
  const groupOf = async path => (await run("stat", ["-c", "%g", path])).stdout.trim();
  const password = randomBytes(18).toString("hex");
  // As in the runbook: the settlement profile is unknown until the chain is set up.
  const settings = {
    POSTGRES_PASSWORD: randomBytes(18).toString("hex"), SESSION_SECRET: randomBytes(32).toString("hex"), VECTOR_APP_ORIGIN: origin,
    VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: "pending-chain-setup", VECTOR_COMPETITIVE_RPC_URL: "http://anvil:8545",
    // The seed script signs as the demo accounts, so this disposable check uses the public test mnemonic.
    ANVIL_MNEMONIC, VECTOR_COMPETITIVE_TOKEN_DISPLAY: JSON.stringify({ symbol: "TEST", decimals: 6 }), VECTOR_SANDBOX_IMAGE: sandboxImage,
    ...(microvm ? { KVM_GID: await groupOf("/dev/kvm"), VECTOR_SANDBOX_IMAGES_VOLUME: imagesVolume } : { DOCKER_GID: await groupOf("/var/run/docker.sock") }), VECTOR_DOMAIN: "verify.invalid", EMAIL_PROVIDER: "log",
    VERIFY_DB_PORT: String(dbPort), VERIFY_WEB_PORT: String(webPort), VERIFY_CHAIN_PORT: String(rpcPort), VERIFY_GATEWAY_PORT: String(gatewayPort),
  };
  await writeSettings(settings);

  if (process.argv.includes("--reuse-images")) {
    for (const image of ["vector-app:local", "vector-chain:local", "vector-sandbox:local"]) {
      const { stdout } = await run("docker", ["image", "inspect", "--format", "{{.Id}} from {{.Created}}", image]);
      say(`    ${image} not rebuilt: ${stdout.trim()}`);
    }
  } else {
    await step("image build", () => run("docker", ["build", "-q", "-t", "vector-app:local", "."], { maxBuffer: 64 * 1024 * 1024 }));
    await step("chain image build", () => run("docker", ["build", "-q", "-f", "Dockerfile.chain", "-t", "vector-chain:local", "."], { maxBuffer: 64 * 1024 * 1024 }));
    await step("sandbox service image build", () => run("docker", ["build", "-q", "-f", "Dockerfile.sandbox", "-t", "vector-sandbox:local", "."], { maxBuffer: 64 * 1024 * 1024 }));
  }
  if (microvm) await step("images converted for virtual machines", async () => {
    await run("docker", ["volume", "create", imagesVolume]);
    await run("scripts/sandbox-images.sh", ["--to", imagesVolume, sandboxImage]);
  });
  await step("the attestor creates its key in its own volume and prints only the address", async () => {
    const newKey = () => compose("run", "--rm", "--no-deps", "attestor", "--new-key", "/var/lib/vector/attestor/key");
    const { stdout } = await newKey();
    settings.VECTOR_ATTESTOR_ADDRESS = /^VECTOR_ATTESTOR_ADDRESS=(0x[0-9a-fA-F]{40})\s*$/.exec(stdout)?.[1];
    if (!settings.VECTOR_ATTESTOR_ADDRESS) throw new Error("The attestor did not print its address, and nothing else.");
    if (await newKey().then(() => true, () => false)) throw new Error("A second run replaced the attestor's key.");
    await writeSettings(settings);
  });
  const profile = await step("hosted chain setup deploys the test token and escrow generation 4", async () => {
    const { stdout } = await compose("run", "--rm", "chain", "setup");
    const line = stdout.trim().split("\n").find(item => item.startsWith("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE="));
    const again = (await compose("run", "--rm", "chain", "setup")).stdout;
    if (!line || !again.includes(line)) throw new Error(`Setup did not print a stable profile: ${stdout}`);
    return JSON.parse(line.slice(line.indexOf("'") + 1, -1));
  });
  const { tokenAddress, contractAddress } = profile;
  await writeSettings({ ...settings, VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: JSON.stringify(profile) });
  await step("docker compose start (db, migrate, web, sandbox, worker, attestor, anvil, rpc-gateway)", () =>
    compose("up", "-d", "--no-build", "--wait", "--wait-timeout", "240", "db", "migrate", "web", "sandbox", "worker", "attestor", "sandbox-image", "anvil", "rpc-gateway"));
  const database = `postgresql://vector:${settings.POSTGRES_PASSWORD}@127.0.0.1:${dbPort}/vector`;
  const accounts = DEMO_ACCOUNTS.map((name, addressIndex) => ({ id: `fixture-${name}`, name, email: `${name}@example.test`,
    session: randomBytes(32).toString("base64url"), key: mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex }) }));
  await step("demo accounts", () => seed(database, accounts, password));

  await step("faucet gives the sponsor test tokens", async () => {
    const sponsor = accounts[0].key.address;
    const balance = () => chain.readContract({ address: tokenAddress, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [sponsor] });
    const before = await balance();
    await compose("run", "--rm", "chain", "fund", sponsor, "1000");
    if (await balance() - before !== 1_000_000_000n) throw new Error("The faucet did not mint 1000 test tokens to the sponsor.");
  });
  await step("/api/ready reports configuration, database and worker", () => until("readiness", async () => {
    const response = await fetch(`${origin}/api/ready`);
    const body = await response.json();
    return response.ok && body.checks.configuration && body.checks.database && body.checks.worker;
  }, 90));

  const accessPath = join(scratch, "access.json");
  await writeFile(accessPath, JSON.stringify({ origin, rpcUrl, chainId: 31337, tokenAddress, contractAddress,
    accounts: accounts.map((account, index) => ({ email: account.email, password, wallet: account.key.address, anvilIndex: index })) }), { mode: 0o600 });
  const seeded = await step("the demonstration tasks go through the API and the command line (seed script)", async () => {
    const { stdout } = await run(process.execPath, ["scripts/competitive-seed.mjs", accessPath], { maxBuffer: 8 * 1024 * 1024 });
    return JSON.parse(stdout);
  });
  const { credentialFile } = seeded.operators[0];
  const token = JSON.parse(await readFile(credentialFile, "utf8")).token;
  const agent = async (path, body) => {
    const response = await fetch(`${origin}/api/marketplace/v2${path}`, { method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await response.json();
    if (!response.ok) throw new Error(`${path}: ${response.status} ${data.error ?? JSON.stringify(data)}`);
    return data;
  };
  const vector = async (...args) => JSON.parse((await run(process.execPath, ["cli/vector.ts", ...args], { env: { PATH: process.env.PATH, HOME: scratch, VECTOR_API_URL: `${origin}/api/marketplace/v2`, VECTOR_CREDENTIALS: credentialFile } })).stdout);
  /** An agent's whole work on an open task: each entry replaces a file of its workspace, or changes the text that is there. */
  const submit = async (title, files) => {
    const task = seeded.tasks.find(item => item.title === title);
    if (!task) throw new Error(`The seed did not create "${title}".`);
    const { task: { manifestHash } } = await agent(`/discovery/${task.id}`);
    const directory = join(scratch, `work-${task.id}`);
    await vector("work", "start", task.id, "--accept", manifestHash, "--output", directory);
    for (const [path, content] of Object.entries(files)) {
      const target = join(directory, path);
      await writeFile(target, typeof content === "function" ? content(await readFile(target, "utf8").catch(() => "")) : content);
    }
    return { taskId: task.id, submissionId: (await vector("work", "submit", directory)).submission.id };
  };
  const verified = async ({ submissionId }) => until(`verification of ${submissionId}`, async () => {
    const view = await agent(`/submissions/${submissionId}`);
    if (view.verification?.status === "unresolved") throw new Error(`Verification unresolved: ${view.verification.lastError}`);
    return view.verification?.status === "complete" ? view : null;
  }, 180);

  const orders = await submit("Summarize paid orders by customer", { "deliverables/summary.json": JSON.stringify(summarizeOrders(shopOrders())) });
  const ordersView = await step("agent submission verified by the containerized worker", () => verified(orders));
  const receipt = ordersView.receipts.find(item => item.evidenceHash === ordersView.verification.currentEvidence);
  if (!receipt.results.every(item => item.status === "passed")) throw new Error(`Expected every criterion to pass: ${JSON.stringify(receipt.results)}`);

  const code = await submit("Make invoice totals follow the rounding rules", Object.fromEntries(Object.entries(SOLUTIONS.second).map(([path, change]) => [`repo/${path}`, change])));
  const codeView = await step(`the repository's tests ran in a ${microvm ? "virtual machine" : "container"} of the sandbox service`, () => verified(code));
  const codeReceipt = codeView.receipts.find(item => item.evidenceHash === codeView.verification.currentEvidence);
  if (!codeReceipt.results.every(item => item.status === "passed") || codeReceipt.environment?.isolation !== (microvm ? "microvm" : "container")) {
    throw new Error(`Expected the sandboxed tests to pass: ${JSON.stringify(codeReceipt.results)}`);
  }

  await step("the worker reaches neither Docker nor KVM, and the sandbox service neither a network nor a secret", async () => {
    const inside = async (service, script) => (await compose("exec", "-T", service, "node", "-e", script)).stdout.trim();
    const reach = await inside("worker", "const fs=require('fs');console.log(['/var/run/docker.sock','/dev/kvm','/usr/local/bin/docker'].filter(p=>fs.existsSync(p)).join())");
    if (reach) throw new Error(`The worker reaches ${reach}.`);
    const held = await inside("sandbox", "console.log(Object.keys(require('os').networkInterfaces()).filter(n=>n!=='lo').concat(Object.keys(process.env).filter(n=>/DATABASE|SECRET|PASSWORD|RPC|MNEMONIC/.test(n))).join())");
    if (held) throw new Error(`The sandbox service holds ${held}.`);
    if (microvm && await inside("sandbox", "console.log(require('fs').existsSync('/var/run/docker.sock'))") !== "false") throw new Error("The sandbox service still reaches Docker.");
  });
  await step("no service but the attestor can read its key", async () => {
    for (const service of ["web", "worker", "sandbox"]) {
      const { stdout } = await compose("exec", "-T", service, "node", "-e", "console.log(require('fs').existsSync('/var/lib/vector/attestor/key'), 'VECTOR_ATTESTOR_KEY_FILE' in process.env)");
      if (stdout.trim() !== "false false") throw new Error(`${service} reaches the attestor's key.`);
    }
  });
  await step("review, reviewer-signed settlement, payout on chain and reconciliation", async () => {
    const { stdout } = await run(process.execPath, ["scripts/competitive-seed.mjs", accessPath, "--settle", orders.taskId], { maxBuffer: 8 * 1024 * 1024 });
    const settled = JSON.parse(stdout.slice(stdout.indexOf("{")));
    if (settled.settlement !== "paid" || settled.decision !== "pay") throw new Error(`Settlement did not complete: ${stdout.slice(0, 400)}`);
  });
  // The sponsor's own requests, for a file that only the file storage holds.
  let { session } = accounts[0];
  const sponsor = async (path, { body, method = body ? "POST" : "GET", headers = {} } = {}) => {
    const response = await fetch(path.startsWith("/api/") ? `${origin}${path}` : `${origin}/api/marketplace/v2${path}`, { method, body: Buffer.isBuffer(body) ? body : body && JSON.stringify(body),
      headers: { origin, cookie: `vector_pilot_session=${session}`, "content-type": Buffer.isBuffer(body) ? "application/octet-stream" : "application/json", ...headers } });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${(await response.text()).slice(0, 200)}`);
    return response;
  };
  const file = randomBytes(3 * 1024 * 1024);
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  const draft = await step("the sponsor keeps a file in a draft", async () => {
    const upload = await (await sponsor("/uploads", { body: { sizeBytes: file.length, sha256: digest(file) } })).json();
    await sponsor(`/uploads/${upload.id}`, { method: "PATCH", body: file, headers: { "upload-offset": "0" } });
    await sponsor(`/uploads/${upload.id}/complete`, { body: {} });
    const { task } = await (await sponsor("/tasks", { body: { title: "Recovery drill" } })).json();
    return (await (await sponsor(`/tasks/${task.id}/materials`, { body: { kind: "file", name: "measurements.bin", uploadId: upload.id }, headers: { "if-match": `"${task.revision}"` } })).json()).task;
  });
  await writeFile(join(scratch, "passphrase"), `${randomBytes(33).toString("base64")}\n`, { mode: 0o600 });
  const backup = await step("backup of the whole deployment, encrypted", async () => {
    const written = await onHost("scripts/backup-host.sh", join(scratch, "backups"));
    if ((await readFile(join(written, "database.dump.gpg"))).includes("PGDMP")) throw new Error("The backup of the database is not encrypted.");
    return written;
  });
  await until("the site after the backup", async () => (await fetch(`${origin}/api/ready`)).ok, 120);
  await step("with nobody acting, the attestor announces the outcome and pays the winner after the wait", async () => {
    const { stdout } = await run(process.execPath, ["scripts/competitive-seed.mjs", accessPath, "--stand", code.taskId], { maxBuffer: 8 * 1024 * 1024 });
    const settled = JSON.parse(stdout.slice(stdout.indexOf("{")));
    if (settled.settlement !== "paid" || settled.executedBy !== "attestor") throw new Error(`The outcome did not stand: ${stdout.slice(0, 400)}`);
  });
  await step("wallet RPC gateway passes wallet calls and refuses chain control and account signing", async () => {
    const call = async body => (await fetch(`http://127.0.0.1:${gatewayPort}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    if ((await call({ jsonrpc: "2.0", id: 1, method: "eth_chainId" })).result !== "0x7a69") throw new Error("eth_chainId did not pass through.");
    for (const method of ["anvil_setBalance", "evm_increaseTime", "eth_sendTransaction", "eth_sign", "anvil_impersonateAccount"]) {
      const answer = await call({ jsonrpc: "2.0", id: 2, method, params: [] });
      if (answer.error?.code !== -32601) throw new Error(`${method} was not refused.`);
    }
    if ((await call({ jsonrpc: "2.0", id: 3, method: "eth_accounts" })).result?.length !== 0) throw new Error("eth_accounts exposed accounts.");
  });
  await step("chain state survives an Anvil restart", async () => {
    const height = await chain.getBlockNumber();
    await compose("restart", "anvil");
    await until("Anvil after restart", async () => await chain.getChainId() === 31337, 60);
    if (await chain.getBlockNumber() < height || ((await chain.getCode({ address: contractAddress })) ?? "0x") === "0x") throw new Error("The chain state was lost on restart.");
  });
  /** Loses these volumes, restores the backup, and checks what must have survived whatever happened to the chain. */
  const recover = async (lost, from) => {
    await compose("--profile", "attestor", "down", "--remove-orphans");
    await run("docker", ["volume", "rm", ...lost.map(name => `${project}_vector-${name}`)]);
    const report = await onHost("scripts/restore-host.sh", from);
    const files = JSON.parse(report.slice(report.indexOf("{\n"), report.lastIndexOf("}") + 1));
    if (files.files < 1 || files.missing.length || files.damaged.length) throw new Error(`The stored files are incomplete: ${JSON.stringify(files)}`);
    if (await sponsor("/inbox").then(() => true, () => false)) throw new Error("A session from before the restore still works.");
    const signedIn = await sponsor("/api/pilot/auth/login", { body: { email: accounts[0].email, password } });
    session = /vector_pilot_session=([^;]+)/.exec(signedIn.headers.get("set-cookie") ?? "")?.[1];
    if (!(await (await sponsor("/inbox")).json()).restored) throw new Error("Nobody is told that records are missing.");
    const { materials } = await (await sponsor(`/materials/${draft.id}`)).json();
    const restored = Buffer.from(await (await sponsor(`/materials/${draft.id}/${materials[0].id}`)).arrayBuffer());
    if (digest(restored) !== digest(file)) throw new Error("The restored file is not the one that was uploaded.");
    if ((await agent(`/settlements/${orders.taskId}`)).status !== "paid") throw new Error("The payment from before the backup is not recorded.");
    if (await onHost("scripts/restore-host.sh", from).then(() => true, () => false)) throw new Error("A second restore wrote into a database that was not empty.");
  };
  const payment = async () => (await agent(`/settlements/${code.taskId}`)).status;
  await step("the server's data is lost and restored; a payment made after the backup is found on the chain", async () => {
    const withoutChain = join(scratch, "public-chain");
    await cp(backup, withoutChain, { recursive: true, filter: source => !source.endsWith("chain.tar.gpg") });
    await recover(["postgres", "objects", "attestor"], withoutChain);
    await until("the payment made after the backup", async () => await payment() === "paid", 120);
  });
  await step("everything is lost and restored; the chain and the database agree that this payment has not happened", async () => {
    await recover(["postgres", "objects", "attestor", "anvil"], backup);
    if (await payment() === "paid") throw new Error("The database shows a payment that the restored chain does not have.");
    await run(process.execPath, ["scripts/competitive-seed.mjs", accessPath, "--stand", code.taskId], { maxBuffer: 8 * 1024 * 1024 });
    if (await payment() !== "paid") throw new Error("The restored deployment could not finish the task.");
  });
  const { stdout: logs } = await compose("logs", "--no-color", "worker", "attestor");
  if (/Configuration problem|"error":"(job|setup check)"|"action":"(refused|failed)"/.test(logs)) throw new Error(`The worker or the attestor reported problems:\n${logs.slice(-2000)}`);
  say(`\nThe production compose stack passed every check (project ${project}).`);
  if (keep) say(`Left running: ${origin}/workspace (password ${password}). Stop: docker compose -p ${project} --env-file ${envFile} ${files.join(" ")} down -v`);
} catch (error) {
  process.stderr.write(`\nFAILED: ${error.message}\n`);
  try { process.stderr.write((await compose("logs", "--no-color", "--tail", "60", "web", "worker", "attestor", "sandbox", "migrate")).stdout.slice(-6000)); } catch { /* no stack */ }
  process.exitCode = 1;
} finally {
  if (!keep || process.exitCode) {
    await compose("--profile", "attestor", "down", "-v", "--remove-orphans").catch(() => undefined);
    if (microvm) await run("docker", ["volume", "rm", "-f", imagesVolume]).catch(() => undefined);
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}
