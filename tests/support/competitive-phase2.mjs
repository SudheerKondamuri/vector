/**
 * Phase 2 end-to-end demonstrations against the real web process, verifier worker, PostgreSQL and the local Anvil chain.
 * Together with competitive-workflow.mjs (JSON best-measured with an upheld dispute and payment; Markdown sponsor-choice
 * with a justified refund) these cover every selection method and three artifact categories:
 *
 *  A. CSV dataset, csv-schema@1, first-valid. An automated rejection is challenged; the reviewer could uphold it only by
 *     invalidating the evidence (P2-7 policy) and, since the evidence is correct, dismisses it. A challenge to the computed
 *     selection cannot be upheld. The earliest valid entry is paid; its evidence replays via the CLI.
 *  B. Markdown report, document-structure@1 + sponsor review, sponsor-choice. A selection challenge is dismissed by the
 *     independent reviewer, and the sponsor's nominee is paid.
 *  C. Software patch, node-test@1 in the isolated Docker sandbox (only when VECTOR_SANDBOX_IMAGE is configured): a
 *     failing and a passing patch; the passing one is paid and its evidence replays with `--sandbox`.
 *
 * Accounts are disposable fixtures. No AI agent takes part: submissions are fixed fixture files sent through the same
 * external-credential API and CLI an agent would use.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { erc20Abi } from "viem";

const run = promisify(execFile);
const prefix = "/api/marketplace/v2";
const HOUR = 3600;

/** Shared helpers for the end-to-end scenarios (also used by competitive-policies.mjs). */
export function harness({ origin, accounts, chain, scratch, tokenAddress, pass }) {
  const [sponsor, primary, backup, a] = accounts;

  async function request(path, account, body, status = 200, extras = {}) {
    const external = account?.external?.token && /^\/(discovery|submissions)/.test(path) && !extras.human;
    const response = await fetch(`${origin}${path.startsWith("/api/") ? "" : prefix}${path}`, {
      method: extras.method ?? (body === undefined ? "GET" : "POST"),
      headers: { origin, "content-type": "application/json", ...(external ? { authorization: `Bearer ${account.external.token}` } : { cookie: `vector_pilot_session=${account.session}` }), ...extras.headers },
      ...(extras.raw ? { body: extras.raw } : body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20_000),
    });
    const result = await response.json();
    assert.equal(response.status, status, `${path}: ${result.error ?? response.statusText} (${result.code ?? "no code"})`);
    return result;
  }
  /** Links the wallets and issues the agents' credentials, unless an earlier scenario did. */
  async function connect() {
    for (const account of accounts) {
      if (!(await request("/wallet", account)).address) {
        const { message } = await request("/wallet/challenge", account, { address: account.key.address });
        await request("/wallet/link", account, { signature: await account.key.signMessage({ message }) });
      }
      if (![sponsor, primary, backup].includes(account)) account.external ??= await request("/api/pilot/auth/api-tokens", account,
        { name: "External demo client", scopes: ["tasks:read", "reservations:write", "submissions:read", "submissions:write"] }, 201);
    }
  }
  const cli = async (account, args) => {
    const { stdout } = await run(process.execPath, ["cli/vector.ts", ...args], {
      env: { ...process.env, VECTOR_API_URL: origin + prefix, VECTOR_CREDENTIALS: join(scratch, "absent-auth.json"), VECTOR_TOKEN: account.external.token },
    });
    return JSON.parse(stdout);
  };
  async function send(wallet, plan) {
    const receipt = await chain.waitForTransactionReceipt({ hash: await wallet.client.sendTransaction(plan) });
    assert.equal(receipt.status, "success");
  }
  const advance = async timestamp => {
    await chain.request({ method: "evm_setNextBlockTimestamp", params: [`0x${BigInt(timestamp).toString(16)}`] });
    await chain.request({ method: "evm_mine" });
    await chain.request({ method: "evm_mine" });
  };
  const balance = address => chain.readContract({ address: tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [address] });
  const encode = text => Buffer.from(text).toString("base64");

  /** Drafts, commits, appoints both reviewers (or none) and funds a task; returns it with its chain deadline. */
  async function fundedTask(terms, inputs = [], { reviewed = true } = {}) {
    const end = Number((await chain.getBlock()).timestamp) + 900;
    let { task } = await request("/tasks", sponsor, { ...terms, submissionDeadline: new Date(end * 1000).toISOString(), reviewHours: 1, challengeHours: 1,
      rewardAtomic: "1000000", ...(reviewed ? { primaryReviewerId: primary.id, backupReviewerId: backup.id } : {}) }, 201);
    for (const input of inputs) {
      ({ task } = await request(`/tasks/${task.id}/inputs`, sponsor, undefined, 201, { method: "POST", raw: Buffer.from(input.content),
        headers: { "content-type": "application/octet-stream", "if-match": `"${task.revision}"`, "x-vector-input-name": input.name, "x-vector-input-format": input.format } }));
    }
    ({ task } = await request(`/tasks/${task.id}/commit`, sponsor, {}, 200, { headers: { "if-match": `"${task.revision}"` } }));
    const accept = { manifestHash: task.manifestHash };
    if (reviewed) for (const reviewer of [primary, backup]) await request(`/appointments/${task.id}`, reviewer, accept);
    const plan = await request(`/tasks/${task.id}/funding`, sponsor, {});
    if (plan.approval) await send(sponsor, plan.approval);
    await send(sponsor, plan.funding);
    await chain.request({ method: "evm_mine" });
    const offer = await request(`/discovery/${task.id}`, a);
    assert.equal(offer.task.lifecycle?.phase ?? "open", "open");
    return { task, accept, end };
  }
  async function enter(task, accept, account, files) {
    await request(`/discovery/${task.id}/reserve`, account, accept);
    return (await request(`/discovery/${task.id}/submissions`, account, { ...accept, artifacts: files.map(([name, text]) => ({ name, base64: encode(text) })) }, 201)).submission;
  }
  async function verified(submission, account) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const view = await request(`/submissions/${submission.id}`, account);
      if (view.job?.status === "complete") return view;
      assert.notEqual(view.job?.status, "unresolved", `verification of ${submission.id} is unresolved`);
      await delay(500);
    }
    throw new Error(`verification of ${submission.id} did not finish`);
  }
  /** The outcome that the worker recorded by the rules, without a reviewer making it final. `pass` saves waiting for its next round. */
  async function outcome(task, account = primary) {
    await pass();
    const review = await request(`/reviews/${task.id}`, account);
    assert.ok(review.resolution, `the outcome of ${task.id} is not recorded (stage ${review.stage})`);
    return review;
  }
  /** U-2: the reviewer authorizes by signing; a separate party (default: the sponsor) executes the recorded authorization. */
  async function settle(taskId, reviewer, outcome, executor = sponsor) {
    const endpoint = `/settlements/${taskId}`;
    const { typedData } = await request(`${endpoint}/plan`, reviewer, {});
    assert.equal(typedData.message.outcome, outcome);
    const signed = await request(`${endpoint}/plan`, reviewer, { signature: await reviewer.key.signTypedData(typedData) });
    assert.equal(signed.authorized, true);
    const { authorization } = await request(endpoint, executor);
    assert.deepEqual(authorization.transaction, signed.transaction);
    await send(executor, authorization.transaction);
    await chain.request({ method: "evm_mine" });
    assert.equal((await request(endpoint, sponsor)).status, "awaiting-reconciliation");
    const reconciled = await cli(a, ["settlement", "reconcile", taskId]).catch(() => null);
    const status = reconciled?.status ?? (await request(`${endpoint}/reconcile`, sponsor, {})).status;
    assert.equal(status, outcome === 1 ? "paid" : "refunded");
  }
  async function replay(submission, account, extra = []) {
    const path = join(scratch, `evidence-${submission.id}.json`);
    const exported = await cli(account, ["evidence", "export", submission.id, "--output", path]);
    const result = await cli(account, ["evidence", "replay-competitive", path, "--expected-root", exported.expectedRoot, ...extra]);
    assert.ok(result.reproduced.length > 0, "the replay reproduced at least one criterion");
    return result;
  }
  return { request, connect, cli, send, advance, balance, encode, fundedTask, enter, verified, outcome, settle, replay };
}

export async function verifyPhase2(context) {
  const [sponsor, primary, , a, b, c] = context.accounts;
  const { request, advance, balance, fundedTask, enter, verified, outcome, settle, replay } = harness(context);

  // A. CSV dataset, first valid entry, dismissed challenge to an automated result.
  {
    const csv = { columns: [{ name: "id", type: "integer", unique: true }, { name: "score", type: "number", minimum: 0 }], minRows: 2 };
    const { task, accept, end } = await fundedTask({ title: "Clean a scored dataset", objective: "Return a CSV with unique ids and non-negative scores.",
      scope: "Two or more rows.", capacity: 3, selection: { method: "first-valid" }, deliverables: [{ name: "scores.csv", format: "csv" }],
      criteria: [{ id: "schema", method: "csv-schema@1", deliverable: "scores.csv", description: "Columns, types and ranges as committed.", config: csv }] });
    assert.equal(task.lifecycle?.phase ?? "awaiting-funding", task.lifecycle?.phase ?? "awaiting-funding");
    const invalid = await enter(task, accept, a, [["scores.csv", "id,score\n1,4\n2,-3\n"]]);
    const valid = await enter(task, accept, b, [["scores.csv", "id,score\n1,4\n2,7\n"]]);
    const later = await enter(task, accept, c, [["scores.csv", "id,score\n1,9\n2,8\n3,1\n"]]);
    assert.equal((await verified(invalid, a)).receipts[0].results[0].status, "failed");
    for (const [entry, account] of [[valid, b], [later, c]]) assert.equal((await verified(entry, account)).receipts[0].results[0].status, "passed");
    await advance(end + HOUR + 1);
    const review = `/reviews/${task.id}`;
    const opening = await request(review, a);
    assert.equal(opening.stage, "challenge");
    const challenge = await request(`${review}/challenge`, a, { submissionId: invalid.id, criterion: "schema",
      reason: "The negative score reflects a documented refund and should be accepted." }, 201);
    assert.equal(challenge.kind, "rejection");
    // Under reviewer-evidence-correction@1 an automated result is upholdable only as invalidation and re-execution.
    assert.equal((await request(review, sponsor)).disputes.find(item => item.id === challenge.id).upholdable, true);
    const selection = await request(`${review}/challenge`, c, { submissionId: later.id, reason: "My dataset has more rows and should win over a two-row entry." }, 201);
    assert.equal(selection.kind, "selection");
    await advance(end + 2 * HOUR + 1);
    const refused = await request(`${review}/rule`, primary, { disputeId: selection.id, outcome: "upheld", reason: "Attempting to override the computed selection." }, 409);
    assert.equal(refused.code, "override-not-authorized");
    await request(`${review}/rule`, primary, { disputeId: selection.id, outcome: "dismissed", reason: "First valid entry is the committed rule; size is not a criterion." });
    await request(`${review}/rule`, primary, { disputeId: challenge.id, outcome: "upheld", reason: "Upholding needs a stated basis for invalid evidence." }, 400);
    assert.equal((await request(`${review}/rule`, primary, { disputeId: challenge.id, outcome: "dismissed",
      reason: "The committed schema requires non-negative scores; the evidence shows a negative value." })).effect, "none");
    const { resolution } = await outcome(task);
    assert.equal(resolution.winner, valid.id);
    const before = await balance(b.key.address);
    await settle(task.id, primary, 1);
    assert.equal((await balance(b.key.address)) - before, 1_000_000n);
    assert.equal((await replay(valid, b)).notReplayed.length, 0);
    process.stdout.write("Phase 2 A verified: CSV schema adapter, first-valid selection, automated-result challenge dismissed (evidence correct), computed-selection override refused, reviewer authorization executed by the sponsor, payment, CLI replay.\n");
  }

  // B. Markdown report, sponsor choice with an independent ruling on a selection challenge.
  {
    const { task, accept, end } = await fundedTask({ title: "Summarize an incident", objective: "A short structured incident summary.",
      scope: "Markdown with Summary and Method sections.", capacity: 2, selection: { method: "sponsor-choice", rules: "Choose the clearest eligible summary." },
      deliverables: [{ name: "summary.md", format: "markdown" }],
      criteria: [{ id: "structure", method: "document-structure@1", deliverable: "summary.md", description: "Required sections.", config: { requiredHeadings: ["Summary", "Method"], minWords: 8 } },
        { id: "clarity", method: "sponsor-review@1", deliverable: "summary.md", description: "Clear and accurate for the declared topic." }] });
    const first = await enter(task, accept, a, [["summary.md", "# Summary\nThe service failed over cleanly.\n\n# Method\nWe read the logs and the timeline.\n"]]);
    const chosen = await enter(task, accept, c, [["summary.md", "# Summary\nA cache expiry caused a brief outage.\n\n# Method\nWe compared metrics, logs and deploy history.\n"]]);
    for (const [entry, account] of [[first, a], [chosen, c]]) {
      assert.deepEqual((await verified(entry, account)).receipts[0].results.map(item => item.status), ["passed", "pending-human-review"]);
      await request(`/tasks/${task.id}/assessments`, sponsor, { submissionId: entry.id, criterion: "clarity", outcome: "passed", reason: "Clear, accurate and on topic." });
    }
    await advance(end + 1);
    await request(`/reviews/${task.id}/nominate`, sponsor, { submissionId: chosen.id, reason: "It names the cause and the evidence used to find it." });
    await advance(end + HOUR + 1);
    const challenge = await request(`/reviews/${task.id}/challenge`, a, { submissionId: first.id,
      reason: "Both summaries are eligible and mine was submitted first, so the choice ignores timeliness." }, 201);
    assert.equal(challenge.kind, "selection");
    await request(`/reviews/${task.id}/counter`, sponsor, { disputeId: challenge.id, reason: "The published rule is clarity, not submission time." });
    await advance(end + 2 * HOUR + 1);
    await request(`/reviews/${task.id}/rule`, primary, { disputeId: challenge.id, outcome: "dismissed",
      reason: "The committed rule is clarity; the nomination gives a reason consistent with it." });
    const { resolution } = await outcome(task);
    assert.equal(resolution.winner, chosen.id);
    const before = await balance(c.key.address);
    await settle(task.id, primary, 1);
    assert.equal((await balance(c.key.address)) - before, 1_000_000n);
    process.stdout.write("Phase 2 B verified: document-structure adapter, sponsor-choice nomination, selection challenge with counterargument and independent dismissal, payment.\n");
  }

  // C. Software patch evaluated by node-test@1 in the network-isolated sandbox.
  if (process.env.VECTOR_SANDBOX_IMAGE) {
    const source = "export function slugify(text) {\n  return text.toLowerCase();\n}\n";
    const test = 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { slugify } from "./slugify.mjs";\n\ntest("joins words with hyphens", () => {\n  assert.equal(slugify("  Hello World "), "hello-world");\n});\n';
    const patch = body => `--- a/slugify.mjs\n+++ b/slugify.mjs\n@@ -1,3 +1,3 @@\n export function slugify(text) {\n-  return text.toLowerCase();\n+  return ${body};\n }\n`;
    const config = { files: ["slugify.mjs", "slugify.test.mjs"], tests: ["slugify.test.mjs"], timeoutSeconds: 30 };
    const { task, accept, end } = await fundedTask({ title: "Fix slugify", objective: "Make the committed test pass.", scope: "Edit slugify.mjs only.",
      capacity: 2, selection: { method: "first-valid" }, deliverables: [{ name: "fix.patch", format: "unified-diff" }],
      criteria: [{ id: "tests", method: "node-test@1", deliverable: "fix.patch", description: "The committed node:test file passes.", config }] },
    [{ name: "slugify.mjs", format: "text", content: source }, { name: "slugify.test.mjs", format: "text", content: test }]);
    const wrong = await enter(task, accept, a, [["fix.patch", patch('text.replaceAll(" ", "-")')]]);
    const right = await enter(task, accept, b, [["fix.patch", patch('text.trim().toLowerCase().split(/\\s+/).join("-")')]]);
    assert.equal((await verified(wrong, a)).receipts[0].results[0].status, "failed");
    assert.equal((await verified(right, b)).receipts[0].results[0].status, "passed");
    await advance(end + 2 * HOUR + 1);
    const { resolution } = await outcome(task);
    assert.equal(resolution.winner, right.id);
    await settle(task.id, primary, 1);
    const replayed = await replay(right, b, ["--sandbox"]);
    assert.deepEqual(replayed.notReplayed, []);
    process.stdout.write("Phase 2 C verified: patch submissions run by node-test@1 in the isolated sandbox, first-valid payment, sandboxed CLI replay.\n");
  } else {
    process.stdout.write("Phase 2 C skipped: set VECTOR_SANDBOX_IMAGE to a locally available image pinned by digest to run node-test@1.\n");
  }
}
