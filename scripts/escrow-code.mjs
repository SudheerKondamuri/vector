#!/usr/bin/env node
/**
 * Regenerates lib/competitive/escrow-code.json: the expected runtime code of every escrow contract generation this
 * build can settle, compiled with the pinned solc (package.json) and the settings in contracts/foundry.toml.
 *
 * The web process uses it to refuse a configured escrow address whose deployed code is not one of these contracts
 * (lib/competitive/contracts.ts). The trailing CBOR metadata is removed and immutable slots (the token address) are
 * zeroed, so the comparison does not depend on file paths or on the token a deployment was constructed with.
 *
 * Usage: node scripts/escrow-code.mjs [--check]   (--check exits 1 when the committed file is out of date)
 */
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import solc from "solc";

const ROOT = new URL("../", import.meta.url);
const OUTPUT = new URL("lib/competitive/escrow-code.json", ROOT);
const GENERATIONS = [
  { generation: 1, source: "legacy/VectorCompetitionEscrowV1.sol", version: null },
  { generation: 2, source: "legacy/VectorCompetitionEscrowV2.sol", version: "vector-competition-escrow/2" },
  { generation: 3, source: "legacy/VectorCompetitionEscrowV3.sol", version: "vector-competition-escrow/3" },
  { generation: 4, source: "src/VectorCompetitionEscrow.sol", version: "vector-competition-escrow/4" },
];

function compile(path, content) {
  const input = { language: "Solidity", sources: { [path]: { content } }, settings: {
    optimizer: { enabled: true, runs: 200 }, evmVersion: "shanghai",
    outputSelection: { "*": { VectorCompetitionEscrow: ["evm.deployedBytecode.object", "evm.deployedBytecode.immutableReferences"] } },
  } };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (output.errors ?? []).filter(item => item.severity === "error");
  if (errors.length) throw new Error(`${path}: ${errors.map(item => item.formattedMessage).join("\n")}`);
  return output.contracts[path].VectorCompetitionEscrow.evm.deployedBytecode;
}

/** Runtime code without the CBOR metadata trailer (its length is the final two bytes). */
export function stripMetadata(hex) {
  const code = hex.replace(/^0x/, "");
  const length = parseInt(code.slice(-4), 16);
  return code.slice(0, code.length - 4 - length * 2);
}

const generations = [];
for (const item of GENERATIONS) {
  const content = await readFile(new URL(`contracts/${item.source}`, ROOT), "utf8");
  const built = compile(item.source, content);
  const immutables = Object.values(built.immutableReferences ?? {}).flat().map(({ start, length }) => ({ start, length }));
  let runtime = stripMetadata(built.object);
  for (const { start, length } of immutables) runtime = runtime.slice(0, start * 2) + "00".repeat(length) + runtime.slice((start + length) * 2);
  generations.push({ generation: item.generation, version: item.version, source: `contracts/${item.source}`,
    sourceSha256: createHash("sha256").update(content).digest("hex"), runtime, immutables });
}
const text = `${JSON.stringify({ compiler: solc.version(), optimizer: "on, 200 runs", evm: "shanghai", generations }, null, 2)}\n`;

if (process.argv.includes("--check")) {
  const current = await readFile(OUTPUT, "utf8").catch(() => "");
  if (current !== text) { console.error("lib/competitive/escrow-code.json is out of date. Run node scripts/escrow-code.mjs."); process.exit(1); }
  console.log("lib/competitive/escrow-code.json is current.");
} else {
  await writeFile(OUTPUT, text);
  console.log(`Wrote lib/competitive/escrow-code.json (${generations.length} generations, solc ${solc.version()}).`);
}
