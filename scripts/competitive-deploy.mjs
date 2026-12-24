#!/usr/bin/env node
/**
 * Deploys or checks VectorCompetitionEscrow on a disposable local Anvil chain (31337) or on Base Sepolia (84532).
 * Any other chain is refused before a transaction is built. Runbook: docs/BASE_SEPOLIA_DEPLOYMENT.md.
 *
 *   node scripts/competitive-deploy.mjs --rpc URL --token ADDRESS --dry-run      # preflight + unsigned transaction, no key
 *   node scripts/competitive-deploy.mjs --rpc URL --token ADDRESS [--yes]        # deploy (key from VECTOR_DEPLOYER_PRIVATE_KEY)
 *   node scripts/competitive-deploy.mjs --rpc URL --check ADDRESS [--token ADDR] # verify an existing deployment only
 *
 * The deployer key is read only from VECTOR_DEPLOYER_PRIVATE_KEY. It is never printed, written or accepted as a flag.
 * The RPC URL may carry a provider key: only its scheme and host are printed.
 * Exit codes: 0 success, 1 preflight, deployment or verification failure, 2 usage error.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, encodeDeployData, formatEther, formatUnits, getAddress, http, isAddress, keccak256,
  parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, foundry } from "viem/chains";
import { estimateL1Fee } from "viem/op-stack";
import { competitionAbiV4, profileSetting } from "../lib/competitive/funding.ts";
import { confirmationDepth, SETTLEMENT_PROFILES } from "../lib/competitive/policies.ts";
import { configurationReport } from "../lib/competitive/config.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SOURCE = "src/VectorCompetitionEscrow.sol";
const ARTIFACT = "contracts/out/VectorCompetitionEscrow.sol/VectorCompetitionEscrow.json";
const CONTRACT_VERSION = "vector-competition-escrow/4";
const PROFILE_VERSION = 4;
/** Circle's USDC on Base Sepolia (https://developers.circle.com/stablecoins/usdc-contract-addresses). */
const BASE_SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const ALLOWED_CHAINS = new Set([31337, 84532]);
const LOOPBACK = ["127.0.0.1", "[::1]", "localhost"];
const tokenAbi = parseAbi(["function decimals() view returns (uint8)", "function symbol() view returns (string)"]);

class Failure extends Error {
  constructor(message, code = 1) { super(message); this.code = code; }
}
const usage = message => new Failure(`${message}\nRun with --help for usage.`, 2);
const say = line => process.stdout.write(`${line}\n`);
const warn = line => process.stderr.write(`Warning: ${line}\n`);

const HELP = `Usage:
  node scripts/competitive-deploy.mjs --rpc URL --token ADDRESS --dry-run [--confirmations N]
  node scripts/competitive-deploy.mjs --rpc URL --token ADDRESS [--confirmations N] [--yes]
  node scripts/competitive-deploy.mjs --rpc URL --check ADDRESS [--token ADDRESS]

  --rpc URL           JSON-RPC endpoint (or VECTOR_DEPLOY_RPC_URL). https, or http on loopback. Chain 31337 needs loopback.
  --token ADDRESS     ERC-20 the escrow holds. Required to deploy. Base Sepolia USDC (Circle): ${BASE_SEPOLIA_USDC}
  --attestor ADDRESS  Named in the printed settings. New agreements then name it as the account that signs settled outcomes.
                      Create its key with: node worker/attestor.ts --new-key FILE. Without one, every task needs two reviewers.
  --confirmations N   Blocks to wait after the deployment transaction (default: the settlement profile's depth).
  --dry-run           Preflight and print the unsigned deployment transaction. Sends nothing and needs no key.
  --check ADDRESS     Verify an existing deployment only. Sends nothing and needs no key.
  --yes               Required to broadcast on Base Sepolia (84532).

The deployer key is read only from the environment variable VECTOR_DEPLOYER_PRIVATE_KEY.
Only chains 31337 (local Anvil) and 84532 (Base Sepolia testnet) are accepted.`;

function parseArgs(argv) {
  const options = { rpc: process.env.VECTOR_DEPLOY_RPC_URL, token: undefined, attestor: undefined, confirmations: undefined, dryRun: false, check: undefined, yes: false };
  const valued = { "--rpc": "rpc", "--token": "token", "--confirmations": "confirmations", "--check": "check", "--attestor": "attestor" };
  for (let index = 0; index < argv.length; index++) {
    const raw = argv[index];
    // Never echo an argument that might be a secret: a bare 32-byte hex value (or --flag=value) is refused unseen.
    if (/^(--[^=]+=)?(0x)?[0-9a-f]{64}$/i.test(raw)) {
      throw usage("A private key was passed on the command line. Remove it from your shell history; set VECTOR_DEPLOYER_PRIVATE_KEY instead.");
    }
    const [flag, inline] = raw.startsWith("--") && raw.includes("=") ? [raw.slice(0, raw.indexOf("=")), raw.slice(raw.indexOf("=") + 1)] : [raw, undefined];
    if (flag === "--help" || flag === "-h") { say(HELP); process.exit(0); }
    if (flag === "--dry-run" || flag === "--yes") {
      if (inline !== undefined) throw usage(`${flag} takes no value.`);
      options[flag === "--yes" ? "yes" : "dryRun"] = true;
    } else if (valued[flag]) {
      const value = inline ?? argv[++index];
      if (value === undefined || value.startsWith("--")) throw usage(`${flag} needs a value.`);
      options[valued[flag]] = value;
    } else if (/key|secret|mnemonic/i.test(flag)) {
      throw usage(`${flag.split("=")[0].slice(0, 40)} is not accepted. The deployer key is read only from VECTOR_DEPLOYER_PRIVATE_KEY.`);
    } else {
      throw usage(`Unknown argument ${flag.startsWith("-") ? flag.slice(0, 40) : "(positional)"}.`);
    }
  }
  if (!options.rpc) throw usage("Provide --rpc URL or set VECTOR_DEPLOY_RPC_URL.");
  if (options.dryRun && options.check) throw usage("Use either --dry-run or --check, not both.");
  if (!options.check && !options.token) throw usage("Provide --token ADDRESS (the ERC-20 the escrow will hold).");
  for (const name of ["token", "check", "attestor"]) {
    if (options[name] !== undefined) {
      if (!isAddress(options[name], { strict: false }) || /^0x0{40}$/i.test(options[name])) throw usage(`--${name} must be a non-zero 0x address.`);
      options[name] = getAddress(options[name]);
    }
  }
  if (options.confirmations !== undefined) {
    const value = Number(options.confirmations);
    if (!Number.isInteger(value) || value < 1 || value > 64) throw usage("--confirmations must be an integer from 1 to 64.");
    options.confirmations = value;
  }
  return options;
}

/** Parses the RPC URL and returns a redactor so no message can leak the URL's path, query or credentials. */
function rpcEndpoint(raw) {
  let url;
  try { url = new URL(raw); } catch { throw usage("The RPC URL is not a valid URL."); }
  const local = LOOPBACK.includes(url.hostname);
  if (url.username || url.password) throw usage("The RPC URL must not embed a username or password.");
  if (!(url.protocol === "https:" || (url.protocol === "http:" && local))) throw usage("The RPC URL must use https, or http on a loopback host.");
  const shown = `${url.protocol}//${url.host}${url.pathname.length > 1 || url.search ? "/[redacted]" : ""}`;
  const secrets = [raw, url.href, url.pathname.length > 1 ? url.pathname : "", url.search].filter(item => item.length > 1)
    .sort((a, b) => b.length - a.length);
  const redact = text => secrets.reduce((value, secret) => value.split(secret).join("/[redacted]"), String(text));
  return { href: url.href, local, shown, redact };
}

function describe(error, redact) {
  const message = error?.shortMessage || error?.message || String(error);
  return redact(message.split("\n")[0]).slice(0, 300);
}

async function loadArtifact() {
  let artifact;
  try { artifact = JSON.parse(await readFile(`${ROOT}${ARTIFACT}`, "utf8")); }
  catch { throw new Failure(`Build artifact ${ARTIFACT} is missing. Build the contracts first (see docs/BASE_SEPOLIA_DEPLOYMENT.md).`); }
  const source = await readFile(`${ROOT}contracts/${SOURCE}`);
  const built = artifact.metadata?.sources?.[SOURCE]?.keccak256;
  if (!built || built !== keccak256(source)) {
    throw new Failure(`${ARTIFACT} was not built from the current contracts/${SOURCE}. Rebuild the contracts first.`);
  }
  const settings = artifact.metadata.settings ?? {};
  return {
    abi: artifact.abi,
    bytecode: artifact.bytecode.object,
    runtime: artifact.deployedBytecode.object,
    immutables: Object.values(artifact.deployedBytecode.immutableReferences ?? {}).flat(),
    compiler: artifact.metadata.compiler?.version ?? "unknown",
    optimizer: settings.optimizer ? `${settings.optimizer.enabled ? "on" : "off"}, ${settings.optimizer.runs} runs` : "unknown",
    evm: settings.evmVersion ?? "unknown",
    sourceHash: built,
  };
}

/** The deployed runtime code must equal this build's runtime code with the token address in every immutable slot. */
function runtimeMatches(artifact, code, token) {
  const expected = Buffer.from(artifact.runtime.slice(2), "hex");
  const slot = Buffer.from(token.slice(2).toLowerCase().padStart(64, "0"), "hex");
  for (const { start, length } of artifact.immutables) {
    if (length !== 32) return false;
    slot.copy(expected, start);
  }
  return `0x${expected.toString("hex")}` === code.toLowerCase();
}

function profileFor(chainId) {
  const matches = SETTLEMENT_PROFILES.filter(item => item.chainId === chainId);
  if (matches.length !== 1) throw new Failure(`The settlement profile registry has ${matches.length} profiles for chain ${chainId}; expected exactly one.`);
  const [profile] = matches;
  if (profile.version !== PROFILE_VERSION) {
    throw new Failure(`Registered profile ${profile.id} is version ${profile.version}; this script deploys contract ${CONTRACT_VERSION} (profile version ${PROFILE_VERSION}).`);
  }
  return profile;
}

async function inspectToken(client, token, chainId) {
  if (!(await client.getCode({ address: token }))) throw new Failure(`No contract code at token address ${token} on chain ${chainId}.`);
  let decimals;
  try { decimals = Number(await client.readContract({ address: token, abi: tokenAbi, functionName: "decimals" })); }
  catch { throw new Failure(`Token ${token} does not answer decimals(); it is not a usable ERC-20.`); }
  let symbol = null;
  try { symbol = await client.readContract({ address: token, abi: tokenAbi, functionName: "symbol" }); } catch { /* optional in ERC-20 */ }
  const circle = token.toLowerCase() === BASE_SEPOLIA_USDC.toLowerCase();
  say(`Token:            ${token}${circle && chainId === 84532 ? " (Circle USDC, Base Sepolia)" : ""}`);
  say(`Token decimals:   ${decimals}${symbol ? `, symbol ${JSON.stringify(symbol.slice(0, 24))}` : ", no symbol()"}`);
  if (chainId === 84532 && decimals !== 6) warn(`token decimals are ${decimals}; Circle USDC on Base Sepolia has 6.`);
  if (chainId === 84532 && !circle) warn(`token is not Circle's Base Sepolia USDC (${BASE_SEPOLIA_USDC}). Make sure this is intended.`);
  const display = typeof symbol === "string" && /^[A-Za-z0-9.$-]{1,12}$/.test(symbol) ? symbol : (circle ? "USDC" : "TEST");
  return { decimals, display };
}

/** Reads the deployment and fails unless it is this build's escrow bound to the expected token on the expected chain. */
async function verifyDeployment(client, artifact, address, token) {
  const code = await client.getCode({ address });
  if (!code || code === "0x") throw new Failure(`No contract code at ${address}.`);
  const [version, asset] = await Promise.all([
    client.readContract({ address, abi: competitionAbiV4, functionName: "VERSION" }),
    client.readContract({ address, abi: competitionAbiV4, functionName: "token" }),
  ]).catch(() => { throw new Failure(`${address} does not answer VERSION() and token(); it is not a VectorCompetitionEscrow.`); });
  const checks = [
    ["code present", true],
    [`VERSION() is ${CONTRACT_VERSION}`, version === CONTRACT_VERSION],
    [`token() is ${token ?? asset}`, !token || asset.toLowerCase() === token.toLowerCase()],
    ["runtime code matches this build's artifact", runtimeMatches(artifact, code, asset)],
  ];
  for (const [label, passed] of checks) say(`  ${passed ? "ok  " : "FAIL"} ${label}`);
  if (checks.some(([, passed]) => !passed)) {
    throw new Failure(`Deployment check failed for ${address}${version !== CONTRACT_VERSION ? ` (VERSION() returned ${JSON.stringify(String(version).slice(0, 60))})` : ""}${token && asset.toLowerCase() !== token.toLowerCase() ? ` (token() returned ${asset})` : ""}.`);
  }
  return getAddress(asset);
}

const CHAIN_SETTINGS = ["VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", "VECTOR_COMPETITIVE_RPC_URL", "VECTOR_COMPETITIVE_TOKEN_DISPLAY", "VECTOR_COMPETITIVE_CONFIRMATIONS"];

/** Prints the settings for the deployment and validates them with the app's own report. Returns false on chain-setting problems. */
function printSettings(profile, contract, token, display, decimals, rpcHref, attestor) {
  const setting = profileSetting(profile, contract, token, attestor);
  const tokenDisplay = JSON.stringify({ symbol: display, decimals });
  say("\nSet these in the app and worker environment (private file, never committed):");
  say(`VECTOR_COMPETITIVE_SETTLEMENT_PROFILE=${setting}`);
  say(`VECTOR_COMPETITIVE_RPC_URL=<your ${profile.chainId === 84532 ? "Base Sepolia https" : "loopback"} RPC URL; not echoed because it may contain an API key>`);
  say(`VECTOR_COMPETITIVE_TOKEN_DISPLAY=${tokenDisplay}`);
  const env = { ...process.env, VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: setting, VECTOR_COMPETITIVE_RPC_URL: rpcHref, VECTOR_COMPETITIVE_TOKEN_DISPLAY: tokenDisplay };
  let depth = null;
  try { depth = confirmationDepth(profile, env); } catch { /* reported by configurationReport below */ }
  if (depth !== null) say(`App confirmation depth: ${depth} (${env.VECTOR_COMPETITIVE_CONFIRMATIONS ? "from VECTOR_COMPETITIVE_CONFIRMATIONS" : `profile ${profile.id} default`}).`);
  // configurationReport validates the merged environment. Only setting names are printed, never values or messages.
  const report = configurationReport(env);
  const names = report.problems.map(problem => problem.split(":")[0]);
  const chainProblems = names.filter(name => CHAIN_SETTINGS.some(setting => name.includes(setting)));
  say("\nconfigurationReport (this environment plus the settings above):");
  if (report.ok) say("  no problems");
  for (const name of names) say(`  problem: ${name}${chainProblems.includes(name) ? "" : " (not set by this deployment)"}`);
  for (const note of report.notes) say(`  note: ${note}`);
  if (names.length) say("  Run `node worker/competitive.ts --check-config` with the final environment for details.");
  return chainProblems.length === 0;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const broadcast = !options.dryRun && !options.check;
  const rawKey = process.env.VECTOR_DEPLOYER_PRIVATE_KEY;
  if (broadcast && !rawKey) {
    throw usage("VECTOR_DEPLOYER_PRIVATE_KEY is not set. Use --dry-run to preflight without a key, or export the testnet-only deployer key.");
  }
  let account = null;
  if (rawKey && !options.check) {
    const key = rawKey.trim().startsWith("0x") ? rawKey.trim() : `0x${rawKey.trim()}`;
    if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw usage("VECTOR_DEPLOYER_PRIVATE_KEY is not a 32-byte hex private key.");
    account = privateKeyToAccount(key);
  }

  const rpc = rpcEndpoint(options.rpc);
  say(`RPC:              ${rpc.shown}`);
  const probe = createPublicClient({ transport: http(rpc.href, { timeout: 15_000, retryCount: 1 }) });
  let chainId;
  try { chainId = await probe.getChainId(); }
  catch (error) { throw new Failure(`RPC unreachable: ${describe(error, rpc.redact)}`); }
  if (!ALLOWED_CHAINS.has(chainId)) {
    const mainnet = chainId === 1 || chainId === 8453 ? " This is a mainnet with real funds." : "";
    throw new Failure(`Refusing chain ${chainId}.${mainnet} Only 31337 (local Anvil) and 84532 (Base Sepolia testnet) are allowed. Nothing was sent.`);
  }
  if (chainId === 31337 && !rpc.local) throw new Failure("Chain 31337 is only accepted from a loopback RPC.");
  const profile = profileFor(chainId);
  say(`Chain:            ${chainId} (${profile.label}), settlement profile ${profile.id} v${profile.version}`);
  const client = createPublicClient({ chain: chainId === 84532 ? baseSepolia : foundry,
    transport: http(rpc.href, { timeout: 30_000, retryCount: 2 }), cacheTime: 0 });
  const artifact = await loadArtifact();
  say(`Artifact:         solc ${artifact.compiler}, optimizer ${artifact.optimizer}, evm ${artifact.evm}, source keccak ${artifact.sourceHash}`);

  if (options.check) {
    say(`\nChecking deployment ${options.check}`);
    const token = await verifyDeployment(client, artifact, options.check, options.token);
    const { decimals, display } = await inspectToken(client, token, chainId);
    const block = await client.getBlockNumber();
    say(`Checked at block ${block}.`);
    return printSettings(profile, options.check, token, display, decimals, rpc.href, options.attestor) ? 0 : 1;
  }

  const { decimals, display } = await inspectToken(client, options.token, chainId);
  const confirmations = options.confirmations ?? confirmationDepth(profile);
  const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args: [options.token] });
  let gas;
  try { gas = await client.estimateGas({ account: account?.address, data }); }
  catch (error) { throw new Failure(`Deployment would revert or could not be estimated: ${describe(error, rpc.redact)}`); }
  const gasLimit = gas + gas / 5n;
  const fees = await client.estimateFeesPerGas();
  let l1Fee = 0n;
  if (chainId === 84532) {
    try { l1Fee = await estimateL1Fee(client, { account: account?.address, data, gas: gasLimit, ...fees }); }
    catch { warn("could not estimate the L1 data fee (no OP Stack gas price oracle at this RPC); the cost below excludes it."); }
  }
  const cost = gasLimit * fees.maxFeePerGas + l1Fee;
  say("\nUnsigned deployment transaction:");
  say(`  chainId:          ${chainId}`);
  say(`  to:               (none, contract creation)`);
  say(`  data:             ${(data.length - 2) / 2} bytes, keccak ${keccak256(data)}`);
  say(`  constructor:      token ${options.token}`);
  say(`  estimated gas:    ${gas} (limit ${gasLimit})`);
  say(`  maxFeePerGas:     ${formatUnits(fees.maxFeePerGas, 9)} gwei, priority ${formatUnits(fees.maxPriorityFeePerGas, 9)} gwei`);
  say(`  maximum cost:     ${formatEther(cost)} ETH${l1Fee ? ` (including L1 data fee ${formatEther(l1Fee)} ETH)` : ""}`);
  say(`  confirmations:    ${confirmations}`);

  if (account) {
    const balance = await client.getBalance({ address: account.address });
    say(`Deployer:         ${account.address}, balance ${formatEther(balance)} ETH`);
    if (balance <= cost) throw new Failure(`Deployer balance ${formatEther(balance)} ETH does not cover the maximum cost ${formatEther(cost)} ETH. Fund it from a Base Sepolia faucet.`);
  } else say("Deployer:         (no key in the environment; balance not checked)");

  if (options.dryRun) { say("\nDry run: nothing was signed or sent."); return 0; }
  say(`\nPlanned action: deploy VectorCompetitionEscrow (${CONTRACT_VERSION}) on chain ${chainId} from ${account.address}, holding token ${options.token}.`);
  if (chainId === 84532 && !options.yes) throw new Failure("Preflight passed. Nothing was sent. Re-run with --yes to broadcast on Base Sepolia.");

  const wallet = createWalletClient({ account, chain: client.chain, transport: http(rpc.href, { timeout: 30_000, retryCount: 0 }) });
  let hash;
  try {
    hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args: [options.token], gas: gasLimit,
      maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
  } catch (error) { throw new Failure(`Broadcast failed: ${describe(error, rpc.redact)}`); }
  say(`Sent transaction ${hash}. Waiting for ${confirmations} confirmation${confirmations === 1 ? "" : "s"}...`);
  let receipt;
  try {
    receipt = await client.waitForTransactionReceipt({ hash, confirmations, pollingInterval: chainId === 84532 ? 2_000 : 500,
      timeout: chainId === 84532 ? 600_000 : 120_000 });
  } catch (error) {
    const hint = chainId === 84532 ? "" : " A local Anvil only mines on demand: start it with --block-time 1.";
    throw new Failure(`Gave up waiting for ${hash}: ${describe(error, rpc.redact)}.${hint} Check it later with --check once the address is known.`);
  }
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Failure(`Deployment transaction ${hash} failed in block ${receipt.blockNumber}.`);
  const address = getAddress(receipt.contractAddress);
  say(`\nDeployed at ${address}`);
  say(`  transaction:  ${hash}`);
  say(`  block:        ${receipt.blockNumber} (${receipt.blockHash})`);
  say(`  gas used:     ${receipt.gasUsed}`);
  if (chainId === 84532 && !rpc.local) say(`  explorer:     https://sepolia.basescan.org/address/${address}`);
  say("\nOn-chain verification:");
  await verifyDeployment(client, artifact, address, options.token);
  return printSettings(profile, address, options.token, display, decimals, rpc.href, options.attestor) ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  if (error instanceof Failure) {
    process.stderr.write(`Error: ${error.message}\n`);
    process.exitCode = error.code;
  } else {
    // Unexpected errors can carry transport details; print only the first line, with any RPC URL removed.
    let redact = text => text;
    try { redact = rpcEndpoint(parseArgs(process.argv.slice(2)).rpc).redact; } catch { /* usage already validated */ }
    process.stderr.write(`Error: ${describe(error, text => redact(text).replace(/https?:\/\/\S+/g, "[url redacted]"))}\n`);
    process.exitCode = 1;
  }
}
