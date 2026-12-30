/**
 * An upgrade in the middle of people's work (scripts/competitive-local.mjs --upgrade-check).
 *
 * An earlier release runs first, with its own web process, worker, command line and escrow, and brings tasks to every stage. Then
 * this version takes over the same database and the same chain, as docs/DEPLOYMENT.md describes it, and the same people finish what
 * they started. What was agreed and recorded stays as it was, byte for byte. New agreements get the current rules beside the old ones.
 *
 * VECTOR_PREVIOUS_RELEASE names a directory with the earlier release (escrow generation 3), its packages and its build.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { linkIn } from "../../scripts/local-mailbox.mjs";
import { harness } from "./competitive-phase2.mjs";
import { stage } from "./competitive-work.mjs";

const run = promisify(execFile);
const HOUR = 3600;
const DAY = 24 * HOUR;
const base64 = text => Buffer.from(text).toString("base64");

const answer = (title, minItems = 1) => ({ title, objective: "Return the measured values as a JSON array.", scope: "One file.", capacity: 3, selection: { method: "first-valid" },
  deliverables: [{ name: "answer.json", format: "json" }],
  criteria: [{ id: "shape", method: "json-schema@1", deliverable: "answer.json", description: `At least ${minItems} values.`, config: { schema: { type: "array", minItems } } }] });
const SUMMARY = { title: "Summarize an incident", objective: "A short structured incident summary.", scope: "Markdown with Summary and Method sections.", capacity: 2,
  selection: { method: "sponsor-choice", rules: "The clearest summary." }, deliverables: [{ name: "summary.md", format: "markdown" }],
  criteria: [{ id: "structure", method: "document-structure@1", deliverable: "summary.md", description: "Required sections.", config: { requiredHeadings: ["Summary", "Method"], minWords: 8 } },
    { id: "clarity", method: "sponsor-review@1", deliverable: "summary.md", description: "Clear and accurate." }] };
const MATCH = { title: "Count the words", objective: "Count how often each word occurs.", scope: "One JSON object.", capacity: 3, selection: { method: "first-valid" },
  deliverables: [{ name: "counts.json", format: "json" }],
  criteria: [{ id: "match", method: "output-match@1", deliverable: "counts.json", description: "The counts are right.", config: { expected: "expected.json" } }] };
const SOURCE = "export function slugify(text) {\n  return text.toLowerCase();\n}\n";
const TEST = 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { slugify } from "./slugify.mjs";\n\ntest("joins words with hyphens", () => {\n  assert.equal(slugify("  Hello World "), "hello-world");\n});\n';
const patch = body => `--- a/slugify.mjs\n+++ b/slugify.mjs\n@@ -1,3 +1,3 @@\n export function slugify(text) {\n-  return text.toLowerCase();\n+  return ${body};\n }\n`;
const CODE = { title: "Fix slugify", objective: "Make the committed test pass.", scope: "Edit slugify.mjs only.", capacity: 2, selection: { method: "first-valid" },
  deliverables: [{ name: "fix.patch", format: "unified-diff" }],
  criteria: [{ id: "tests", method: "node-test@1", deliverable: "fix.patch", description: "The committed test passes.", config: { files: ["slugify.mjs", "slugify.test.mjs"], tests: ["slugify.test.mjs"], timeoutSeconds: 30 } }] };

async function connected(database, read) {
  const client = new pg.Client({ connectionString: database });
  await client.connect();
  try { return await read(client); } finally { await client.end(); }
}

/** The agreement as this address serves it, which has to be what everybody accepted. */
async function agreement(origin, task, sponsor) {
  const response = await fetch(`${origin}/api/marketplace/v2/tasks/${task.id}/manifest`, { headers: { cookie: `vector_pilot_session=${sponsor.session}` } });
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(createHash("sha256").update(bytes).digest("hex"), task.manifestHash, task.draft.title);
  return bytes.toString("utf8");
}

/** Every row that the earlier release wrote, reduced to a number and a digest per table. */
const recorded = (database, columns) => connected(database, async client => {
  columns ??= Object.fromEntries((await client.query(`SELECT table_name AS name, array_agg(column_name::text ORDER BY ordinal_position) AS columns FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name <> 'vector_schema_migrations' GROUP BY table_name`)).rows.map(row => [row.name, row.columns]));
  const tables = {};
  for (const [name, list] of Object.entries(columns)) {
    const { rows: [row] } = await client.query(`SELECT count(*)::int AS rows, md5(coalesce(string_agg(r::text, E'\\n' ORDER BY r::text), '')) AS digest FROM (SELECT ${list.map(column => `"${column}"`).join(", ")} FROM "${name}") r`);
    tables[name] = row;
  }
  return { columns, tables };
});

/** The earlier release at work, and the upgrade itself up to the point where this version's processes can start. */
export async function releasedWork({ previous, launch, ready, origin, port, rpcUrl, accounts, chain, scratch, database, mnemonic, attestor, sessionSecret }) {
  const [sponsor, primary, backup, a, b, c, admin] = accounts;
  const chainTool = async (cwd, ...args) => (await run(process.execPath, ["scripts/anvil-chain.mjs", ...args], { cwd,
    env: { ...process.env, ANVIL_MNEMONIC: mnemonic, VECTOR_COMPETITIVE_RPC_URL: rpcUrl, ...(cwd === previous ? {} : { VECTOR_ATTESTOR_ADDRESS: attestor }) } })).stdout;
  const profileOf = output => JSON.parse(/SETTLEMENT_PROFILE='(.+)'/.exec(output)[1]);
  const before = profileOf(await chainTool(previous, "setup"));
  assert.equal(before.version, 3, "the earlier release settles with escrow generation 3");
  await chainTool(previous, "fund", sponsor.key.address, "1000");
  const { tokenAddress } = before;

  const environment = { ...process.env, DATABASE_URL: database, VECTOR_STORAGE: "postgres", VECTOR_APP_ORIGIN: origin, SESSION_SECRET: sessionSecret, VECTOR_E2E_MODE: "true",
    VECTOR_ALLOW_JSON_TEST_STORAGE: "false", VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: JSON.stringify(before), VECTOR_COMPETITIVE_RPC_URL: rpcUrl, NEXT_TELEMETRY_DISABLED: "1",
    ...(process.env.VECTOR_SANDBOX_IMAGE ? { VECTOR_VERIFICATION_SANDBOX: "docker" } : {}) };
  const web = await launch(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], environment, previous);
  const worker = await launch(process.execPath, ["worker/competitive.ts"], environment, previous);
  await ready("The earlier release", async () => (await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1500) })).ok, web);
  const stop = async child => {
    const gone = new Promise(resolve => child.once("exit", resolve));
    process.kill(-child.pid, "SIGTERM");
    await gone;
  };

  const { harness: earlier } = await import(pathToFileURL(join(previous, "tests/support/competitive-phase2.mjs")).href);
  const { request, send, advance, enter, verified, settle } = earlier({ origin, accounts, chain, scratch, tokenAddress });
  for (const account of [sponsor, primary, backup, a, b, c]) {
    const { message } = await request("/wallet/challenge", account, { address: account.key.address });
    await request("/wallet/link", account, { signature: await account.key.signMessage({ message }) });
  }
  for (const account of [a, b, c]) {
    account.external = await (await fetch(`${origin}/api/pilot/auth/api-tokens`, { method: "POST", headers: { origin, "content-type": "application/json", cookie: `vector_pilot_session=${account.session}` },
      body: JSON.stringify({ name: "Agent from before the upgrade", scopes: ["tasks:read", "reservations:write", "submissions:read", "submissions:write"] }) })).json();
  }
  /** What a sponsor and two reviewers did: draft, files, commitment, both acceptances, deposit. */
  async function offer(terms, { inputs = [], until = "funded" } = {}) {
    const end = Number((await chain.getBlock()).timestamp) + 1800;
    let { task } = await request("/tasks", sponsor, { ...terms, submissionDeadline: new Date(end * 1000).toISOString(), reviewHours: 1, challengeHours: 1,
      rewardAtomic: "1000000", primaryReviewerId: primary.id, backupReviewerId: backup.id }, 201);
    for (const { name, format, content, hidden } of inputs) {
      ({ task } = await request(`/tasks/${task.id}/inputs`, sponsor, undefined, 201, { method: "POST", raw: Buffer.from(content), headers: { "content-type": "application/octet-stream",
        "if-match": `"${task.revision}"`, "x-vector-input-name": name, "x-vector-input-format": format, ...(hidden ? { "x-vector-input-visibility": "hidden" } : {}) } }));
    }
    if (until === "draft") return { task, end };
    ({ task } = await request(`/tasks/${task.id}/commit`, sponsor, {}, 200, { headers: { "if-match": `"${task.revision}"` } }));
    const accept = { manifestHash: task.manifestHash };
    for (const reviewer of [primary, backup]) await request(`/appointments/${task.id}`, reviewer, accept);
    if (until === "accepted") return { task, accept, end };
    const plan = await request(`/tasks/${task.id}/funding`, sponsor, {});
    if (plan.approval) await send(sponsor, plan.approval);
    await send(sponsor, plan.funding);
    await chain.request({ method: "evm_mine" });
    await request(`/discovery/${task.id}`, a);
    return { task, accept, end };
  }

  // ── Tasks whose submissions have closed ─────────────────────────────────────────────────────────────────────────
  const paid = await offer(answer("Paid before the upgrade"));
  const signed = await offer(answer("Signed before the upgrade"));
  const silent = await offer(answer("Nobody decides"));
  const disputed = await offer(answer("A contested result", 2));
  paid.entry = await enter(paid.task, paid.accept, a, [["answer.json", "[1]"]]);
  signed.entry = await enter(signed.task, signed.accept, b, [["answer.json", "[2]"]]);
  silent.entry = await enter(silent.task, silent.accept, c, [["answer.json", "[3]"]]);
  disputed.refused = await enter(disputed.task, disputed.accept, a, [["answer.json", "[4]"]]);
  disputed.entry = await enter(disputed.task, disputed.accept, b, [["answer.json", "[4, 5]"]]);
  for (const [entry, account] of [[paid.entry, a], [signed.entry, b], [silent.entry, c], [disputed.refused, a], [disputed.entry, b]]) await verified(entry, account);
  await advance(disputed.end + HOUR + 60);
  await request(`/reviews/${disputed.task.id}/challenge`, a, { submissionId: disputed.refused.id, criterion: "shape", reason: "One value was all that could be measured that day." }, 201);
  await advance(disputed.end + 2 * HOUR + 60);
  for (const { task } of [paid, signed]) await request(`/reviews/${task.id}/finalize`, primary, { reason: "The first entry that meets the agreement." });
  await settle(paid.task.id, primary, 1);
  const { typedData } = await request(`/settlements/${signed.task.id}/plan`, primary, {});
  await request(`/settlements/${signed.task.id}/plan`, primary, { signature: await primary.key.signTypedData(typedData) });

  // ── One that waits for the sponsor, and some that are still open ────────────────────────────────────────────────
  const review = await offer(SUMMARY);
  review.first = await enter(review.task, review.accept, a, [["summary.md", "# Summary\nThe service failed over cleanly.\n\n# Method\nWe read the logs and the timeline.\n"]]);
  review.entry = await enter(review.task, review.accept, c, [["summary.md", "# Summary\nA cache expiry caused a brief outage.\n\n# Method\nWe compared metrics, logs and deploy history.\n"]]);
  await verified(review.first, a);
  await verified(review.entry, c);
  await advance(review.end + 60);
  const open = await offer(MATCH, { inputs: [{ name: "text.txt", format: "text", content: "the cat and the dog\n" }, { name: "expected.json", format: "json", content: '{"the":2,"cat":1,"and":1,"dog":1}', hidden: true }] });
  open.wrong = await enter(open.task, open.accept, b, [["counts.json", '{"the":1}']]);
  await verified(open.wrong, b);
  await request(`/discovery/${open.task.id}/reserve`, a, open.accept);
  const code = process.env.VECTOR_SANDBOX_IMAGE ? await offer(CODE, { inputs: [{ name: "slugify.mjs", format: "text", content: SOURCE }, { name: "slugify.test.mjs", format: "text", content: TEST }] }) : null;
  if (code) {
    code.wrong = await enter(code.task, code.accept, b, [["fix.patch", patch('text.replaceAll(" ", "-")')]]);
    await verified(code.wrong, b);
  }
  const unfunded = await offer(answer("Agreed but not funded"), { until: "accepted" });
  const draft = await offer(answer("A draft from before the upgrade"), { until: "draft" });

  // Somebody signs up on the last evening. Their email has not been sent when the new version arrives.
  const signUp = async (path, account, body) => {
    const response = await fetch(`${origin}/api/pilot/auth/${path}`, { method: "POST", headers: { origin, "content-type": "application/json", ...(account ? { cookie: `vector_pilot_session=${account.session}` } : {}) }, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, 201, JSON.stringify(result));
    return result;
  };
  const newcomer = { name: "Late Arrival", email: "late@example.test", password: "Before the upgrade 1!" };
  const { token: invitationToken } = await signUp("invitations", admin, { email: newcomer.email });
  await signUp("register", null, { ...newcomer, invitationToken });

  // The worker stops first, so one submission has not been checked when the new version arrives.
  await stop(worker);
  if (code) code.entry = await enter(code.task, code.accept, a, [["fix.patch", patch('text.trim().toLowerCase().split(/\\s+/).join("-")')]]);
  const tasks = { paid, signed, silent, disputed, review, open, ...(code ? { code } : {}), unfunded, draft };
  const evidence = {};
  for (const [entry, account] of [[paid.entry, a], [signed.entry, b], [disputed.refused, a], [disputed.entry, b], [review.first, a], [open.wrong, b], ...(code ? [[code.wrong, b]] : [])]) {
    evidence[entry.id] = { account, view: await request(`/submissions/${entry.id}`, account) };
  }
  const agreements = {};
  for (const { task } of Object.values(tasks)) if (task.manifestHash) agreements[task.id] = await agreement(origin, task, sponsor);
  assert.equal(Object.keys(agreements).length, Object.keys(tasks).length - 1, "all but the draft");
  const settlement = await request(`/settlements/${paid.task.id}`, sponsor);
  const cli = async (account, ...args) => JSON.parse((await run(process.execPath, ["cli/vector.ts", ...args], { cwd: previous, env: { PATH: process.env.PATH, HOME: scratch, VECTOR_TOKEN: account.external.token,
    VECTOR_API_URL: `${origin}/api/marketplace/v2` } })).stdout);
  const bundle = join(scratch, "evidence-before.json");
  const { expectedRoot } = await cli(b, "evidence", "export", disputed.entry.id, "--output", bundle);
  await stop(web);

  // ── The upgrade ─────────────────────────────────────────────────────────────────────────────────────────────────
  // The settings of the earlier release are refused with the reason, before anything has changed.
  const { stderr } = await run(process.execPath, ["worker/competitive.ts", "--check-config"], { env: environment }).then(() => assert.fail("the outdated profile is refused"), error => error);
  assert.match(stderr, /names the escrow of an earlier release.*"Upgrading" in docs\/DEPLOYMENT\.md/);
  const shared = () => connected(database, async client => (await client.query("SELECT payload FROM vector_pilot_state")).rows[0].payload);
  const [rows, state] = [await recorded(database), await shared()];
  const { stdout } = await run(process.execPath, ["scripts/migrate.mjs"], { env: { ...process.env, DATABASE_URL: database } });
  const [after, left] = [await recorded(database, rows.columns), await shared()];
  const changed = Object.keys(rows.tables).filter(name => rows.tables[name].digest !== after.tables[name].digest).sort();
  assert.deepEqual(changed, ["vector_audit_events", "vector_pilot_state"], "the migration changes no other recorded row");
  // Those two: account events and queued emails leave the shared state for tables of their own, and nothing gets lost on the way.
  const moved = await connected(database, async client => ({
    events: (await client.query("SELECT actor_id, event_type, message, created_at FROM vector_audit_events ORDER BY id")).rows.map(row => [row.actor_id, row.event_type, row.message, row.created_at.toISOString()]),
    emails: (await client.query("SELECT id, recipient, payload FROM vector_outbox ORDER BY id")).rows.map(row => [row.id, row.recipient, row.payload]),
  }));
  assert.ok(state.events.length > 2 && state.outbox.length === 2, "the earlier release recorded events and queued two emails");
  assert.deepEqual(moved.events, state.events.filter(item => item.accountId).map(item => [item.accountId, item.type, item.message, item.at]));
  assert.deepEqual(moved.emails, state.outbox.map(item => [item.id, item.to, item.payload.encrypted]).sort(([x], [y]) => x < y ? -1 : 1));
  const others = ({ attempts: _attempts, outbox: _outbox, events, ...rest }) => ({ ...rest, events: events.filter(item => !item.accountId) });
  assert.deepEqual(others(left), others(state));
  assert.deepEqual([left.outbox, left.events.filter(item => item.accountId)], [[], []]);
  const now = profileOf(await chainTool(undefined, "setup"));
  assert.equal(now.version, 4);
  assert.equal(now.tokenAddress, tokenAddress);
  assert.notEqual(now.contractAddress, before.contractAddress);
  // Another chain goes on by itself. This one has to be told, so that the new escrow is old enough to be looked at.
  await chain.request({ method: "anvil_mine", params: ["0x5"] });
  process.stdout.write(`Upgraded: ${Object.keys(tasks).length} tasks of the earlier release, ${stdout.trim().split("\n").length} migrations, ${Object.values(rows.tables).reduce((sum, table) => sum + table.rows, 0)} rows in ${Object.keys(rows.tables).length} tables, none lost.\n`);
  return { profile: now, newcomer, tasks, agreements, evidence, settlement, bundle, expectedRoot, earlierCli: cli, earlierEscrow: before.contractAddress };
}

/** The same people, with this version. */
export async function verifyUpgrade({ released, ...context }) {
  const { newcomer, tasks, agreements, evidence, settlement, bundle, expectedRoot, earlierCli, earlierEscrow } = released;
  const { chain, contractAddress, pass, attest, scratch, mailbox } = context;
  const { paid, signed, silent, disputed, review, open, code, unfunded, draft } = tasks;
  const { request, send, advance, balance, enter, verified, settle } = harness(context);
  return stage(context, "upgrade-demonstration", async ({ output, open: page, api, shot, sponsor, primary, a, b, c, password }) => {
    // ── Nothing that was recorded looks different ───────────────────────────────────────────────────────────────────
    const facts = view => view.receipts.map(({ evidenceHash, results }) => ({ evidenceHash, results }));
    for (const { account, view } of Object.values(evidence)) assert.deepEqual(facts(await request(`/submissions/${view.submission.id}`, account)), facts(view));
    const settled = await request(`/settlements/${paid.task.id}`, sponsor);
    assert.equal(settled.status, "paid");
    assert.deepEqual(settled.history.map(item => [item.event, item.txHash]), settlement.history.map(item => [item.event, item.txHash]));
    for (const { task } of Object.values(tasks)) if (task.manifestHash) {
      assert.equal((await request(`/tasks/${task.id}`, sponsor)).task.manifestHash, task.manifestHash);
      assert.equal(await agreement(context.origin, task, sponsor), agreements[task.id]);
    }
    // Evidence that somebody exported before still convinces, with the current tool and with the earlier one.
    const replay = ["evidence", "replay-competitive", bundle, "--expected-root", expectedRoot];
    const own = (...args) => run(process.execPath, ["cli/vector.ts", ...replay, ...args], { env: { PATH: process.env.PATH, HOME: scratch } });
    // The current one says that it is not the evaluator of then, and compares only if somebody accepts that.
    assert.match((await own().then(() => assert.fail("the difference is named first"), error => error)).stderr, /produced by evaluator 1\.3\.0/);
    const current = JSON.parse((await own("--allow-evaluator-difference")).stdout);
    assert.deepEqual([current.reproduced, current.complete], [["shape"], true], "a mismatch would end it with an error");
    assert.deepEqual((await earlierCli(b, ...replay)).reproduced, ["shape"]);

    // ── People sign in as before and find their tasks ───────────────────────────────────────────────────────────────
    const login = await page(null);
    await login.goto("/workspace");
    await login.getByLabel("Email").fill(sponsor.email);
    await login.getByLabel("Password", { exact: true }).fill(password);
    await login.getByRole("button", { name: "Sign in", exact: true }).click();
    for (const { task } of Object.values(tasks)) await login.getByRole("link", { name: task.draft.title }).first().waitFor();
    await shot(login, "upgrade-workspace");
    const names = Object.entries(tasks).filter(([name]) => name !== "draft");
    for (const [name, { task }] of names) for (const tab of ["task", "settlement"]) {
      // The addresses of then lead to the same agreement.
      await login.goto(`/workspace?view=task&task=${task.id}&tab=${tab}`);
      await login.waitForURL(new RegExp(`/agreements/${task.id}`));
      await login.getByRole("heading", { name: task.draft.title, level: 1 }).waitFor();
      await shot(login, `upgrade-${name}-${tab}`);
    }

    // The email that waited is sent now, and its link and the password of then work.
    const late = await page(null);
    await late.goto(linkIn(await mailbox.next(newcomer.email, /Verify your Vector email/)));
    await late.getByText(/confirmed|verified/i).first().waitFor();
    await late.goto("/workspace");
    await late.getByLabel("Email").fill(newcomer.email);
    await late.getByLabel("Password", { exact: true }).fill(newcomer.password);
    await late.getByRole("button", { name: "Sign in", exact: true }).click();
    await late.waitForURL(/\/(workspace|onboarding)/);
    await late.locator("main h1").waitFor();
    await shot(late, "upgrade-newcomer");

    // ── Work that was going on ──────────────────────────────────────────────────────────────────────────────────────
    // An agent with the earlier command line and its earlier credential delivers to a check with hidden material.
    const upload = join(scratch, "upload.json");
    await writeFile(upload, JSON.stringify({ manifestHash: open.task.manifestHash, artifacts: [{ name: "counts.json", base64: base64('{"the":2,"cat":1,"and":1,"dog":1}') }] }));
    open.entry = (await earlierCli(a, "submission", "upload", open.task.id, "--request", upload)).submission;
    const counted = await verified(open.entry, a);
    assert.equal(counted.receipts[0].results[0].status, "passed");
    assert.ok(!JSON.stringify(counted).includes('"dog"'), "hidden material stays hidden");
    // Another one starts now, with the current command line, under the terms of then.
    const directory = join(scratch, "upgrade-workspace");
    const agent = async (...args) => JSON.parse((await run(process.execPath, ["cli/vector.ts", ...args], { env: { PATH: process.env.PATH, HOME: scratch, VECTOR_TOKEN: c.external.token, VECTOR_API_URL: `${context.origin}/api/marketplace/v2` } })).stdout);
    await agent("work", "start", open.task.id, "--accept", open.task.manifestHash, "--output", directory);
    assert.equal(await readFile(join(directory, "inputs/text.txt"), "utf8"), "the cat and the dog\n");
    await mkdir(join(directory, "deliverables"), { recursive: true });
    await writeFile(join(directory, "deliverables/counts.json"), '{"the":2,"cat":1,"and":1,"dog":1}');
    open.later = (await agent("work", "submit", directory)).submission;
    assert.equal((await verified(open.later, c)).receipts[0].results[0].status, "passed");
    // The submission that nobody had checked is judged by the committed method, and the evidence says by which release.
    if (code) {
      const { receipts: [receipt] } = await verified(code.entry, a);
      assert.equal(receipt.results[0].status, "passed", JSON.stringify(receipt.results));
      const { evaluator } = JSON.parse(agreements[code.task.id]).verification;
      assert.deepEqual(receipt.environment.compatibility?.committed, { version: evaluator.version, digest: evaluator.digest }, JSON.stringify(receipt.environment));
    }
    // Agreed terms can still be funded, on the escrow that they name.
    const plan = await request(`/tasks/${unfunded.task.id}/funding`, sponsor, {});
    assert.equal(plan.funding.to.toLowerCase(), earlierEscrow.toLowerCase());
    if (plan.approval) await send(sponsor, plan.approval);
    await send(sponsor, plan.funding);
    await chain.request({ method: "evm_mine" });
    await request(`/discovery/${unfunded.task.id}`, b);
    unfunded.entry = await enter(unfunded.task, unfunded.accept, b, [["answer.json", "[6]"]]);
    await verified(unfunded.entry, b);

    // ── The draft becomes an agreement of today ─────────────────────────────────────────────────────────────────────
    const compose = await page(sponsor, undefined, true);
    await compose.goto(`/workspace?view=compose&task=${draft.task.id}`);
    await compose.getByRole("button", { name: "Fix the text" }).waitFor();
    await shot(compose, "upgrade-draft");
    await compose.getByRole("button", { name: "Fix the text" }).click();
    await compose.locator(".opening").waitFor();
    const agreed = (await request(`/tasks/${draft.task.id}`, sponsor)).task;
    assert.equal(JSON.parse(await agreement(context.origin, agreed, sponsor)).policies.set, "vector-mvp-provisional@4");
    for (const reviewer of agreed.draft.primaryReviewerId ? [primary, context.accounts[2]] : []) await request(`/appointments/${agreed.id}`, reviewer, { manifestHash: agreed.manifestHash });
    const funding = await request(`/tasks/${agreed.id}/funding`, sponsor, {});
    assert.equal(funding.funding.to.toLowerCase(), contractAddress.toLowerCase());
    if (funding.approval) await send(sponsor, funding.approval);
    await send(sponsor, funding.funding);
    await chain.request({ method: "evm_mine" });
    await request(`/discovery/${agreed.id}`, c);
    const fresh = await enter(agreed, { manifestHash: agreed.manifestHash }, c, [["answer.json", "[7]"]]);
    await verified(fresh, c);

    // ── The sponsor decides, the reviewer rules and signs, the winner collects ──────────────────────────────────────
    for (const [entry, outcome, reason] of [[review.first, "failed", "It does not name the cause."], [review.entry, "passed", "It names the cause and the evidence."]]) {
      await request(`/tasks/${review.task.id}/assessments`, sponsor, { submissionId: entry.id, criterion: "clarity", outcome, reason });
    }
    await request(`/reviews/${review.task.id}/nominate`, sponsor, { submissionId: review.entry.id, reason: "The only one that names the cause." });
    const winner = await page(b, undefined, true);
    await winner.goto(`/agreements/${signed.task.id}/payout`);
    let before = await balance(b.key.address);
    await winner.getByRole("button", { name: "Send the payment" }).click();
    await winner.getByRole("heading", { name: "Paid to you", exact: true }).waitFor({ timeout: 60_000 });
    assert.equal(await balance(b.key.address) - before, 1_000_000n);
    await shot(winner, "upgrade-signed-paid");
    const reviewer = await page(primary, undefined, true);
    await reviewer.goto(`/agreements/${disputed.task.id}/objections`);
    await reviewer.getByText("One value was all that could be measured that day.").first().waitFor();
    await shot(reviewer, "upgrade-dispute");
    await reviewer.getByRole("radio", { name: /^The result stands/ }).click();
    await reviewer.getByLabel("Why?").fill("The agreement asks for at least two values.");
    await reviewer.getByRole("button", { name: "Rule on it" }).click();
    await reviewer.locator(".ruled").getByRole("heading", { name: "The result stands." }).waitFor();
    // Under the earlier rules nothing is final before a reviewer says so.
    await reviewer.goto(`/agreements/${disputed.task.id}/payout`);
    await reviewer.getByRole("heading", { name: "Make the outcome final" }).waitFor();
    await shot(reviewer, "upgrade-dispute-ruled");
    await reviewer.getByLabel(/^(Why\?|Do you want to add something\?)/).fill("The objection is decided, and nobody else objected.");
    await reviewer.getByRole("button", { name: "Make it final" }).click();
    before = await balance(b.key.address);
    await reviewer.getByRole("button", { name: "Sign with your wallet" }).click();
    await reviewer.getByRole("button", { name: "Send the payment" }).click();
    await reviewer.getByRole("heading", { name: "Paid to the winner", exact: true }).waitFor({ timeout: 60_000 });
    assert.equal(await balance(b.key.address) - before, 1_000_000n);

    // ── Later: the other old agreements end by their own rules ──────────────────────────────────────────────────────
    const { schedule } = (await request(`/tasks/${agreed.id}`, sponsor)).task.lifecycle;
    const ends = schedule.find(item => item.stage === "challenge").endsAt;
    await advance(Math.floor(Date.parse(ends) / 1000) + 60);
    await pass();
    const done = [[review, c], [open, a], ...(code ? [[code, a]] : []), [unfunded, b]];
    for (const [{ task, entry }, account] of done) {
      const { resolution } = await request(`/reviews/${task.id}/finalize`, primary, { reason: "Nobody contested it." });
      assert.equal(resolution.winner, entry.id, task.draft.title);
      before = await balance(account.key.address);
      await settle(task.id, primary, 1);
      assert.equal(await balance(account.key.address) - before, 1_000_000n);
    }
    // The attestor settles the new agreement by itself. It has no part in the old ones, whatever happens to them.
    before = await balance(c.key.address);
    const acted = await attest();
    await chain.request({ method: "evm_mine" });
    await advance(Date.parse((await request(`/settlements/${agreed.id}`, c)).standing.announced.readyAt) / 1000 + 60);
    acted.push(...await attest());
    await chain.request({ method: "evm_mine" });
    await pass();
    assert.equal(await balance(c.key.address) - before, 1_000_000n);
    assert.equal((await request(`/settlements/${agreed.id}`, c)).status, "paid");
    const old = Object.values(tasks).map(item => item.task.id).filter(id => id !== agreed.id);
    assert.ok(!old.some(id => JSON.stringify(acted).includes(id)), JSON.stringify(acted));
    const quiet = `/settlements/${silent.task.id}`;
    assert.equal((await request(quiet, c)).standing, null);
    assert.equal((await request(`${quiet}/fallback`, c, {}, 409)).code, "fallback-not-available");
    const { availableAt } = (await request(quiet, c)).fallback;
    assert.equal(Date.parse(availableAt) / 1000, silent.end + 2 * HOUR + 5 * DAY, "the time that was agreed");
    await advance(Date.parse(availableAt) / 1000 + 60);
    await pass();
    before = await balance(sponsor.key.address);
    await send(c, (await request(`${quiet}/fallback`, c, {})).transaction);
    await chain.request({ method: "evm_mine" });
    assert.equal((await request(`${quiet}/reconcile`, c, {})).status, "timeout-refunded");
    assert.equal(await balance(sponsor.key.address) - before, 1_000_000n);
    for (const [name, { task }] of names) {
      await login.goto(`/agreements/${task.id}/payout`);
      await login.getByRole("heading", { name: name === "silent" ? "Returned to the sponsor" : "Paid to the winner", exact: true }).waitFor();
    }
    const { work } = await api(sponsor, "GET", "marketplace/v2/accepted-work");
    // Everything but the one that nobody decided, and with the one that started as a draft.
    assert.deepEqual(work.map(item => item.taskId).sort(), Object.entries(tasks).filter(([name]) => name !== "silent").map(([, { task }]) => task.id).sort());
    await login.goto("/workspace?view=accepted");
    for (const { title } of work) await login.locator(".kept").getByText(title, { exact: true }).first().waitFor();
    await shot(login, "upgrade-accepted-work");
    process.stdout.write(`Upgrade verified: ${names.length} agreements of the earlier release finished by their own rules on their own escrow, a draft became an agreement of today, the earlier command line and credential still work, evidence from before replays with both. Screenshots ${output}\n`);
  });
}
