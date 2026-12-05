#!/usr/bin/env node
/** Exercises the real encrypted backup scripts against explicitly isolated local PostgreSQL databases. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFile, chmod, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import pg from "pg";
import { canonicalJson, sha256 } from "../lib/vector/canonical.ts";
import { validateEvidenceBundle } from "../lib/vector/evidence.ts";
import { createPostgresPilotStore } from "../lib/pilot-server/store.ts";

const execute = promisify(execFile);
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL must identify an existing loopback test/integration database.");
const source = new URL(process.env.DATABASE_URL);
if (!["postgres:", "postgresql:"].includes(source.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(source.hostname) || !/^\/[a-z0-9_]*(test|smoke|integration)[a-z0-9_]*$/.test(source.pathname)) throw new Error("This drill only accepts explicitly named local test databases.");
source.searchParams.delete("options"); // Back up every schema, independently of any worker search_path.
const targetName = process.env.VECTOR_BACKUP_SMOKE_RESTORE_DATABASE ?? "vector_restore_test";
if (!/^vector_restore_test(?:_[a-z0-9_]+)?$/.test(targetName) || source.pathname === `/${targetName}`) throw new Error("Restore target must be a separate vector_restore_test database.");
const target = new URL(source); target.pathname = `/${targetName}`;
const output = resolve(process.env.VECTOR_BACKUP_SMOKE_OUTPUT ?? "/tmp/vector-backup-smoke");
await mkdir(output, { recursive: true, mode: 0o700 });
const runDirectory = await mkdtemp(join(output, "run-"));
const report = { mode: "local-postgresql-backup-drill", sourceDatabase: source.pathname.slice(1), restoredDatabase: targetName, passed: false };
let stage = "checking source records";
const log = message => { stage = message; console.log(`[backup-drill] ${message}`); };
const identifier = name => `"${name.replaceAll('"', '""')}"`;
const withClient = async (url, callback) => { const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 5000 }); try { await client.connect(); return await callback(client); } finally { await client.end(); } };
async function snapshot(url) {
  return withClient(url, async client => {
    const tables = (await client.query("SELECT table_schema FROM information_schema.tables WHERE table_name = 'vector_pilot_state' AND table_type = 'BASE TABLE' ORDER BY table_schema")).rows;
    const snapshots = [];
    for (const { table_schema: schema } of tables) {
      const rows = (await client.query(`SELECT id, payload FROM ${identifier(schema)}.vector_pilot_state ORDER BY id`)).rows;
      for (const { id, payload } of rows) {
        const tasks = payload.vector?.tasks ?? [];
        const commitments = tasks.map(task => {
          assert.equal(task.manifestHash, `0x${sha256(canonicalJson(task.manifest))}`, `${schema}: manifest commitment`);
          if (task.submission) {
            assert.equal(task.submission.artifactHash, sha256(task.submission.patch), `${schema}: artifact commitment`);
            if (task.submission.bundle) validateEvidenceBundle(task.submission.bundle, task.submission.evidenceRoot);
          }
          return { taskId: task.id, status: task.status, manifestHash: task.manifestHash, artifactHash: task.submission?.artifactHash ?? null, evidenceRoot: task.submission?.evidenceRoot ?? null,
            historyHash: sha256(canonicalJson({ proposal: task.proposal ?? null, challenges: task.challenges, reviews: task.reviews, transactions: task.transactions, chain: task.chain ?? null })),
            transactions: task.transactions.length, challenges: task.challenges.length, reviews: task.reviews.length };
        });
        snapshots.push({ schema, id, payloadSha256: sha256(canonicalJson(payload)), users: payload.users?.length ?? (await client.query(`SELECT count(*)::int AS count FROM ${identifier(schema)}.vector_accounts`).catch(() => ({ rows: [{ count: 0 }] }))).rows[0].count, taskCount: tasks.length, eventCount: payload.vector?.events.length ?? 0, commitments });
      }
    }
    return snapshots;
  });
}
const databaseShape = async url => withClient(url, async client => ({
  tables: (await client.query("SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema,table_name")).rows,
  sentinel: (await client.query("SELECT marker FROM public.vector_restore_guard ORDER BY marker")).rows,
}));

try {
  const original = await snapshot(source);
  assert.ok(original.some(state => state.taskCount > 0), "A populated workflow database is required; an empty dump is not a meaningful drill.");
  assert.ok(original.flatMap(state => state.commitments).some(task => task.evidenceRoot), "Portable evidence is required.");
  report.sourceSnapshot = original;
  const passphrase = randomBytes(48).toString("base64url");
  const trace = join(runDirectory, "postgres-tool-calls.jsonl");
  await appendFile(trace, "", { mode: 0o600 });
  const env = { ...process.env, DATABASE_URL: source.toString(), VECTOR_BACKUP_PASSPHRASE: passphrase, VECTOR_BACKUP_DIR: runDirectory, VECTOR_RESTORE_DATABASE_URL: target.toString(), VECTOR_RESTORE_CONFIRM: "RESTORE_VECTOR" };
  const container = process.env.VECTOR_BACKUP_SMOKE_CONTAINER;
  if (container) {
    if (!/^vector[-a-z0-9_]+$/.test(container) || source.port !== "15439") throw new Error("Container adapters require a vector-named disposable container and local PostgreSQL port 15439.");
    const bin = await mkdtemp(join(tmpdir(), "vector-pg-tools-"));
    const wrapper = `#!/usr/bin/env node
import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { basename } from "node:path";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
const tool=basename(process.argv[1]);
const args=process.argv.slice(2);
const dbIndex=args.indexOf("--dbname"); assert.ok(dbIndex>=0);
const url=new URL(args[dbIndex+1]);
assert.ok(["127.0.0.1","localhost","[::1]"].includes(url.hostname)); assert.equal(url.port,"15439");
assert.ok([${JSON.stringify(source.pathname)},${JSON.stringify(target.pathname)}].includes(url.pathname));
url.hostname="127.0.0.1"; url.port="5432"; args[dbIndex+1]=url.toString();
let file;
if(tool==="pg_dump") { const index=args.indexOf("--file"); assert.ok(index>=0); file=args[index+1]; args.splice(index,2); }
else { assert.equal(tool,"pg_restore"); file=args.pop(); }
await appendFile(${JSON.stringify(trace)},JSON.stringify({tool,at:new Date().toISOString()})+"\\n");
const child=spawn("docker",["exec",...(tool==="pg_restore"?["-i"]:[]),${JSON.stringify(container)},tool,...args],{stdio:[tool==="pg_restore"?"pipe":"ignore",tool==="pg_dump"?"pipe":"inherit","inherit"],shell:false});
const completion=new Promise((resolve,reject)=>{child.on("error",reject);child.on("close",code=>code===0?resolve():reject(new Error(tool+" failed with code "+code)));});
await Promise.all([completion,tool==="pg_dump"?pipeline(child.stdout,createWriteStream(file,{mode:0o600})):pipeline(createReadStream(file),child.stdin)]);
`;
    for (const tool of ["pg_dump", "pg_restore"]) { const path = join(bin, tool); await writeFile(path, wrapper, { mode: 0o700 }); await chmod(path, 0o700); }
    env.PATH = `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`;
    report.postgresTools = "actual container pg_dump/pg_restore, streamed by temporary local adapters";
  } else report.postgresTools = "host pg_dump/pg_restore";
  log("creating actual AES-256-GCM encrypted backup");
  const backedUp = await execute(process.execPath, ["--no-warnings", "scripts/backup.mjs"], { env, timeout: 120000, maxBuffer: 1024 * 1024 });
  const backupEvent = JSON.parse(backedUp.stdout.trim()); assert.equal(backupEvent.event, "backup-created");
  const backupPath = join(runDirectory, backupEvent.file); report.backupFile = backupPath; report.backupBytes = backupEvent.bytes;
  assert.equal((await stat(backupPath)).mode & 0o777, 0o600);
  const ciphertext = await readFile(backupPath), headerEnd = ciphertext.indexOf(10);
  const header = JSON.parse(ciphertext.subarray(0, headerEnd).toString("utf8")); assert.equal(header.algorithm, "aes-256-gcm");
  assert.equal(ciphertext.includes(Buffer.from("Workflow release")), false, "Database contents must not appear in the encrypted backup");
  assert.deepEqual(await snapshot(source), original, "Backup must not mutate source records");
  log("creating a fresh restore database with an integrity sentinel");
  await withClient(source, async client => {
    assert.equal((await client.query("SELECT 1 FROM pg_database WHERE datname=$1", [targetName])).rowCount, 0, "Restore target already exists; choose a new VECTOR_BACKUP_SMOKE_RESTORE_DATABASE instead of replacing it.");
    await client.query(`CREATE DATABASE ${identifier(targetName)}`);
  });
  const marker = randomBytes(20).toString("hex");
  await withClient(target, async client => { await client.query("CREATE TABLE public.vector_restore_guard(marker TEXT PRIMARY KEY)"); await client.query("INSERT INTO public.vector_restore_guard(marker) VALUES ($1)", [marker]); });
  const before = await databaseShape(target);
  const restoreCalls = async () => (await readFile(trace, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.tool === "pg_restore").length;
  const rejectRestore = async changes => {
    let rejected = false;
    try { await execute(process.execPath, ["--no-warnings", "scripts/restore.mjs"], { env: { ...env, VECTOR_BACKUP_FILE: backupPath, ...changes }, timeout: 30000, maxBuffer: 1024 * 1024 }); }
    catch (error) { rejected = true; assert.match(error.stderr ?? error.message, /authenticate|auth|Unsupported state/i); }
    assert.equal(rejected, true, "Authenticated decryption must reject invalid input");
    assert.deepEqual(await databaseShape(target), before, "Rejected encrypted backup must not mutate the database");
    if (container) assert.equal(await restoreCalls(), 0, "pg_restore must not run before authenticated decryption finishes");
  };
  log("rejecting wrong passphrase and tampered ciphertext before database mutation");
  await rejectRestore({ VECTOR_BACKUP_PASSPHRASE: randomBytes(48).toString("base64url") }); report.wrongPassphraseRejectedBeforeRestore = true;
  const tampered = Buffer.from(ciphertext); tampered[headerEnd + 1 + Math.floor((ciphertext.length - headerEnd - 17) / 2)] ^= 1;
  const tamperedPath = join(runDirectory, "tampered.dump.enc"); await writeFile(tamperedPath, tampered, { mode: 0o600 });
  await rejectRestore({ VECTOR_BACKUP_FILE: tamperedPath }); report.tamperedCiphertextRejectedBeforeRestore = true;
  log("restoring authenticated archive into the separate test database");
  const restored = await execute(process.execPath, ["--no-warnings", "scripts/restore.mjs"], { env: { ...env, VECTOR_BACKUP_FILE: backupPath }, timeout: 120000, maxBuffer: 1024 * 1024 });
  assert.equal(JSON.parse(restored.stdout.trim()).event, "backup-restored");
  if (container) assert.equal(await restoreCalls(), 1);
  const recovered = await snapshot(target); assert.deepEqual(recovered, original, "Restored payloads, manifests, artifacts, evidence roots and history must match exactly");
  for (const recoveredState of recovered) {
    const applicationUrl = new URL(target); applicationUrl.searchParams.set("options", `-c search_path=${recoveredState.schema}`);
    const applicationStore = createPostgresPilotStore(applicationUrl.toString());
    try { assert.equal(sha256(canonicalJson(await applicationStore.read())), recoveredState.payloadSha256, "Native application storage must accept the restored state without changing it"); }
    finally { await applicationStore.close(); }
  }
  report.applicationStoreReadValidated = true;
  assert.deepEqual(await snapshot(source), original, "Restore must not mutate the source database");
  assert.equal((await databaseShape(target)).sentinel[0].marker, marker);
  report.restoredSchemas = recovered.map(state => state.schema);
  report.restoredTasks = recovered.reduce((sum, state) => sum + state.taskCount, 0);
  report.restoredEvidenceBundles = recovered.flatMap(state => state.commitments).filter(task => task.evidenceRoot).length;
  report.exactPayloadHashesMatch = true; report.sourceUnchanged = true; report.algorithm = header.algorithm; report.passed = true; report.completedAt = new Date().toISOString();
  log("encrypted backup, guarded negative checks and exact restore comparison passed");
} catch (error) {
  report.error = { stage, message: error.message, ...(error.stderr ? { stderr: String(error.stderr).slice(0, 2500) } : {}) };
  process.exitCode = 1; console.error(`[backup-drill] Failed at ${stage}: ${error.message}`);
} finally {
  await writeFile(join(output, "results.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
}
