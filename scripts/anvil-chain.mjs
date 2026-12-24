#!/usr/bin/env node
/**
 * Tools for a deployment that hosts its own disposable test chain (docker-compose.anvil.yml). Test value only.
 *
 *   node scripts/anvil-chain.mjs new                    Prints a new private ANVIL_MNEMONIC and the settlement profile
 *                                                       its contracts will have. Offline; run it before deploying.
 *   node scripts/anvil-chain.mjs setup                  Deploys the test token and the generation 4 escrow from the
 *                                                       chain's first account (once; later runs find them) and prints
 *                                                       the VECTOR_COMPETITIVE_SETTLEMENT_PROFILE line.
 *   node scripts/anvil-chain.mjs fund ADDRESS [TOKENS]  Sends 1 test ETH for gas and mints TOKENS test tokens
 *                                                       (default 1000) to ADDRESS, so a tester can fund tasks.
 *
 * VECTOR_ATTESTOR_ADDRESS (optional) puts an attestor into the printed profile; setup also gives it test ETH for gas.
 * Create its key first: node worker/attestor.ts --new-key FILE. Without one, every task needs two reviewers.
 *
 * Reads ANVIL_MNEMONIC (the chain's private mnemonic, never printed) and VECTOR_COMPETITIVE_RPC_URL.
 * Refuses any chain other than 31337.
 */
import { createPublicClient, createWalletClient, getContractAddress, http, isAddress, parseAbi, parseEther, parseUnits } from "viem";
import { english, generateMnemonic, mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { profileSetting, testPolicyV4 } from "../lib/competitive/funding.ts";
import { compile } from "./local-fixtures.mjs";

const [command, target, amount = "1000"] = process.argv.slice(2);
const fail = (message, code = 1) => { process.stderr.write(`${message}\n`); process.exit(code); };
if (!["new", "setup", "fund"].includes(command) || (command === "fund" && (!target || !isAddress(target) || !/^\d{1,9}$/.test(amount)))) {
  fail("Usage: node scripts/anvil-chain.mjs new | setup | fund ADDRESS [TOKENS]", 2);
}
const attestor = process.env.VECTOR_ATTESTOR_ADDRESS?.trim() || undefined;
if (attestor && !isAddress(attestor)) fail("VECTOR_ATTESTOR_ADDRESS must be an address.", 2);
// The token and escrow are the deployer's first two transactions, so their addresses are known in advance.
const contractsOf = deployer => ({ tokenAddress: getContractAddress({ from: deployer.address, nonce: 0n }), contractAddress: getContractAddress({ from: deployer.address, nonce: 1n }) });
if (command === "new") {
  const phrase = generateMnemonic(english);
  const planned = contractsOf(mnemonicToAccount(phrase, { addressIndex: 0 }));
  process.stdout.write(`ANVIL_MNEMONIC='${phrase}'\nVECTOR_COMPETITIVE_SETTLEMENT_PROFILE='${profileSetting(testPolicyV4, planned.contractAddress, planned.tokenAddress, attestor)}'\n`);
  process.exit(0);
}
const mnemonic = process.env.ANVIL_MNEMONIC?.trim();
const rpcUrl = process.env.VECTOR_COMPETITIVE_RPC_URL;
if (!mnemonic || !rpcUrl) fail("Set ANVIL_MNEMONIC and VECTOR_COMPETITIVE_RPC_URL.", 2);

const chain = createPublicClient({ chain: foundry, transport: http(rpcUrl, { timeout: 10_000 }) });
if (await chain.getChainId() !== 31337) fail("This tool only works on the disposable chain 31337.");
const deployer = mnemonicToAccount(mnemonic, { addressIndex: 0 });
const wallet = createWalletClient({ account: deployer, chain: foundry, transport: http(rpcUrl) });
const { tokenAddress, contractAddress } = contractsOf(deployer);
const deployed = async address => ((await chain.getCode({ address })) ?? "0x") !== "0x";

if (command === "setup") {
  if (!(await deployed(tokenAddress)) || !(await deployed(contractAddress))) {
    if (await chain.getTransactionCount({ address: deployer.address }) !== 0) {
      fail("The deployer account has sent transactions but the contracts are missing: this chain was not set up by this tool.");
    }
    const [escrow, token] = await compile();
    for (const [artifact, args] of [[token, []], [escrow, [tokenAddress]]]) {
      const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}`, args });
      const receipt = await chain.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") fail("A deployment transaction failed.");
    }
    process.stderr.write("Deployed the test token and escrow generation 4.\n");
  } else process.stderr.write("The test token and escrow are already deployed.\n");
  if (attestor && await chain.getBalance({ address: attestor }) === 0n) {
    await chain.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: attestor, value: parseEther("10") }) });
  }
  process.stdout.write(`VECTOR_COMPETITIVE_SETTLEMENT_PROFILE='${profileSetting(testPolicyV4, contractAddress, tokenAddress, attestor)}'\n`);
} else {
  if (!(await deployed(tokenAddress))) fail("Run setup first.");
  const eth = await wallet.sendTransaction({ to: target, value: parseEther("1") });
  const mint = await wallet.writeContract({ address: tokenAddress, abi: parseAbi(["function mint(address receiver,uint256 amount)"]),
    functionName: "mint", args: [target, parseUnits(amount, 6)] });
  for (const hash of [eth, mint]) await chain.waitForTransactionReceipt({ hash });
  process.stdout.write(`Sent 1 test ETH and ${amount} test tokens to ${target}.\n`);
}
