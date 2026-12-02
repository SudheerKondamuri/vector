#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import pg from "pg";
import solc from "solc";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { testPolicy } from "../lib/competitive/funding.ts";
import { verifyMarketplace } from "../tests/support/competitive-workflow.mjs";

const run = promisify(execFile);
const mode = process.argv[2] || "--serve";
if (!["--serve", "--check", "--browser-check"].includes(mode) || process.argv.length > 3) throw new Error("Usage: node scripts/competitive-local.mjs [--serve|--check|--browser-check]");
const scratch = await mkdtemp(join(tmpdir(), "vector-competitive-"));
const children = [];
let container;

async function port() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const result = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return result;
}

function launch(command, args, env) {
  const child = spawn(command, args, { env, detached: true, stdio: ["ignore", "ignore", "ignore"] });
  children.push(child);
  return new Promise((resolve, reject) => child.once("spawn", resolve).once("error", reject));
}

async function ready(name, probe) {
  for (let tries = 0; tries < 120; tries++) {
    try { if (await probe()) return; } catch { /* The disposable process is still starting. */ }
    await delay(500);
  }
  throw new Error(`Timed out waiting for ${name}.`);
}

async function compile() {
  const paths = ["src/VectorCompetitionEscrow.sol", "test/VectorCompetitionEscrow.t.sol"];
  const sources = Object.fromEntries(await Promise.all(paths.map(async path => [path, { content: await readFile(`contracts/${path}`, "utf8") }])));
  const output = JSON.parse(solc.compile(JSON.stringify({ language: "Solidity", sources, settings: {
    optimizer: { enabled: true, runs: 200 }, evmVersion: "shanghai", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
  } })));
  if (output.errors?.some(item => item.severity === "error")) throw new Error("Could not compile local competition fixtures.");
  return [output.contracts[paths[0]].VectorCompetitionEscrow, output.contracts[paths[1]].CompetitionTestToken];
}

async function seed(database, accounts, password) {
  const db = new pg.Client({ connectionString: database });
  await db.connect();
  try {
    const { rows: [{ payload }] } = await db.query("SELECT payload FROM vector_pilot_state WHERE id = 1");
    if (payload.users.length) throw new Error("The demo database must be empty.");
    const time = new Date().toISOString();
    const salt = randomBytes(16).toString("hex");
    const derived = scryptSync(password, Buffer.from(salt, "hex"), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const passwordHash = `scrypt$16384$8$1$${salt}$${derived.toString("hex")}`;
    for (const account of accounts) {
      payload.users.push({ id: account.id, name: account.name, email: account.email, passwordHash,
        role: account.name === "admin" ? "admin" : "member", createdAt: time, emailVerifiedAt: time });
      payload.sessions.push({ userId: account.id, tokenHash: createHash("sha256").update(account.session).digest("hex"),
        createdAt: time, expiresAt: new Date(Date.now() + 7200000).toISOString() });
    }
    payload.reviewerGrants = ["fixture-primary", "fixture-backup"].map(userId => ({ userId, grantedBy: "fixture-admin", grantedAt: time }));
    await db.query("UPDATE vector_pilot_state SET payload = $1 WHERE id = 1", [payload]);
  } finally { await db.end(); }
}

const stopped = new Promise(resolve => {
  process.once("SIGINT", resolve);
  process.once("SIGTERM", resolve);
});

try {
  const password = randomBytes(20).toString("hex");
  const databasePassword = randomBytes(24).toString("hex");
  const rpcPort = await port();
  const webPort = await port();
  const origin = `http://127.0.0.1:${webPort}`;
  const rpcUrl = `http://127.0.0.1:${rpcPort}`;
  const databaseName = "vector_competitive_demo";
  // Disposable test accounts derive from the public Anvil mnemonic. Never use them on another network.
  const mnemonic = "test test test test test test test test test test test junk";
  await launch(process.env.VECTOR_ANVIL_BINARY || "anvil", ["--host", "127.0.0.1", "--port", String(rpcPort), "--chain-id", "31337", "--silent", "--mnemonic", mnemonic], process.env);
  const chain = createPublicClient({ chain: foundry, transport: http(rpcUrl, { timeout: 2000 }) });
  await ready("Anvil", async () => await chain.getChainId() === 31337);
  const { stdout } = await run("docker", ["run", "--rm", "-d", "--label", "vector.demo=competitive", "--tmpfs", "/var/lib/postgresql/data",
    "-p", "127.0.0.1::5432", "-e", `POSTGRES_DB=${databaseName}`, "-e", `POSTGRES_PASSWORD=${databasePassword}`, "postgres:16-alpine"]);
  container = stdout.trim();
  const binding = await run("docker", ["port", container, "5432/tcp"]);
  const database = `postgresql://postgres:${databasePassword}@${binding.stdout.trim()}/${databaseName}`;
  await ready("PostgreSQL", async () => Boolean(await run("docker", ["exec", container, "pg_isready", "-h", "127.0.0.1", "-q"])));
  await run(process.execPath, ["scripts/migrate.mjs"], { env: { ...process.env, DATABASE_URL: database } });

  const accounts = ["sponsor", "primary", "backup", "operator-a", "operator-b", "operator-c", "admin"].map((name, addressIndex) => {
    const key = mnemonicToAccount(mnemonic, { addressIndex });
    return { id: `fixture-${name}`, name, email: `${name}@example.test`, session: randomBytes(32).toString("base64url"), key,
      client: createWalletClient({ account: key, chain: foundry, transport: http(rpcUrl) }) };
  });
  await seed(database, accounts, password);
  const [escrowArtifact, tokenArtifact] = await compile();
  async function deploy(artifact, args = []) {
    const hash = await accounts[0].client.deployContract({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}`, args });
    const receipt = await chain.waitForTransactionReceipt({ hash });
    if (!receipt.contractAddress || receipt.status !== "success") throw new Error("Fixture deploy failed.");
    return receipt.contractAddress;
  }
  const tokenAddress = await deploy(tokenArtifact);
  const contractAddress = await deploy(escrowArtifact, [tokenAddress]);
  const mint = await accounts[0].client.writeContract({ address: tokenAddress, abi: parseAbi(["function mint(address receiver,uint256 amount)"]),
    functionName: "mint", args: [accounts[0].key.address, 1_000_000_000n] });
  await chain.waitForTransactionReceipt({ hash: mint });

  const environment = { ...process.env, DATABASE_URL: database, VECTOR_STORAGE: "postgres", VECTOR_APP_ORIGIN: origin,
    SESSION_SECRET: randomBytes(32).toString("hex"), VECTOR_E2E_MODE: "true", VECTOR_ALLOW_JSON_TEST_STORAGE: "false",
    VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: JSON.stringify({ ...testPolicy, tokenAddress, contractAddress }),
    VECTOR_COMPETITIVE_RPC_URL: rpcUrl, NEXT_TELEMETRY_DISABLED: "1" };
  const startWeb = (listenPort, appOrigin) => launch(process.execPath,
    ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(listenPort)], { ...environment, VECTOR_APP_ORIGIN: appOrigin });
  await startWeb(webPort, origin);
  await launch(process.execPath, ["worker/competitive.ts"], environment);
  await ready("the built Vector app", async () => (await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1500) })).ok);
  if (mode !== "--serve") {
    const otherPort = await port();
    const secondary = `http://127.0.0.1:${otherPort}`;
    await startWeb(otherPort, secondary);
    await ready("second Vector process", async () => (await fetch(`${secondary}/api/health`, { signal: AbortSignal.timeout(1500) })).ok);
    const context = { origin, secondary, rpcUrl, accounts, chain, scratch, database };
    const verified = await verifyMarketplace(context);
    if (mode === "--browser-check") {
      const { verifyBrowser } = await import("../tests/support/competitive-browser.mjs");
      await verifyBrowser({ ...context, ...verified, password });
    }
  } else {
    const access = { origin, rpcUrl, chainId: 31337, tokenAddress, contractAddress,
      accounts: accounts.map((account, index) => ({ email: account.email, password, wallet: account.key.address, anvilIndex: index })) };
    const accessPath = join(scratch, "access.json");
    await writeFile(accessPath, JSON.stringify(access, null, 2), { mode: 0o600 });
    process.stdout.write(`Workspace ${origin}/workspace\nLocal demo login and wallet details ${accessPath}\nPress Ctrl+C to stop the disposable app, chain and database.\n`);
    await stopped;
  }
} finally {
  for (const child of children) if (child.pid && child.exitCode === null) {
    try { process.kill(-child.pid, "SIGTERM"); } catch { /* Already exited. */ }
  }
  if (container) await run("docker", ["stop", container]).catch(() => undefined);
}
