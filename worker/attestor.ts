/**
 * The attestor process: signs established outcomes of agreements that name its address (lib/competitive/attestation.ts). It is the
 * only process that reads the attestor key, from VECTOR_ATTESTOR_KEY_FILE. Give no other process that file.
 *
 *   node worker/attestor.ts                 run until stopped
 *   node worker/attestor.ts --once          one pass
 *   node worker/attestor.ts --check-config  check the settings and print the address
 *   node worker/attestor.ts --new-key FILE  create a key in a new file and print its address, never the key
 *   node worker/attestor.ts --withdraw ID   withdraw from the agreement of this task, which cancels an outcome that was announced for
 *                                           it. Only needed after a restore from a backup, when the attestor cannot tell by itself
 *
 * With test ether on its address it also sends the transactions it signed, and the payment or refund when an announcement has waited
 * 48 hours. Without, anybody involved can send them.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { attest, attestorFunded, attestorSender, withdraw } from "../lib/competitive/attestation.ts";
import { configurationReport } from "../lib/competitive/config.ts";
import { workerIdentity } from "../lib/competitive/jobs.ts";
import { settlementProfile } from "../lib/competitive/validation.ts";
import { poolFor } from "../lib/platform/database.ts";
import { beat } from "../lib/platform/heartbeat.ts";
import { report } from "../lib/platform/report.ts";

if (process.argv.includes("--new-key")) {
  const file = process.argv[process.argv.indexOf("--new-key") + 1];
  const created = generatePrivateKey();
  // `wx`: an existing key is never replaced, because funded agreements may name its address.
  try { writeFileSync(file ?? "", `${created}\n`, { mode: 0o600, flag: "wx" }); }
  catch (error) { process.stderr.write(`Could not create the key file (${(error as NodeJS.ErrnoException).code ?? "error"}). Name a file that does not exist yet.\n`); process.exit(1); }
  process.stdout.write(`VECTOR_ATTESTOR_ADDRESS=${privateKeyToAccount(created).address}\n`);
  process.exit(0);
}
const problems = [...configurationReport().problems];
let key = "";
try { key = readFileSync(process.env.VECTOR_ATTESTOR_KEY_FILE ?? "", "utf8").trim(); } catch { problems.push("VECTOR_ATTESTOR_KEY_FILE: name a readable file with the attestor's private key."); }
// Never print what the file holds, only what is wrong with it.
if (key && !/^0x[0-9a-fA-F]{64}$/.test(key)) problems.push("VECTOR_ATTESTOR_KEY_FILE: the file must hold one private key, as 0x and 64 hexadecimal digits.");
if (!process.env.VECTOR_COMPETITIVE_RPC_URL) problems.push("VECTOR_COMPETITIVE_RPC_URL: required. The attestor checks the chain before it signs.");
const account = problems.length ? null : privateKeyToAccount(key as `0x${string}`);
key = "";
const named = problems.length ? null : settlementProfile()?.attestor ?? null;
if (account && named && account.address.toLowerCase() !== named) problems.push(`VECTOR_ATTESTOR_KEY_FILE: the key belongs to ${account.address}, but the settlement profile names ${named}.`);
for (const line of problems) process.stderr.write(`Configuration problem: ${line}\n`);
if (process.argv.includes("--check-config") || !account || problems.length) {
  if (!problems.length) process.stdout.write(`Attestor ${account!.address}. ${named ? "New agreements name it." : "The settlement profile names no attestor, so it only serves earlier agreements."}\n`);
  process.exit(problems.length ? 1 : 0);
}
const pool = poolFor(process.env.DATABASE_URL!);
let stopping = false;
/** These repeat on every pass until somebody acts. Each is reported once. */
const standing = ["refused", "kept", "failed"];
const reported = new Set<string>();
const send = attestorSender(account);
const withdrawal = process.argv.indexOf("--withdraw");
if (withdrawal > 0) {
  const id = process.argv[withdrawal + 1] ?? "";
  try {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("Name the task by its ID");
    for (const event of await withdraw(account, id, send)) process.stdout.write(`${JSON.stringify(event)}\n`);
  } catch (error) { process.stderr.write(`Not withdrawn: ${(error as Error).message}\n`); process.exitCode = 1; }
  await pool.end();
  process.exit();
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { stopping = true; });
process.stdout.write(`Attestor ${account.address} started.\n`);
const identity = workerIdentity();
/** The administration page shows whether this runs, and whether it can pay for its transactions. */
const alive = async () => beat(pool, identity, "attestor", { kind: "attestor", address: account.address.toLowerCase(), funded: await attestorFunded(account.address).catch(() => null) });
try {
  do {
    await alive().catch((error: unknown) => { report("heartbeat", error); });
    try {
      for (const event of await attest(pool, account, { send })) {
        const line = JSON.stringify(event);
        if (standing.includes(event.action) && reported.has(line)) continue;
        reported.add(line);
        process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
      }
    } catch (error) {
      report("attestor", error);
      if (process.argv.includes("--once")) process.exitCode = 1;
    }
    for (let waited = 0; waited < 10_000 && !stopping && !process.argv.includes("--once"); waited += 500) await delay(500);
  } while (!stopping && !process.argv.includes("--once"));
} finally { await pool.end(); }
