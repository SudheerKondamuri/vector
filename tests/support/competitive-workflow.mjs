import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import pg from "pg";

const run = promisify(execFile);

export async function verifyMarketplace({ origin, secondary, accounts, chain, scratch, database }) {
  const [sponsor, primary, backup, a, b, c] = accounts;
  const prefix = "/api/marketplace/v2";
  const options = (account, body, method = "POST") => ({ method: body === undefined ? "GET" : method, headers: {
    origin, ...(account?.session ? { cookie: `vector_pilot_session=${account.session}` } : {}),
    ...(account?.token ? { authorization: `Bearer ${account.token}` } : {}), "content-type": "application/json",
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  async function request(path, account, body, status = 200, extras = {}, server = origin) {
    const init = options(account, body, extras.method);
    const response = await fetch(`${server}${path.startsWith("/api/") ? path : prefix + path}`, {
      ...init, ...extras, headers: { ...init.headers, ...extras.headers }, signal: AbortSignal.timeout(10_000),
    });
    if (status === null) return response;
    const result = await response.json();
    assert.equal(response.status, status, `${path}: ${result.error ?? response.statusText}`);
    return result;
  }

  async function send(wallet, plan) {
    const hash = await wallet.client.sendTransaction(plan);
    const receipt = await chain.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");
    return receipt;
  }

  const cli = async (account, args) => {
    const { stdout } = await run(process.execPath, ["cli/vector.ts", ...args], {
      env: { ...process.env, VECTOR_API_URL: origin + prefix, VECTOR_CREDENTIALS: join(scratch, "absent-auth.json"), VECTOR_TOKEN: account.token },
    });
    return JSON.parse(stdout);
  };

  for (const account of [sponsor, primary, backup, a, b, c]) {
    const { message } = await request("/wallet/challenge", account, { address: account.key.address });
    const signature = await account.key.signMessage({ message });
    await request("/wallet/link", account, { signature });
    await request("/wallet/link", account, { signature }, 409);
  }
  for (const account of [a, b, c]) {
    const scopes = ["tasks:read", "reservations:write", "submissions:read", "submissions:write"];
    account.external = await request("/api/pilot/auth/api-tokens", account, { name: "External demo client", scopes }, 201);
    if (account === a) account.secondKey = await request("/api/pilot/auth/api-tokens", account, { name: "Rotated client", scopes }, 201);
  }

  const deadline = new Date(Date.now() + 3600_000).toISOString();
  const terms = { title: "Normalize an observation dataset", objective: "Return the agreed JSON observation format", scope: "Sample observations",
    capacity: 2, submissionDeadline: deadline, reviewHours: 1, challengeHours: 1, rewardAtomic: "1000000",
    primaryReviewerId: primary.id, backupReviewerId: backup.id, selection: { method: "best-measured", metric: "length", direction: "max" },
    deliverables: [{ name: "observations.json", format: "json" }],
    criteria: [{ id: "length", method: "json-array-length@1", deliverable: "observations.json", description: "Measure the observation array length." },
      { id: "domain", method: "sponsor-review@1", deliverable: "observations.json", description: "Include convincing observations." }],
  };
  const { task: draft } = await request("/tasks", sponsor, terms, 201);
  const input = Buffer.from('{"source":[1,2]}\n');
  const { task: withInput } = await request(`/tasks/${draft.id}/inputs`, sponsor, undefined, 201, { method: "POST", body: input,
    headers: { "content-type": "application/octet-stream", "if-match": `"${draft.revision}"`, "x-vector-input-name": "input.json", "x-vector-input-format": "json" } });
  const { task } = await request(`/tasks/${draft.id}/commit`, sponsor, {}, 200, { headers: { "if-match": `"${withInput.revision}"` } });
  const path = `/discovery/${task.id}`;
  const funding = `/tasks/${task.id}/funding`;
  const accept = { manifestHash: task.manifestHash };
  assert.deepEqual((await cli(a.external, ["task", "list"])).tasks, []);
  await request(`${path}/reserve`, a.external, accept, 409);
  await request(funding, sponsor, {}, 409);
  for (const reviewer of [primary, backup]) await request(`/appointments/${task.id}`, reviewer, accept);
  const plan = await request(funding, sponsor, {});
  await request(`/tasks/${task.id}/abandon`, sponsor, {}, 409);
  if (plan.approval) await send(sponsor, plan.approval);
  const snapshot = await chain.request({ method: "evm_snapshot" });
  await send(sponsor, plan.funding);
  assert.equal((await request(funding, sponsor)).status, "awaiting-confirmation");
  assert.deepEqual((await request("/discovery", a.external)).tasks, []);
  await chain.request({ method: "evm_mine" });
  assert.equal((await request(funding, sponsor)).status, "confirmed");
  assert.equal(await chain.request({ method: "evm_revert", params: [snapshot] }), true);
  assert.deepEqual((await request("/discovery", a.external)).tasks, []);
  await request(`${path}/reserve`, a.external, accept, 409);
  await send(sponsor, plan.funding);
  await chain.request({ method: "evm_mine" });
  assert.equal((await cli(b.external, ["task", "list"])).tasks[0].id, task.id);
  await request(`${path}/inputs/${withInput.inputs[0].id}`, a.external, undefined, 404);
  await request(`${path}/reserve`, primary, accept, 403);
  const reserveArgs = ["task", "reserve", task.id, "--manifest-hash", task.manifestHash];
  const entry = await cli(a.external, reserveArgs);
  assert.equal((await cli(a.secondKey, reserveArgs)).reservation.id, entry.reservation.id);
  // The disposable fixture represents a slot approaching its normal 30-minute expiry.
  const db = new pg.Client({ connectionString: database });
  const historicalSlot = randomUUID();
  await db.connect();
  try {
    await db.query(`INSERT INTO vector_competitive_reservations (id,task_id,operator_id,payout_address,created_at,expires_at)
      VALUES ($1,$2,$3,$4,clock_timestamp() - interval '29 minutes 59 seconds',clock_timestamp() + interval '700 milliseconds')`,
      [historicalSlot, task.id, c.id, c.key.address.toLowerCase()]);
  } finally { await db.end(); }
  await delay(900);
  assert.equal((await request("/participation", c.external)).reservations.find(item => item.id === historicalSlot).state, "expired");
  const race = await Promise.all([b, c].map((account, index) => request(`${path}/reserve`, account.external, accept, null, {}, index ? secondary : origin)));
  assert.deepEqual(race.map(result => result.status).sort(), [200, 409]);
  const entrant = race[0].ok ? b : c;
  const waiting = entrant === b ? c : b;
  const download = join(scratch, "materials");
  assert.equal((await cli(entrant.external, ["task", "download", task.id, "--output", download])).manifestHash, task.manifestHash);
  assert.deepEqual(await readFile(join(download, "inputs/input.json")), input);
  await request(`${path}/inputs/${withInput.inputs[0].id}`, waiting.external, undefined, 404);
  await request(`${path}/release`, entrant.external, {});
  await request(`${path}/reserve`, waiting.external, accept);
  await request(`${path}/release`, waiting.external, {});
  await request(`${path}/reserve`, entrant.external, accept);
  await request("/api/pilot/marketplace/tasks", a.external).then(result => assert.deepEqual(result.tasks, []));
  process.stdout.write("M3 verified: canonical funding, reorg closure, distinct accounts, final-slot race and authorized CLI downloads.\n");
  const artifact = values => ({ ...accept, artifacts: [{ name: "observations.json", base64: Buffer.from(JSON.stringify(values)).toString("base64") }] });
  await request(`${path}/submissions`, waiting.external, artifact([99]), 409);
  const uploadPath = join(scratch, "upload.json");
  await writeFile(uploadPath, JSON.stringify(artifact([1, 2, 3])), { mode: 0o600 });
  const { submission: first } = await cli(a.external, ["submission", "upload", task.id, "--request", uploadPath]);
  assert.equal((await request(`${path}/submissions`, a.secondKey, artifact([1, 2, 3]))).submission.id, first.id);
  await request(`${path}/submissions`, a.secondKey, artifact([26]), 409);
  const { submission: second } = await request(`${path}/submissions`, entrant.external, artifact([8, 9]), 201);
  await request(`/submissions/${first.id}/artifacts/observations.json`, entrant.external, undefined, 404);
  await request(`/submissions/${first.id}/evidence`, accounts[6], undefined, 404);
  for (const [submission, account] of [[first, a], [second, entrant]]) {
    let result;
    for (let i = 0; i < 30; i++) {
      result = await cli(account.external, ["submission", "status", submission.id]);
      if (result.job.status === "complete") break;
      await delay(500);
    }
    assert.equal(result.job.status, "complete");
    assert.deepEqual(result.receipts[0].results.map(item => item.status), ["passed", "pending-human-review"]);
  }
  await request(`/tasks/${task.id}/assessments`, sponsor, { submissionId: first.id, criterion: "domain", outcome: "failed", reason: "Sponsor assessed the observations as insufficient." });
  await request(`/tasks/${task.id}/assessments`, sponsor, { submissionId: second.id, criterion: "domain", outcome: "passed", reason: "The observations meet the agreed brief." });
  const bundlePath = join(scratch, "evidence.json");
  const receipt = await cli(a.external, ["evidence", "export", first.id, "--output", bundlePath]);
  assert.equal((await cli(a.external, ["evidence", "replay-competitive", bundlePath, "--expected-root", receipt.expectedRoot])).results[0].status, "passed");
  process.stdout.write("M4 verified: distinct immutable uploads, a separate verifier process, authorization, hybrid assessment and independent CLI replay.\n");
  const advance = async timestamp => {
    await chain.request({ method: "evm_setNextBlockTimestamp", params: [`0x${BigInt(timestamp).toString(16)}`] });
    await chain.request({ method: "evm_mine" });
    await chain.request({ method: "evm_mine" });
  };
  const end = Math.ceil(Date.parse(deadline) / 1000);
  const review = `/reviews/${task.id}`;
  await advance(end + 3601);
  const before = await request(review, a.external);
  assert.equal(before.stage, "challenge");
  assert.equal(before.provisional.winner, second.id);
  assert.deepEqual(before.provisional.candidates.map(item => item.id), [first.id]);
  const { id: disputeId } = await request(`${review}/challenge`, a.external, { submissionId: first.id, criterion: "domain",
    reason: "The fixture shows three valid observations, satisfying the published domain requirement." }, 201);
  await request(`${review}/counter`, sponsor, { disputeId, reason: "The original review treated one observation as incomplete." });
  await request(`${review}/rule`, primary, { disputeId, outcome: "upheld", reason: "Review confirms all three observations meet the criteria." }, 403);
  await advance(end + 7201);
  await request(`${review}/finalize`, primary, { reason: "All disputes were handled and eligibility recalculated." }, 409);
  await request(`${review}/rule`, backup, { disputeId, outcome: "upheld", reason: "Review confirms all three observations meet the criteria." }, 403);
  await request(`${review}/rule`, primary, { disputeId, outcome: "upheld", reason: "Review confirms all three observations meet the criteria." });
  const { resolution, resolutionHash } = await request(`${review}/finalize`, primary, { reason: "The first entry now satisfies every criterion and has the highest measured count." });
  assert.equal(resolution.winner, first.id);
  assert.equal(resolution.artifactHash, first.bundleHash);
  assert.equal((await request(review, a.external)).disputes[0].outcome, "upheld");
  await request(`${review}/finalize`, primary, { reason: "This second finalization must be rejected by the server." }, 409);
  process.stdout.write("M5 verified: challenge deadline, private evidence, independent adjudication, restored eligibility and recomputed measured winner.\n");

  const { erc20Abi } = await import("viem");
  const balance = address => chain.readContract({ address: plan.approval.to, abi: erc20Abi, functionName: "balanceOf", args: [address] });
  async function settle(taskId, reviewer, expectedOutcome) {
    const endpoint = `/settlements/${taskId}`;
    const { typedData } = await request(`${endpoint}/plan`, reviewer, {});
    assert.equal(typedData.message.outcome, expectedOutcome);
    const bad = await sponsor.key.signTypedData(typedData);
    await request(`${endpoint}/plan`, reviewer, { signature: bad }, 403);
    const signature = await reviewer.key.signTypedData(typedData);
    const { transaction } = await request(`${endpoint}/plan`, reviewer, { signature });
    const receipt = await send(reviewer, transaction);
    await chain.request({ method: "evm_mine" });
    // Reads never record chain state; the settled receipt is recorded by an explicit, bounded reconciliation.
    assert.equal((await request(endpoint, sponsor)).status, "awaiting-reconciliation");
    await request(`${endpoint}/reconcile`, sponsor, {});
    const result = await request(endpoint, sponsor);
    assert.equal(result.status, expectedOutcome === 1 ? "paid" : "refunded");
    assert.equal(result.events[1].txHash, receipt.transactionHash);
    assert.equal(result.history.length, 2);
    await assert.rejects(() => reviewer.client.sendTransaction(transaction));
    return result;
  }
  const startBalance = await balance(a.key.address);
  assert.equal((await settle(task.id, primary, 1)).resolutionHash, resolutionHash);
  assert.equal((await balance(a.key.address)) - startBalance, 1_000_000n);
  const historyPath = join(scratch, "audit.json");
  assert.equal((await cli(a.external, ["task", "history", task.id, "--output", historyPath])).complete, true);
  const history = JSON.parse(await readFile(historyPath, "utf8"));
  assert.equal(history.review.audit.evidence.length, 1);
  assert.equal(history.review.audit.evidence[0].submission.id, first.id);
  assert.equal(history.settlement.status, "paid");
  await request(`/settlements/${task.id}`, waiting.external, undefined, 404);
  const clock = (await chain.getBlock()).timestamp;
  const secondEnd = Number(clock) + 120;
  const refundTerms = { ...terms, title: "Proofread a Markdown report", objective: "Produce a concise Markdown report", capacity: 1,
    submissionDeadline: new Date(secondEnd * 1000).toISOString(), selection: { method: "sponsor-choice", rules: "Choose the clearest eligible summary." },
    deliverables: [{ name: "report.md", format: "markdown" }],
    criteria: [{ id: "clarity", deliverable: "report.md", method: "sponsor-review@1", description: "The summary must address the declared topic." }] };
  const { task: refundDraft } = await request("/tasks", sponsor, refundTerms, 201);
  const { task: refundTask } = await request(`/tasks/${refundDraft.id}/commit`, sponsor, {}, 200, { headers: { "if-match": `"${refundDraft.revision}"` } });
  const refundAccept = { manifestHash: refundTask.manifestHash };
  for (const reviewer of [primary, backup]) await request(`/appointments/${refundTask.id}`, reviewer, refundAccept);
  const refundPlan = await request(`/tasks/${refundTask.id}/funding`, sponsor, {});
  if (refundPlan.approval) await send(sponsor, refundPlan.approval);
  await send(sponsor, refundPlan.funding);
  await chain.request({ method: "evm_mine" });
  const refundPath = `/discovery/${refundTask.id}`;
  await request(`${refundPath}/reserve`, a.external, refundAccept);
  const { submission: report } = await request(`${refundPath}/submissions`, a.external, { ...refundAccept,
    artifacts: [{ name: "report.md", base64: Buffer.from("# An unrelated report\nWeather was sunny.\n").toString("base64") }] }, 201);
  await request(`/tasks/${refundTask.id}/assessments`, sponsor, { submissionId: report.id, criterion: "clarity", outcome: "failed",
    reason: "This unrelated Markdown report does not address the agreed topic." });
  await advance(secondEnd + 7201 + 86400);
  const refunded = await request(`/reviews/${refundTask.id}/finalize`, backup, { reason: "The only report failed the frozen clarity criterion and its challenge window expired." });
  assert.equal(refunded.resolution.decision, "refund");
  const sponsorBalance = await balance(sponsor.key.address);
  await settle(refundTask.id, backup, 2);
  assert.equal((await balance(sponsor.key.address)) - sponsorBalance, 1_000_000n);
  process.stdout.write("M6 verified: reviewer-signed payment, backed-up justified refund, exact test-token deltas, duplicate rejection and canonical settlement history.\n");
  return { task, refundTask, first, second, report };
}
