#!/usr/bin/env node
/** Disposable PostgreSQL + HTTP/CLI + container worker + Anvil integration exercise. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, scryptSync } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { promisify } from "node:util";
import pg from "pg";
import { createPublicClient, createWalletClient, erc20Abi, http } from "viem";
import { anvil } from "viem/chains";

const execute = promisify(execFile);
const output = resolve(process.env.VECTOR_WORKFLOW_OUTPUT ?? "/tmp/vector-workflow-smoke");
const rpcUrl = process.env.VECTOR_RPC_URL ?? "http://127.0.0.1:8545";
const image = process.env.VECTOR_VERIFIER_IMAGE;
if (!image || !/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error("VECTOR_VERIFIER_IMAGE must identify an existing immutable Docker image.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL must target a disposable local test database.");
const database = new URL(process.env.DATABASE_URL), rpc = new URL(rpcUrl);
const local = new Set(["127.0.0.1", "localhost", "[::1]"]);
if (!local.has(database.hostname) || !/^\/[a-z0-9_]*(test|smoke|integration)[a-z0-9_]*$/.test(database.pathname)) throw new Error("Only explicitly named loopback test/smoke/integration databases are accepted.");
if (!local.has(rpc.hostname)) throw new Error("Only loopback Anvil RPC is accepted.");
await mkdir(output, { recursive: true });
const run = `${Date.now()}_${randomBytes(4).toString("hex")}`;
const schema = `vector_workflow_${run}`;
const report = { run, schema, mode: "local-integration", postgres: true, runnerImage: image, rpcUrl, http: true, cli: [], scenarios: [], passed: false };
let server, store, stage = "setup";
const sessionConfig = join(output, `agent-session-${run}.json`);
const log = (message) => { stage = message; console.log(`[workflow] ${message}`); };
try {
  // A fresh schema makes reruns independent without deleting any existing database records.
  const db = new pg.Client({ connectionString: database.toString(), connectionTimeoutMillis: 5000 });
  try { await db.connect(); await db.query(`CREATE SCHEMA ${schema}`); } finally { await db.end(); }
  database.searchParams.set("options", `-c search_path=${schema}`);
  Object.assign(process.env, { DATABASE_URL: database.toString(), VECTOR_STORAGE: "postgres", NODE_ENV: "development", VECTOR_E2E_MODE: "false", VECTOR_CHAIN_ID: "31337", VECTOR_RPC_URL: rpcUrl, VECTOR_PUBLIC_RPC_URL: rpcUrl, VECTOR_CONFIRMATIONS: "1", VECTOR_POLICY_UNIT_SECONDS: "1", VECTOR_SIGN_UP: "invitation", SESSION_SECRET: randomBytes(40).toString("hex") });
  log("migrating isolated PostgreSQL schema");
  await execute(process.execPath, ["scripts/migrate.mjs"], { env: process.env, timeout: 30000 });
  log("deploying local test token and policy escrow");
  await execute(process.execPath, ["--no-warnings", "scripts/deploy-local.mjs"], { env: { ...process.env, VECTOR_LOCAL_CHAIN_OUTPUT_DIR: output }, timeout: 60000, maxBuffer: 1024 * 1024 });
  const deployment = JSON.parse(await readFile(join(output, "local-chain.json"), "utf8"));
  Object.assign(process.env, { VECTOR_ESCROW_ADDRESS: deployment.escrowAddress, VECTOR_TOKEN_ADDRESS: deployment.tokenAddress });
  report.escrowAddress = deployment.escrowAddress; report.tokenAddress = deployment.tokenAddress;
  const transport = http(rpcUrl); const chain = createPublicClient({ chain: anvil, transport, cacheTime: 0 });
  assert.equal(await chain.getChainId(), 31337);
  const wallet = (address) => createWalletClient({ account: address, chain: anvil, transport });
  log("loading native API and worker modules");
  const { handleVectorRequest } = await import("../lib/vector/http.ts");
  const { getPilotStore, sha256 } = await import("../lib/pilot-server/store.ts");
  const { createApiToken, grantReviewer } = await import("../lib/pilot-server/marketplace-access.ts");
  const { processVectorJob } = await import("../lib/vector/jobs.ts");
  store = getPilotStore(); assert.equal(store.postgres, true);
  const participants = Object.fromEntries(["sponsor", "agent", "primary", "backup"].map((role, index) => [role, {
    id: `workflow-${run}-${role}`, address: deployment.accounts[index], session: randomBytes(32).toString("base64url"),
  }]));
  const createdAt = new Date().toISOString(), expiresAt = new Date(Date.now() + 86400000).toISOString();
  const salt = randomBytes(16).toString("hex"); const passwordHash = `scrypt$16384$8$1$${salt}$${scryptSync("synthetic-workflow-password", Buffer.from(salt, "hex"), 64).toString("hex")}`;
  const admin = { id: `workflow-admin-${run}`, session: randomBytes(32).toString("base64url") };
  await store.mutate(state => {
    assert.equal(state.users.length, 0, "New schema must be empty");
    for (const [role, participant] of Object.entries(participants)) {
      state.users.push({ id: participant.id, name: `Workflow ${role}`, email: `${role}-${run}@workflow.invalid`, createdAt, emailVerifiedAt: createdAt, passwordHash, role: "member" });
      state.sessions.push({ tokenHash: sha256(participant.session), userId: participant.id, createdAt, expiresAt });

    }
    state.users.push({ id: admin.id, name: "Workflow administrator", email: `admin-${run}@workflow.invalid`, role: "admin", createdAt, emailVerifiedAt: createdAt, passwordHash });
    state.sessions.push({ tokenHash: sha256(admin.session), userId: admin.id, createdAt, expiresAt });
  });
  for (const role of ["primary", "backup"]) await grantReviewer({ email: `${role}-${run}@workflow.invalid` }, admin.session);
  const credential = await createApiToken({ name: "Isolated smoke CLI", scopes: ["tasks:read", "reservations:write", "submissions:write", "submissions:read"] }, participants.agent.session);
  server = createServer(async (incoming, outgoing) => {
    try {
      const chunks = []; for await (const chunk of incoming) chunks.push(chunk);
      const request = new Request(`${process.env.VECTOR_APP_ORIGIN}${incoming.url}`, { method: incoming.method, headers: incoming.headers, ...(["GET", "HEAD"].includes(incoming.method) ? {} : { body: Buffer.concat(chunks) }) });
      const response = await handleVectorRequest(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) { outgoing.writeHead(500, { "content-type": "application/json" }); outgoing.end(JSON.stringify({ error: error.message })); }
  });
  await new Promise((resolveReady, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolveReady); });
  const origin = `http://127.0.0.1:${server.address().port}`; process.env.VECTOR_APP_ORIGIN = origin; report.httpOrigin = origin;
  assert.equal((await fetch(`${origin}/api/vector/bootstrap`)).status, 401);
  report.unauthenticatedAccessRejected = true;
  const api = async (role, path, method = "GET", body) => {
    const response = await fetch(`${origin}/api/vector${path}`, { method, headers: { cookie: `vector_pilot_session=${participants[role].session}`, origin, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const payload = await response.json(); assert.equal(response.ok, true, `${method} ${path}: ${response.status} ${JSON.stringify(payload)}`); return payload;
  };

  await writeFile(sessionConfig, JSON.stringify({ api: `${origin}/api/vector`, kind: "session", token: participants.agent.session }), { flag: "wx", mode: 0o600 });
  const cli = async (args, human = false) => {
    const result = await execute(process.execPath, ["--no-warnings", "cli/vector.ts", ...args], {
      env: { ...process.env, VECTOR_API_URL: `${origin}/api/vector`, VECTOR_TOKEN: human ? "" : credential.token, VECTOR_CREDENTIALS: sessionConfig },
      timeout: 30000, maxBuffer: 4 * 1024 * 1024,
    });
    report.cli.push(args.slice(0, 2).join(" ")); return JSON.parse(result.stdout);
  };
  log("linking four participant wallets through signed HTTP challenges");
  for (const [role, participant] of Object.entries(participants)) {
    const challenge = await api(role, "/profile/challenge", "POST", { address: participant.address });
    const signature = await wallet(participant.address).signMessage({ message: challenge.message });
    const saved = await api(role, "/profile", "POST", { challengeId: challenge.id, signature, role: role === "sponsor" || role === "agent" ? role : "reviewer", conflictStatement: "Synthetic integration-test participant; controlled together for validation, not independent human review." });
    assert.equal(saved.profile.walletAddress, participant.address.toLowerCase());
  }
  const chainAction = async (taskId, role, input) => {
    let plan;
    const cliSubmission = role === "agent" && input.action === "submit";
    if (cliSubmission) {
      const requestFile = join(output, `transaction-plan-${taskId}-${run}.json`);
      await writeFile(requestFile, JSON.stringify(input), { flag: "wx", mode: 0o600 });
      plan = await cli(["transaction", "plan", taskId, "--request", requestFile], true);
    } else plan = await api(role, `/tasks/${taskId}/plan`, "POST", input);
    assert.equal(plan.from.toLowerCase(), participants[role].address.toLowerCase());
    if (plan.typedData) {
      const signature = await wallet(plan.from).signTypedData(plan.typedData);
      plan = await api(role, `/tasks/${taskId}/plan`, "POST", { ...input, signature, nonce: plan.typedData.message.nonce, expiry: plan.typedData.message.expiry });
    }
    const hash = await wallet(plan.from).sendTransaction({ to: plan.to, data: plan.data, value: BigInt(plan.value) });
    const receipt = await chain.waitForTransactionReceipt({ hash }); assert.equal(receipt.status, "success");
    if (cliSubmission) {
      const requestFile = join(output, `transaction-record-${taskId}-${run}.json`);
      await writeFile(requestFile, JSON.stringify({ ...input, txHash: hash }), { flag: "wx", mode: 0o600 });
      const recorded = await cli(["transaction", "record", taskId, "--request", requestFile], true);
      assert.equal(recorded.recorded, true);
    } else await api(role, `/tasks/${taskId}/transactions`, "POST", { ...input, txHash: hash });
    const detail = await api(role, `/tasks/${taskId}`);
    assert.equal(detail.task.syncError, undefined, detail.task.syncError);
    assert.equal(detail.task.transactions.find(transaction => transaction.hash === hash)?.status, "confirmed");
    return detail.task;
  };
  const processBoundedJob = async (taskId, kind) => {
    let task = (await api("sponsor", `/tasks/${taskId}`)).task;
    for (let execution = 0; execution < 2; execution++) {
      const job = kind === "preflight" ? task.preflight : task.submission.job;
      if (kind === "preflight" ? ["passed", "inconclusive"].includes(job.status) : job.status === "complete") break;
      assert.equal(job.status, "queued", "Only a persisted queued job may be retried");
      assert.ok(job.attempts < 2, "The funded maximum of two attempts must not be exceeded");
      if (job.attempts > 0) {
        const records = kind === "preflight" ? task.preflight.runs : task.submission.runs;
        assert.equal(records.at(-1).outcome, "inconclusive", "A completed failed check must not be retried");
        log(`processing persisted infrastructure retry for ${kind}; previous record retained`);
      }
      const availableAt = job.availableAt ? Date.parse(job.availableAt) : Date.now();
      const delay = Math.max(0, availableAt - Date.now());
      assert.ok(delay <= 1000, "Unexpected retry scheduling delay");
      if (delay) await new Promise(resolveReady => setTimeout(resolveReady, delay));
      const beforeAttempts = job.attempts;
      assert.equal(await processVectorJob(`workflow-${kind}-${run}-${execution}`), true);
      task = (await api("sponsor", `/tasks/${taskId}`)).task;
      const updated = kind === "preflight" ? task.preflight : task.submission.job;
      const records = kind === "preflight" ? task.preflight.runs : task.submission.runs;
      assert.equal(updated.attempts, beforeAttempts + 1);
      assert.equal(records.length, updated.attempts, "Every execution attempt must remain visible");
    }
    return task;
  };
  const tasks = [];
  const latest = await chain.getBlock();
  const deadline = new Date(Math.max(Date.now(), Number(latest.timestamp) * 1000) + 20 * 60000).toISOString();
  for (const scenario of ["release", "rejection_refund", "reviewed_release", "unresolved_timeout"]) {
    log(`preparing ${scenario}: committed task, consent and container baseline`);
    const created = await api("sponsor", "/tasks", "POST", { title: `Workflow ${scenario} ${run}`, description: "Synthetic Solidity optimization exercised through PostgreSQL, HTTP, CLI, isolated worker and actual local escrow transactions.", deadline, minImprovementPct: 10, rewardAtomic: "100000000", primaryFeeAtomic: "7000000", backupFeeAtomic: "11000000", agentId: participants.agent.id, primaryReviewerId: participants.primary.id, backupReviewerId: participants.backup.id });
    const taskId = created.task.id;
    for (const reviewer of ["primary", "backup"]) await api(reviewer, `/tasks/${taskId}/consent`, "POST", { manifestHash: created.task.manifestHash });
    let task = await processBoundedJob(taskId, "preflight");
    assert.equal(task.preflight.status, "passed", task.preflight.reason); assert.equal(task.preflight.runs.at(-1).runner.mode, "container");
    await chainAction(taskId, "sponsor", { action: "approve" }); await chainAction(taskId, "sponsor", { action: "fund" });
    const reservePlan = await cli(["task", "reserve", taskId, "--manifest-hash", task.manifestHash, "--payout-address", participants.agent.address]);
    assert.equal(reservePlan.action, "reserve");
    await chainAction(taskId, "agent", { action: "reserve" });
    if (scenario === "release") {
      const listed = await cli(["task", "list"]); assert.ok(listed.tasks.some(item => item.id === taskId));
      const inspected = await cli(["task", "inspect", taskId]); assert.equal(inspected.task.id, taskId);
      await cli(["task", "download", taskId, "--output", join(output, `download-${run}`)]);
    }
    log(`executing ${scenario} final artifact in the pinned container`);
    const artifact = scenario === "rejection_refund" ? "fixtures/reference/wrong-output.patch" : "fixtures/reference/optimized.patch";
    const upload = await cli(["submission", "create", taskId, "--artifact", artifact, "--idempotency-key", `workflow-${scenario}-${run}`]);
    const repeated = await cli(["submission", "create", taskId, "--artifact", artifact, "--idempotency-key", `workflow-${scenario}-${run}`]);
    assert.equal(repeated.submission.id, upload.submission.id, "Upload retry must be idempotent");
    task = await processBoundedJob(taskId, "submission");
    assert.equal(task.submission.job.status, "complete", task.submission.runs.at(-1)?.reason);
    assert.equal(task.submission.runs.at(-1).outcome, scenario === "rejection_refund" ? "failed" : "passed", task.submission.runs.at(-1).reason);
    assert.equal(task.submission.runs.at(-1).runner.mode, "container");
    await cli(["submission", "status", task.submission.id]);
    await cli(["evidence", "export", task.submission.id, "--output", join(output, `evidence-${scenario}-${run}.json`)]);
    task = await chainAction(taskId, "agent", { action: "submit" });
    if (scenario !== "unresolved_timeout") {
      await chainAction(taskId, "primary", { action: "attest" });
      task = await chainAction(taskId, "sponsor", { action: "propose", release: scenario !== "rejection_refund", criterionId: "checks", reason: `Committed check evidence supports ${scenario === "rejection_refund" ? "rejection of incorrect output" : "acceptance of the measured optimization"}.` });
      assert.ok(task.proposal, "Confirmed proposal event must rebuild readable history");
    }
    if (scenario === "reviewed_release") {
      const challengePlan = await cli(["challenge", "open", task.submission.id, "--reason", "Synthetic evidence objection to exercise independent review."], true);
      assert.equal(challengePlan.action, "challenge");
      task = await chainAction(taskId, "agent", { action: "challenge", criterionId: "checks", reason: "Synthetic evidence objection to exercise independent review." });
      assert.equal(task.challenges.length, 1);
    }
    tasks.push({ scenario, taskId, deadlines: task.manifest.deadlines, evidenceRoot: task.submission.evidenceRoot, outcome: task.submission.runs.at(-1).outcome, preflightAttempts: task.preflight.attempts, verificationAttempts: task.submission.job.attempts });
  }
  const tooEarly = await fetch(`${origin}/api/vector/tasks/${tasks[0].taskId}/plan`, { method: "POST", headers: { cookie: `vector_pilot_session=${participants.backup.session}`, origin, "content-type": "application/json" }, body: JSON.stringify({ action: "finalize" }) });
  assert.equal(tooEarly.status, 409); report.earlyFinalizationRejected = true;
  const balance = address => chain.readContract({ address: deployment.tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [address] });
  const balancesBefore = Object.fromEntries(await Promise.all(Object.entries(participants).map(async ([role, participant]) => [role, await balance(participant.address)])));
  assert.equal(await balance(deployment.escrowAddress), BigInt(472000000));
  const warp = async iso => { await chain.request({ method: "evm_setNextBlockTimestamp", params: [Math.floor(Date.parse(iso) / 1000)] }); await chain.request({ method: "evm_mine", params: [] }); };
  log("finalizing release, failed-check refund and signed challenged review on chain");
  await warp(tasks[0].deadlines.challenge);
  for (const item of tasks.filter(task => task.scenario !== "unresolved_timeout")) {
    const task = item.scenario === "reviewed_release"
      ? await chainAction(item.taskId, "primary", { action: "adjudicate", outcome: "release", reason: "Reviewed the exact committed checks and evidence; the optimization passes with improved measured gas." })
      : await chainAction(item.taskId, "backup", { action: "finalize" });
    assert.equal(task.status, item.scenario === "rejection_refund" ? "refunded" : "released");
    if (item.scenario === "reviewed_release") assert.equal(task.reviews.length, 1);
    report.scenarios.push({ ...item, status: task.status, transactions: task.transactions.map(({ action, hash, status }) => ({ action, hash, status })), checks: task.submission.runs.at(-1).checks.length, metrics: task.submission.runs.at(-1).metrics.length });
  }
  log("executing total-reviewer-outage timeout and checking conservation");
  const timeout = tasks.find(task => task.scenario === "unresolved_timeout"); await warp(timeout.deadlines.backup);
  const timedOut = await chainAction(timeout.taskId, "agent", { action: "timeout" }); assert.equal(timedOut.status, "unresolved_timeout");
  report.scenarios.push({ ...timeout, status: timedOut.status, transactions: timedOut.transactions.map(({ action, hash, status }) => ({ action, hash, status })) });
  assert.equal(await balance(deployment.escrowAddress), BigInt(0));
  const balancesAfter = Object.fromEntries(await Promise.all(Object.entries(participants).map(async ([role, participant]) => [role, await balance(participant.address)])));
  assert.equal(balancesAfter.agent - balancesBefore.agent, BigInt(200000000));
  assert.equal(balancesAfter.primary - balancesBefore.primary, BigInt(7000000));
  assert.equal(balancesAfter.backup - balancesBefore.backup, BigInt(0));
  assert.equal(balancesAfter.sponsor - balancesBefore.sponsor, BigInt(265000000));
  report.balanceDeltas = Object.fromEntries(Object.keys(participants).map(role => [role, String(balancesAfter[role] - balancesBefore[role])]));
  report.escrowBalanceAtomic = "0";
  const persisted = await store.read(); assert.equal(persisted.vector.tasks.length, 4); assert.equal(persisted.vector.tasks.every(task => ["released", "refunded", "unresolved_timeout"].includes(task.status)), true);
  assert.equal(persisted.marketplaceCredentials.find(item => item.id === credential.id)?.userId, participants.agent.id);
  report.containerExecutions = tasks.reduce((total, task) => total + task.preflightAttempts + task.verificationAttempts, 0);
  report.infrastructureRetries = report.containerExecutions - 2 * tasks.length;
  report.uploadRetryIdempotency = true;
  report.passed = true; report.completedAt = new Date().toISOString();
  log("all four PostgreSQL/HTTP/CLI/container/Anvil scenarios passed");
} catch (error) {
  report.error = { stage, message: error.message, ...(error.stderr ? { stderr: String(error.stderr).slice(0, 3000) } : {}) };
  process.exitCode = 1; console.error(`[workflow] Failed at ${stage}: ${error.message}`);
} finally {
  if (server) { server.closeAllConnections(); await new Promise(resolveClosed => server.close(resolveClosed)); }
  if (store?.close) await store.close();
  await unlink(sessionConfig).catch(error => { if (error.code !== "ENOENT") throw error; });
  await writeFile(join(output, "results.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
}
