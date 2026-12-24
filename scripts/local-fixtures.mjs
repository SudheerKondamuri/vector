// Disposable local-chain fixtures shared by scripts/competitive-local.mjs and scripts/compose-verify.mjs.
// Only for chain 31337 with the public Anvil test mnemonic; never used against another network.
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import solc from "solc";
import { toHex } from "viem";
import { mnemonicToAccount } from "viem/accounts";

export const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";
export const DEMO_ACCOUNTS = ["sponsor", "primary", "backup", "operator-a", "operator-b", "operator-c", "admin"];

/** The attestor of the local stack: the account after the demo accounts. Its key is as public as the test mnemonic. */
export function demoAttestor(mnemonic = ANVIL_MNEMONIC) {
  const account = mnemonicToAccount(mnemonic, { addressIndex: DEMO_ACCOUNTS.length });
  return { address: account.address, key: toHex(account.getHdKey().privateKey), account };
}

export async function compile() {
  // The current escrow (generation 4) and the test token defined beside the generation 2 tests, which import the
  // generation 2 source.
  const paths = ["src/VectorCompetitionEscrow.sol", "test/VectorCompetitionEscrowV2.t.sol", "legacy/VectorCompetitionEscrowV2.sol"];
  const sources = Object.fromEntries(await Promise.all(paths.map(async path => [path, { content: await readFile(`contracts/${path}`, "utf8") }])));
  const output = JSON.parse(solc.compile(JSON.stringify({ language: "Solidity", sources, settings: {
    optimizer: { enabled: true, runs: 200 }, evmVersion: "shanghai", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
  } })));
  if (output.errors?.some(item => item.severity === "error")) throw new Error("Could not compile local competition fixtures.");
  return [output.contracts[paths[0]].VectorCompetitionEscrow, output.contracts[paths[1]].CompetitionTestToken];
}

/** Creates the demo accounts (verified, one shared password), a session each, and reviewer grants for primary and backup. */
export async function seed(database, accounts, password) {
  const db = new pg.Client({ connectionString: database });
  await db.connect();
  try {
    // Accounts live in the relational identity tables (migration 011).
    const { rows: [{ count }] } = await db.query("SELECT count(*)::int AS count FROM vector_accounts");
    if (count) throw new Error("The demo database must be empty.");
    const time = new Date().toISOString();
    const salt = randomBytes(16).toString("hex");
    const derived = scryptSync(password, Buffer.from(salt, "hex"), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const passwordHash = `scrypt$16384$8$1$${salt}$${derived.toString("hex")}`;
    await db.query("BEGIN");
    for (const account of accounts) {
      await db.query(`INSERT INTO vector_accounts (id, name, email, created_at, password_hash, role, email_verified_at) VALUES ($1,$2,$3,$4,$5,$6,$4)`,
        [account.id, account.name, account.email, time, passwordHash, account.name === "admin" ? "admin" : "member"]);
      await db.query("INSERT INTO vector_account_sessions (token_hash, user_id, created_at, expires_at) VALUES ($1,$2,$3,$4)",
        [createHash("sha256").update(account.session).digest("hex"), account.id, time, new Date(Date.now() + 7200000).toISOString()]);
    }
    for (const userId of ["fixture-primary", "fixture-backup"]) {
      await db.query("INSERT INTO vector_reviewer_grants (user_id, granted_by, granted_at) VALUES ($1, 'fixture-admin', $2)", [userId, time]);
    }
    await db.query("COMMIT");
  } finally { await db.end(); }
}
