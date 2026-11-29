#!/usr/bin/env node
/** Deploys only to a local Anvil chain. No production keys or app database access. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import solc from "solc";
import { createPublicClient, createWalletClient, http, keccak256, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { anvil } from "viem/chains";
import { policyDomain, verificationTypes } from "../lib/vector/chain-contract.ts";

const url = process.env.VECTOR_RPC_URL ?? "http://127.0.0.1:8545";
const parsed = new URL(url);
if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) || !["http:", "https:"].includes(parsed.protocol)) {
  throw new Error("This command only deploys test assets to a loopback Anvil endpoint.");
}
const source = await readFile(resolve("contracts/src/VectorPolicyEscrow.sol"), "utf8");
const tokenSource = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
contract LocalUSDC {
  string public constant name = "Local test USDC";
  string public constant symbol = "tUSDC";
  uint8 public constant decimals = 6;
  mapping(address => uint256) public balanceOf;
  mapping(address => mapping(address => uint256)) public allowance;
  event Transfer(address indexed from, address indexed to, uint256 amount);
  event Approval(address indexed owner, address indexed spender, uint256 amount);
  function mint(address to, uint256 amount) external { balanceOf[to] += amount; emit Transfer(address(0),to,amount); }
  function approve(address spender, uint256 amount) external returns(bool) { allowance[msg.sender][spender]=amount; emit Approval(msg.sender,spender,amount); return true; }
  function transfer(address to, uint256 amount) external returns(bool) { balanceOf[msg.sender]-=amount; balanceOf[to]+=amount; emit Transfer(msg.sender,to,amount); return true; }
  function transferFrom(address from,address to,uint256 amount) external returns(bool) { allowance[from][msg.sender]-=amount; balanceOf[from]-=amount; balanceOf[to]+=amount; emit Transfer(from,to,amount); return true; }
}`;
const output = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity",
  sources: { "VectorPolicyEscrow.sol": { content: source }, "LocalUSDC.sol": { content: tokenSource } },
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "shanghai", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } } },
})));
const errors = output.errors?.filter((entry) => entry.severity === "error") ?? [];
if (errors.length) throw new Error(errors.map((entry) => entry.formattedMessage).join("\n"));
const policy = output.contracts["VectorPolicyEscrow.sol"].VectorPolicyEscrow;
const token = output.contracts["LocalUSDC.sol"].LocalUSDC;
// Keep the browser ABI in lockstep while preserving the handwritten typed-data definitions.
const interfacePath = resolve("lib/vector/chain-contract.ts");
const interfaceSource = await readFile(interfacePath, "utf8");
await writeFile(interfacePath, interfaceSource.replace(/export const vectorPolicyEscrowAbi = [\s\S]*? as const;/, `export const vectorPolicyEscrowAbi = ${JSON.stringify(policy.abi, null, 2)} as const;`));
if (process.argv.includes("--compile-only")) {
  console.log("Compiled policy escrow and refreshed shared ABI.");
  process.exit(0);
}
const transport = http(url);
const publicClient = createPublicClient({ chain: anvil, transport });
if (await publicClient.getChainId() !== 31337) throw new Error("Expected local Anvil chain ID 31337.");
// Public deterministic Anvil development key; never use this account on a public network.
const sponsor = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const wallet = createWalletClient({ account: sponsor, chain: anvil, transport });
const receipt = async (hash) => {
  const result = await publicClient.waitForTransactionReceipt({ hash });
  if (result.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
  return result;
};
const deploy = async (artifact) => {
  const result = await receipt(await wallet.deployContract({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}` }));
  if (!result.contractAddress) throw new Error("Deployment has no contract address.");
  return result.contractAddress;
};
const tokenAddress = await deploy(token);
const escrowAddress = await deploy(policy);
const accounts = await publicClient.request({ method: "eth_accounts" });
for (const account of accounts.slice(0, 10)) {
  await receipt(await wallet.writeContract({ address: tokenAddress, abi: token.abi, functionName: "mint", args: [account, 100_000_000_000n] }));
}
const config = {
  chainId: 31337, rpcUrl: url, escrowAddress, tokenAddress, tokenDecimals: 6, confirmations: 1,
  deploymentBlock: Number(await publicClient.getBlockNumber()),
  policyRuntimeCodeHash: keccak256(`0x${policy.evm.deployedBytecode.object}`),
  accounts: accounts.slice(0, 10),
};
const directory = resolve(process.env.VECTOR_LOCAL_CHAIN_OUTPUT_DIR ?? ".vector");
await mkdir(directory, { recursive: true });
await writeFile(resolve(directory, "local-chain.json"), JSON.stringify(config, null, 2) + "\n");
console.log(JSON.stringify(config, null, 2));
console.log(`\nVECTOR_CHAIN_ID=31337\nVECTOR_RPC_URL=${url}\nVECTOR_ESCROW_ADDRESS=${escrowAddress}\nVECTOR_TOKEN_ADDRESS=${tokenAddress}\nVECTOR_CONFIRMATIONS=1`);

if (process.argv.includes("--smoke")) {
  if (accounts.length < 4) throw new Error("Smoke test requires four unlocked Anvil accounts.");
  const [sponsorAddress, agent, primary, backup] = accounts;
  if (sponsorAddress.toLowerCase() !== sponsor.address.toLowerCase()) throw new Error("Anvil must use its default deterministic accounts.");
  const unlocked = (account) => createWalletClient({ account, chain: anvil, transport });
  const write = async (client, functionName, args) => receipt(await client.writeContract({ address: escrowAddress, abi: policy.abi, functionName, args }));
  const get = (escrowId) => publicClient.readContract({ address: escrowAddress, abi: policy.abi, functionName: "getEscrow", args: [escrowId] });
  const balance = (owner) => publicClient.readContract({ address: tokenAddress, abi: token.abi, functionName: "balanceOf", args: [owner] });
  const warp = async (timestamp) => {
    await publicClient.request({ method: "evm_setNextBlockTimestamp", params: [Number(timestamp)] });
    await publicClient.request({ method: "evm_mine", params: [] });
  };
  const hash = (value) => keccak256(stringToHex(value));
  const results = [];
  for (const scenario of ["release", "rejection_refund", "unresolved_timeout"]) {
    const start = (await publicClient.getBlock()).timestamp;
    const terms = {
      taskHash: hash(`smoke:${scenario}:${start}`), manifestHash: hash(`manifest:${scenario}`), policyHash: hash("local-smoke-policy"), criteriaRoot: hash("tests"),
      token: tokenAddress, agent, reward: 100_000_000n, primaryFee: 7_000_000n, backupFee: 11_000_000n, verifier: primary, primaryReviewer: primary, backupReviewer: backup,
      submissionDeadline: start + 1000n, verificationDeadline: start + 1100n, proposalDeadline: start + 1200n, challengeDeadline: start + 1300n, primaryDeadline: start + 1400n, backupDeadline: start + 1500n,
    };
    const beforeSponsor = await balance(sponsorAddress), beforeAgent = await balance(agent);
    await receipt(await wallet.writeContract({ address: tokenAddress, abi: token.abi, functionName: "approve", args: [escrowAddress, 118_000_000n] }));
    const escrowId = await publicClient.readContract({ address: escrowAddress, abi: policy.abi, functionName: "nextEscrowId" });
    await write(wallet, "createEscrow", [terms]);
    await write(unlocked(agent), "reserve", [escrowId]);
    const submissionHash = hash(`submission:${scenario}`), evidenceRoot = hash(`evidence:${scenario}`);
    await write(unlocked(agent), "submit", [escrowId, submissionHash, evidenceRoot]);
    if (scenario === "unresolved_timeout") {
      await warp(terms.backupDeadline);
      await write(unlocked(backup), "timeout", [escrowId]);
    } else {
      const attestation = { escrowId, taskHash: terms.taskHash, manifestHash: terms.manifestHash, policyHash: terms.policyHash, submissionHash, evidenceRoot, result: scenario === "release" ? 1 : 2, nonce: escrowId, expiry: terms.verificationDeadline };
      const signature = await unlocked(primary).signTypedData({ domain: policyDomain(31337, escrowAddress), types: verificationTypes, primaryType: "Verification", message: attestation });
      await write(wallet, "attestVerification", [attestation, signature]);
      await write(wallet, "propose", [escrowId, scenario === "release", scenario === "release" ? `0x${"0".repeat(64)}` : terms.criteriaRoot, hash("executed-smoke-test"), []]);
      await warp(terms.challengeDeadline);
      await write(unlocked(backup), "finalizeProposal", [escrowId]);
    }
    const final = await get(escrowId);
    const expectedStatus = scenario === "release" ? 3 : scenario === "rejection_refund" ? 4 : 5;
    const reward = scenario === "release" ? 100_000_000n : 0n;
    if (final.status !== expectedStatus || await balance(escrowAddress) !== 0n || await balance(agent) !== beforeAgent + reward || await balance(sponsorAddress) !== beforeSponsor - reward) {
      throw new Error(`Smoke test failed state/balance assertions: ${scenario}`);
    }
    results.push({ scenario, escrowId: String(escrowId), status: final.status, confirmed: true });
  }
  await writeFile(resolve(directory, "local-chain-smoke.json"), JSON.stringify(results, null, 2) + "\n");
  console.log("Local-chain smoke tests passed: release, rejection refund, unresolved timeout; all balances conserved.");
}
