#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, open, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { profileSetting, testPolicyV4 } from "../lib/competitive/funding.ts";
import { compile, demoAttestor, seed } from "./local-fixtures.mjs";
import { linkIn, openMailbox } from "./local-mailbox.mjs";
import { verifyMarketplace } from "../tests/support/competitive-workflow.mjs";
import { verifyConcurrency } from "../tests/support/competitive-concurrency.mjs";
import { verifyPhase2 } from "../tests/support/competitive-phase2.mjs";
import { verifyPolicies } from "../tests/support/competitive-policies.mjs";
import { verifyStanding } from "../tests/support/competitive-standing.mjs";
import { rpcProxy } from "../tests/support/rpc-proxy.mjs";

const run = promisify(execFile);
const mode = process.argv[2] || "--serve";
/** Somebody wants to look around: `--demo` also creates tasks at every stage. */
const serving = ["--serve", "--demo"].includes(mode);
if (!["--serve", "--demo", "--check", "--browser-check", "--work-check", "--payment-check", "--agent-check", "--account-check", "--pages-check", "--scenario-check", "--upgrade-check"].includes(mode) || process.argv.length > 3) throw new Error("Usage: node scripts/competitive-local.mjs [--serve|--demo|--check|--browser-check|--work-check|--payment-check|--agent-check|--account-check|--pages-check|--scenario-check|--upgrade-check]");
const previous = mode === "--upgrade-check" ? process.env.VECTOR_PREVIOUS_RELEASE : undefined;
if (mode === "--upgrade-check" && !previous) throw new Error("Set VECTOR_PREVIOUS_RELEASE to a directory with the earlier release (escrow generation 3), its packages and its build.");
const scratch = await mkdtemp(join(tmpdir(), "vector-competitive-"));
const children = [];
const proxies = [];
let container, mailbox;

async function port() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const result = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return result;
}

/** Starts a process that keeps running. What it says goes into a file, which is shown when a run fails. */
async function launch(command, args, env, cwd) {
  const said = join(scratch, `process-${children.length}.log`);
  const log = await open(said, "a", 0o600);
  const child = spawn(command, args, { env, cwd, detached: true, stdio: ["ignore", log.fd, log.fd] });
  children.push(Object.assign(child, { said, title: basename(args[0]?.startsWith("-") ? command : args[0]) }));
  try { await new Promise((resolve, reject) => child.once("spawn", resolve).once("error", reject)); } finally { await log.close(); }
  return child;
}

async function ready(name, probe, child) {
  for (let tries = 0; tries < 120 && (child?.exitCode ?? null) === null; tries++) {
    try { if (await probe()) return; } catch { /* The disposable process is still starting. */ }
    await delay(500);
  }
  throw new Error(`${name} did not start${(child?.exitCode ?? null) === null ? " within a minute" : `: it ended with exit code ${child.exitCode}`}.`);
}

const stopped = new Promise(resolve => {
  process.once("SIGINT", resolve);
  process.once("SIGTERM", resolve);
});
const endChildren = () => {
  for (const child of children) if (child.pid && child.exitCode === null) {
    try { process.kill(-child.pid, "SIGTERM"); } catch { /* Already exited. */ }
  }
};
// A check has nobody who waits for the signal. Without its processes it fails at once, and then cleans up as usual.
if (!serving) void stopped.then(endChildren);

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
  const anvil = await launch(process.env.VECTOR_ANVIL_BINARY || "anvil", ["--host", "127.0.0.1", "--port", String(rpcPort), "--chain-id", "31337", "--silent", "--mnemonic", mnemonic,
    // For somebody who looks around, time passes and transactions are confirmed as on a real chain. A check moves the clock itself.
    ...(serving ? ["--block-time", "5", "--mixed-mining", "--prune-history", "64"] : [])], process.env);
  const chain = createPublicClient({ chain: foundry, transport: http(rpcUrl, { timeout: 2000 }) });
  await ready("Anvil", async () => await chain.getChainId() === 31337, anvil);
  const { stdout } = await run("docker", ["run", "--rm", "-d", "--label", "vector.demo=competitive", "--tmpfs", "/var/lib/postgresql/data",
    "-p", "127.0.0.1::5432", "-e", `POSTGRES_DB=${databaseName}`, "-e", `POSTGRES_PASSWORD=${databasePassword}`, "postgres:16-alpine"]);
  container = stdout.trim();
  const binding = await run("docker", ["port", container, "5432/tcp"]);
  const database = `postgresql://postgres:${databasePassword}@${binding.stdout.trim()}/${databaseName}`;
  await ready("PostgreSQL", async () => Boolean(await run("docker", ["exec", container, "pg_isready", "-h", "127.0.0.1", "-q"])));
  await run(process.execPath, ["scripts/migrate.mjs"], { cwd: previous, env: { ...process.env, DATABASE_URL: database } });

  const accounts = ["sponsor", "primary", "backup", "operator-a", "operator-b", "operator-c", "admin"].map((name, addressIndex) => {
    const key = mnemonicToAccount(mnemonic, { addressIndex });
    return { id: `fixture-${name}`, name, email: `${name}@example.test`, session: randomBytes(32).toString("base64url"), key,
      client: createWalletClient({ account: key, chain: foundry, transport: http(rpcUrl) }) };
  });
  await seed(database, accounts, password);
  const attestor = demoAttestor(mnemonic);
  async function deployed() {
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
    return { tokenAddress, contractAddress };
  }
  const sessionSecret = randomBytes(32).toString("hex");
  // An earlier release works on this database and this chain first, until people upgrade it.
  const released = previous && await (await import("../tests/support/competitive-upgrade.mjs")).releasedWork({ previous, launch, ready, origin, port: webPort, rpcUrl, accounts, chain, scratch, database, mnemonic, attestor: attestor.address, sessionSecret });
  const { tokenAddress, contractAddress } = released ? released.profile : await deployed();

  // Keeps what Vector sends. Somebody who tries the application reads the links here.
  mailbox = await openMailbox(({ to, subject, text }) => {
    if (serving) process.stdout.write(`Email to ${to.join(", ")}: ${subject}\n  ${linkIn({ text }) ?? ""}\n`);
  });

  // Only the attestor process gets the name of this file.
  const attestorKey = join(scratch, "attestor.key");
  await writeFile(attestorKey, attestor.key, { mode: 0o600 });
  const environment = { ...process.env, ...(mode === "--scenario-check" ? { VECTOR_VERIFICATION_LEASE_SECONDS: "12" } : {}), DATABASE_URL: database, VECTOR_STORAGE: "postgres", VECTOR_APP_ORIGIN: origin,
    SESSION_SECRET: sessionSecret, VECTOR_E2E_MODE: "true", VECTOR_ALLOW_JSON_TEST_STORAGE: "false",
    VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: profileSetting(testPolicyV4, contractAddress, tokenAddress, attestor.address),
    VECTOR_COMPETITIVE_RPC_URL: rpcUrl, VECTOR_COMPETITIVE_TOKEN_DISPLAY: JSON.stringify({ symbol: "TEST", decimals: 6 }),
    VECTOR_PUBLIC_BROWSING: "enabled", VECTOR_SIGN_UP: "open", VECTOR_TRUSTED_PROXY_HOPS: "1", ...mailbox.settings, NEXT_TELEMETRY_DISABLED: "1", VECTOR_OBJECT_STORE_DIR: join(scratch, "objects"),
    // node-test@1 runs submitted code only inside the isolated Docker sandbox. Pass a locally available image pinned by
    // digest (VECTOR_SANDBOX_IMAGE=name@sha256:…) to enable it; without one, that criterion is unavailable.
    ...(process.env.VECTOR_SANDBOX_IMAGE && !process.env.VECTOR_VERIFICATION_SANDBOX ? { VECTOR_VERIFICATION_SANDBOX: "docker" } : {}) };
  const startWeb = (listenPort, appOrigin, rpc = rpcUrl) => launch(process.execPath,
    ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(listenPort)],
    { ...environment, VECTOR_APP_ORIGIN: appOrigin, VECTOR_COMPETITIVE_RPC_URL: rpc });
  // Checks put each web process behind its own loopback RPC proxy so tests can slow one provider independently.
  if (!serving) proxies.push(await rpcProxy(rpcUrl), await rpcProxy(rpcUrl));
  const running = {};
  const start = {
    web: async () => {
      running.web = await startWeb(webPort, origin, proxies[0]?.url);
      await ready("The built Vector app", async () => (await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1500) })).ok, running.web);
    },
    worker: async (settings = {}) => { running.worker = await launch(process.execPath, ["worker/competitive.ts"], { ...environment, ...settings }); },
  };
  await start.worker();
  const attestorEnvironment = { ...environment, VECTOR_ATTESTOR_KEY_FILE: attestorKey };
  // The checks call the attestor when a scenario needs it, so that they can also show what happens without it.
  if (serving) await launch(process.execPath, ["worker/attestor.ts"], attestorEnvironment);
  /** What the worker does on its own every 15 seconds, now. */
  const pass = async () => { await run(process.execPath, ["worker/competitive.ts", "--once"], { env: environment }); };
  /** One round of the attestor. Returns what it did. */
  const attest = async () => {
    const { stdout: lines } = await run(process.execPath, ["worker/attestor.ts", "--once"], { env: attestorEnvironment });
    return lines.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line));
  };
  await start.web();
  if (!serving) {
    const otherPort = await port();
    const secondary = `http://127.0.0.1:${otherPort}`;
    const other = await startWeb(otherPort, secondary, proxies[1].url);
    await ready("The second Vector process", async () => (await fetch(`${secondary}/api/health`, { signal: AbortSignal.timeout(1500) })).ok, other);
    /** What can go wrong around a task: a process that dies, a database that drops its connections or hangs, a chain that does not answer. */
    const faults = {
      start,
      async crash(name) {
        const gone = new Promise(resolve => running[name].once("exit", resolve));
        process.kill(-running[name].pid, "SIGKILL");
        await gone;
      },
      dropConnections: () => run("docker", ["exec", container, "psql", "-U", "postgres", "-d", databaseName, "-c", "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND datname = current_database()"]),
      hangDatabase: hang => run("docker", [hang ? "pause" : "unpause", container]),
      hangChain: hang => { process.kill(-anvil.pid, hang ? "SIGSTOP" : "SIGCONT"); },
    };
    const context = { origin, secondary, rpcUrl, accounts, chain, scratch, database, tokenAddress, contractAddress, attestor, pass, attest, password, mailbox, faults };
    const { verifyChecks, verifyFollowUp, verifyParticipation, verifyPayments, verifyWork } = await import("../tests/support/competitive-work.mjs");
    // Only what happens after the work is done: outcomes that stand without a response, and the payment screens.
    if (mode === "--payment-check") {
      await verifyPayments(context);
      await verifyStanding(context);
    } else if (mode === "--account-check") {
      // Only accounts: what an administrator does, and the first hour of new people with sign-up, wallets, a first task and a first payment.
      const { verifyAccounts } = await import("../tests/support/competitive-accounts.mjs");
      const { verifyAdministration } = await import("../tests/support/competitive-administration.mjs");
      await verifyAdministration(context);
      await verifyAccounts(context);
    } else if (mode === "--agent-check") {
      // Only what the deployment offers to external agents: MCP both ways, the guide and the package.
      const { verifyMcp } = await import("../tests/support/competitive-mcp.mjs");
      await verifyMcp({ ...context, tokenAddress });
    } else if (released) {
      const { verifyUpgrade } = await import("../tests/support/competitive-upgrade.mjs");
      await verifyUpgrade({ ...context, released });
    } else if (mode === "--scenario-check") {
      // Whole scenarios from the acceptance matrix. VECTOR_SCENARIO names some of them, with commas.
      const { verifyBenchmark, verifyDesign, verifyInterruptions, verifyPackages, verifyPrivateRepository, verifyRecovery, verifyResearch } = await import("../tests/support/competitive-acceptance.mjs");
      const scenarios = { benchmark: verifyBenchmark, research: verifyResearch, design: verifyDesign, private: verifyPrivateRepository, packages: verifyPackages, interruptions: verifyInterruptions, recovery: verifyRecovery };
      const chosen = process.env.VECTOR_SCENARIO?.split(",").filter(Boolean) ?? [];
      const unknown = chosen.filter(name => !Object.hasOwn(scenarios, name));
      if (unknown.length) throw new Error(`There is no scenario ${unknown.join(", ")}. Choose from ${Object.keys(scenarios).join(", ")}.`);
      for (const [name, verify] of Object.entries(scenarios)) if (!chosen.length || chosen.includes(name)) await verify(context);
    } else if (mode !== "--work-check") {
      const verified = await verifyMarketplace(context);
      if (mode !== "--pages-check") {
        await verifyConcurrency({ ...context, proxies });
        await verifyPhase2({ ...context, tokenAddress });
        await verifyPolicies({ ...context, tokenAddress });
        await verifyStanding(context);
        const { verifyMcp } = await import("../tests/support/competitive-mcp.mjs");
        await verifyMcp({ ...context, tokenAddress });
      }
      // The pages of one task from its draft to the payment, for every role.
      if (mode === "--browser-check" || mode === "--pages-check") {
        const { verifyBrowser } = await import("../tests/support/competitive-browser.mjs");
        await verifyBrowser({ ...context, ...verified });
      }
    }
    if (mode === "--work-check" || mode === "--browser-check") {
      // VECTOR_JOURNEY names some of the journeys, with commas, for whoever works on one of them. "follow-up" goes on from "work".
      const chosen = process.env.VECTOR_JOURNEY?.split(",").filter(Boolean) ?? [], names = ["work", "participation", "checks", "follow-up", "payments"], unknown = chosen.filter(name => !names.includes(name));
      if (unknown.length) throw new Error(`There is no journey ${unknown.join(", ")}. Choose from ${names.join(", ")}.`);
      const wanted = name => !chosen.length || chosen.includes(name);
      const done = (wanted("work") || wanted("follow-up")) && await verifyWork(context);
      if (wanted("participation")) await verifyParticipation(context);
      if (!wanted("checks")) process.stdout.write("Automatic repository checks left out by VECTOR_JOURNEY.\n");
      else if (environment.VECTOR_VERIFICATION_SANDBOX === "docker") await verifyChecks(context);
      else process.stdout.write("Automatic repository checks skipped: set VECTOR_SANDBOX_IMAGE to an image pinned by digest.\n");
      // Last: these move the chain's clock past the deadlines of the tasks before them.
      if (wanted("follow-up")) await verifyFollowUp({ ...context, done });
      if (wanted("payments")) await verifyPayments(context);
      if (mode === "--browser-check") {
        const { verifyAccounts } = await import("../tests/support/competitive-accounts.mjs");
        const { verifyAdministration } = await import("../tests/support/competitive-administration.mjs");
        await verifyAccounts(context);
        await verifyAdministration(context);
      }
    }
  } else {
    const access = { origin, rpcUrl, chainId: 31337, tokenAddress, contractAddress,
      accounts: accounts.map((account, index) => ({ email: account.email, password, wallet: account.key.address, anvilIndex: index })) };
    const accessPath = join(scratch, "access.json");
    await writeFile(accessPath, JSON.stringify(access, null, 2), { mode: 0o600 });
    if (mode === "--demo") {
      const filling = run(process.execPath, ["scripts/competitive-seed.mjs", accessPath]);
      filling.child.stderr.pipe(process.stderr);
      const { tasks, note } = JSON.parse((await filling).stdout);
      process.stdout.write(`\n${tasks.map(({ title, state }) => `- ${title}\n  ${state}\n`).join("")}${note ? `\n${note}\n` : ""}\n`);
    }
    process.stdout.write(`Workspace ${origin}/workspace\nAccounts ${accounts.map(account => account.email).join(", ")}\nPassword ${password}\nWallets, addresses and the same login as a file ${accessPath}\n${mode === "--demo" ? "" : `Create tasks at every stage: node scripts/competitive-seed.mjs ${accessPath}\n`}Press Ctrl+C to stop the disposable app, chain and database.\n`);
    await stopped;
  }
} catch (error) {
  for (const { title, said, exitCode } of children) {
    const text = (await readFile(said, "utf8").catch(() => "")).trim();
    if (text || exitCode !== null) process.stderr.write(`--- ${title}${exitCode === null ? "" : ` (ended with exit code ${exitCode})`}\n${text.slice(-2000)}\n`);
  }
  throw error;
} finally {
  endChildren();
  for (const proxy of proxies) await proxy.close().catch(() => undefined);
  await mailbox?.close();
  if (container) await run("docker", ["stop", container]).catch(() => undefined);
}
