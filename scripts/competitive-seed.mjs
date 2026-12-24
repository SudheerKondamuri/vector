#!/usr/bin/env node
/**
 * Seeds a running local stack (`node scripts/competitive-local.mjs --serve`) with funded competitive tasks, and later
 * settles them, so an owner or an external agent can try the operator workflow without the browser setup.
 *
 *   node scripts/competitive-seed.mjs ACCESS_JSON              Links wallets, funds the demo tasks and issues
 *                                                               operator credentials for operator-a and operator-b.
 *   node scripts/competitive-seed.mjs ACCESS_JSON --settle ID  Moves the disposable chain past the task's review and
 *                                                               challenge windows, signs the outcome as the primary reviewer
 *                                                               and sends it from the winner's wallet (the sponsor's for a refund).
 *   node scripts/competitive-seed.mjs ACCESS_JSON --stand ID   Nobody reviews: the attestor announces the outcome, and
 *                                                               sends the payment or refund 48 hours later (chain time).
 *   node scripts/competitive-seed.mjs ACCESS_JSON --timeout ID Moves the disposable chain past the authorization and recovery periods
 *                                                               without settling, so the authorization-timeout refund (U-1)
 *                                                               can be tried in the workspace or with the CLI.
 *
 * ACCESS_JSON is the private file the launcher prints. It works only against loopback chain 31337 with the public Anvil
 * test mnemonic. The operator credential is written next to ACCESS_JSON with mode 0600; its value is never printed.
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createPublicClient, createWalletClient, http } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";

const [accessPath, flag, settleId] = process.argv.slice(2);
if (!accessPath || (flag && (!["--settle", "--stand", "--timeout"].includes(flag) || !settleId))) {
  process.stderr.write("Usage: node scripts/competitive-seed.mjs ACCESS_JSON [--settle TASK_ID | --stand TASK_ID | --timeout TASK_ID]\n");
  process.exit(2);
}
const access = JSON.parse(await readFile(accessPath, "utf8"));
const rpc = new URL(access.rpcUrl);
if (access.chainId !== 31337 || !["127.0.0.1", "[::1]", "localhost"].includes(rpc.hostname)) throw new Error("The seed script runs only against the disposable loopback chain 31337.");
const mnemonic = "test test test test test test test test test test test junk";
const chain = createPublicClient({ chain: foundry, transport: http(access.rpcUrl) });
const api = `${access.origin}/api/marketplace/v2`;

async function call(path, { session, body, method, headers = {}, raw } = {}) {
  const response = await fetch(path.startsWith("http") ? path : `${api}${path}`, {
    method: method ?? (body === undefined && raw === undefined ? "GET" : "POST"),
    headers: { origin: access.origin, ...(raw === undefined ? { "content-type": "application/json" } : {}), ...(session ? { cookie: `vector_pilot_session=${session}` } : {}), ...headers },
    ...(raw !== undefined ? { body: raw } : body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(`${method ?? "request"} ${path}: ${response.status} ${data.code ?? ""} ${data.error ?? ""}`.trim());
  return { data, response };
}

async function signIn(name) {
  const account = access.accounts.find(item => item.email === `${name}@example.test`);
  const { response, data } = await call(`${access.origin}/api/pilot/auth/login`, { body: { email: account.email, password: account.password } });
  const session = /vector_pilot_session=([^;]+)/.exec(response.headers.get("set-cookie") ?? "")?.[1];
  if (!session) throw new Error(`Could not sign in as ${name}.`);
  const key = mnemonicToAccount(mnemonic, { addressIndex: account.anvilIndex });
  if (key.address.toLowerCase() !== account.wallet.toLowerCase()) throw new Error(`The wallet for ${name} does not match the launcher's access file.`);
  return { name, id: data.user.id, session, key, wallet: createWalletClient({ account: key, chain: foundry, transport: http(access.rpcUrl) }) };
}

async function linkWallet(person) {
  const { data: { message } } = await call("/wallet/challenge", { session: person.session, body: { address: person.key.address } });
  await call("/wallet/link", { session: person.session, body: { signature: await person.key.signMessage({ message }) } }).catch(error => {
    if (!/409/.test(error.message)) throw error; // already linked on an earlier run
  });
}

async function send(person, plan) {
  const receipt = await chain.waitForTransactionReceipt({ hash: await person.wallet.sendTransaction(plan) });
  if (receipt.status !== "success") throw new Error("A local transaction reverted.");
}

async function fund(sponsor, reviewers, terms, inputs = []) {
  let { data: { task } } = await call("/tasks", { session: sponsor.session, body: terms });
  for (const input of inputs) {
    ({ data: { task } } = await call(`/tasks/${task.id}/inputs`, { session: sponsor.session, raw: Buffer.from(input.content),
      headers: { "content-type": "application/octet-stream", "if-match": `"${task.revision}"`, "x-vector-input-name": input.name, "x-vector-input-format": input.format,
        ...(input.visibility ? { "x-vector-input-visibility": input.visibility } : {}) } }));
  }
  ({ data: { task } } = await call(`/tasks/${task.id}/commit`, { session: sponsor.session, body: {}, headers: { "if-match": `"${task.revision}"` } }));
  for (const reviewer of reviewers) await call(`/appointments/${task.id}`, { session: reviewer.session, body: { manifestHash: task.manifestHash } });
  const { data: plan } = await call(`/tasks/${task.id}/funding`, { session: sponsor.session, body: {} });
  if (plan.approval) await send(sponsor, plan.approval);
  await send(sponsor, plan.funding);
  await chain.request({ method: "evm_mine" });
  return task;
}

const sponsor = await signIn("sponsor");
const primary = await signIn("primary");
const backup = await signIn("backup");

async function advanceTo(seconds) {
  const now = Number((await chain.getBlock()).timestamp);
  if (now > seconds) return;
  await chain.request({ method: "evm_setNextBlockTimestamp", params: [`0x${(Math.ceil(seconds) + 1).toString(16)}`] });
  await chain.request({ method: "evm_mine" });
  await chain.request({ method: "evm_mine" });
}

if (flag === "--timeout") {
  const { data: status } = await call(`/settlements/${settleId}`, { session: sponsor.session });
  if (status.status !== "confirmed") throw new Error(`The escrow is ${status.status}; only a funded, unsettled escrow can time out.`);
  await advanceTo(Date.parse(status.fallback.availableAt) / 1000);
  const { data: after } = await call(`/settlements/${settleId}`, { session: sponsor.session });
  process.stdout.write(`${JSON.stringify({ task: settleId, fallback: after.fallback.available ? "available" : "not yet available", availableAt: after.fallback.availableAt }, null, 2)}\n`);
  process.exit(0);
}

/** The worker records outcomes and the attestor announces them, each within seconds. */
async function until(what, read) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const value = await read();
    if (value) return value;
    await delay(1000);
  }
  throw new Error(`Timed out waiting for ${what}. Are the worker and the attestor running?`);
}

if (flag === "--settle" || flag === "--stand") {
  const { data: review } = await call(`/reviews/${settleId}`, { session: sponsor.session });
  await advanceTo(Date.parse(review.schedule.find(stage => stage.stage === "challenge").endsAt) / 1000);
  const endpoint = `/settlements/${settleId}`;
  const settlement = async () => (await call(endpoint, { session: sponsor.session })).data;
  const recorded = async () => (await call(`/reviews/${settleId}`, { session: primary.session })).data.resolution;
  const resolution = await until("the outcome", async () => {
    const found = await recorded();
    if (found || flag === "--stand") return found;
    // Something is left for a reviewer to decide, or the worker has not come round yet.
    await call(`/reviews/${settleId}/finalize`, { session: primary.session, body: { reason: "The review and challenge windows closed. The rule of the agreement decides." } }).catch(() => null);
    return recorded();
  });
  let executedBy = "attestor";
  if (flag === "--settle") {
    const winner = access.accounts.find(item => item.wallet.toLowerCase() === String(resolution.recipient).toLowerCase() && item.email !== "sponsor@example.test");
    const executor = winner ? await signIn(winner.email.split("@")[0]) : sponsor;
    executedBy = executor.name;
    const { data: { typedData } } = await call(`${endpoint}/plan`, { session: primary.session, body: {} });
    await call(`${endpoint}/plan`, { session: primary.session, body: { signature: await primary.key.signTypedData(typedData) } });
    await send(executor, (await settlement()).authorization.transaction);
  } else {
    const { readyAt } = await until("the announcement", async () => (await settlement()).standing.announced);
    await advanceTo(Date.parse(readyAt) / 1000);
    await until("the attestor's transaction", async () => {
      await chain.request({ method: "evm_mine" });
      return ["settled", "unread"].includes((await settlement()).progress.state);
    });
  }
  await chain.request({ method: "evm_mine" });
  const { data: settled } = await call(`${endpoint}/reconcile`, { session: sponsor.session, body: {} });
  process.stdout.write(`${JSON.stringify({ task: settleId, decision: resolution.decision, winner: resolution.winner ?? null, executedBy, settlement: settled.status }, null, 2)}\n`);
  process.exit(0);
}

const operators = [await signIn("operator-a"), await signIn("operator-b")];
for (const person of [sponsor, primary, backup, ...operators]) await linkWallet(person);
const { data: { adapters } } = await call("/capabilities", { session: sponsor.session });
const sandbox = adapters.find(item => item.id === "node-test@1")?.available === true;

const deadline = new Date((Number((await chain.getBlock()).timestamp) + 3 * 3600) * 1000).toISOString();
const common = { submissionDeadline: deadline, reviewHours: 1, challengeHours: 1, rewardAtomic: "2500000", primaryReviewerId: primary.id, backupReviewerId: backup.id };
const orders = [
  "order_id,customer,amount_cents,status",
  "1001,ACME,12500,paid", "1002,acme ,4300,paid", "1003,Globex,9900,refunded", "1004,Initech,15000,paid",
  "1004,Initech,15000,paid", "1005,Globex,2100,paid", "1006,Umbrella,7800,pending", "",
].join("\n");
const summarySchema = { type: "object", required: ["customers"], additionalProperties: false, properties: {
  customers: { type: "array", minItems: 1, items: { type: "object", required: ["customer", "orders", "totalCents"], additionalProperties: false, properties: {
    customer: { type: "string", minLength: 1 }, orders: { type: "integer", minimum: 1 }, totalCents: { type: "integer", minimum: 0 } } } } } };
const tasks = [await fund(sponsor, [primary, backup], { ...common,
  title: "Summarize paid orders by customer",
  objective: "Produce summary.json with one entry per customer giving the number of paid orders and their total in cents.",
  scope: "Use orders.csv. Count only rows whose status is paid. Treat customer names case-insensitively after trimming spaces and report them in upper case. A repeated order_id is a duplicate: count it once. Sort customers alphabetically.",
  capacity: 3, selection: { method: "first-valid" }, deliverables: [{ name: "summary.json", format: "json" }],
  participation: { maxReservationsPerAccount: 2, cooldownMinutes: 5 },
  criteria: [
    { id: "shape", method: "json-schema@1", deliverable: "summary.json", description: "Matches the committed summary schema.", config: { schema: summarySchema } },
    { id: "customers", method: "numeric-metric@1", deliverable: "summary.json", description: "Reports exactly the customers with paid orders.", config: { aggregate: "count", pointer: "/customers", minimum: 3, maximum: 3 } },
    { id: "orders", method: "numeric-metric@1", deliverable: "summary.json", description: "Counts each paid order once.", config: { aggregate: "sum", pointer: "/customers", field: "orders", minimum: 4, maximum: 4 } },
    { id: "revenue", method: "numeric-metric@1", deliverable: "summary.json", description: "Totals paid revenue exactly.", config: { aggregate: "sum", pointer: "/customers", field: "totalCents", minimum: 33900, maximum: 33900 } },
  ] }, [{ name: "orders.csv", format: "csv", content: orders }])];

// Hidden expected output (manifest schema 4: committed by salted commitment, never shown to participants).
const readings = ["sensor,reading", "A,10.5", "B,7", "A,11.25", "C,3.3", "B,8.1", "C,3.4", "A,9", ""].join("\n");
const means = JSON.stringify([{ sensor: "A", mean: 10.25 }, { sensor: "B", mean: 7.55 }, { sensor: "C", mean: 3.35 }]);
tasks.push(await fund(sponsor, [primary, backup], { ...common,
  title: "Average sensor readings",
  objective: "Produce means.json: a JSON array with one object per sensor, {\"sensor\": <name>, \"mean\": <arithmetic mean of its readings>}.",
  scope: "Use readings.csv. Any order. Means are compared with an absolute tolerance of 0.01 against a hidden expected file.",
  capacity: 3, selection: { method: "first-valid" }, deliverables: [{ name: "means.json", format: "json" }],
  criteria: [{ id: "means", method: "output-match@1", deliverable: "means.json", description: "Matches the hidden expected means within 0.01, in any order.",
    config: { expected: "expected-means.json", ignoreOrder: true, absoluteTolerance: 0.01 } }] },
[{ name: "readings.csv", format: "csv", content: readings }, { name: "expected-means.json", format: "json", content: means, visibility: "hidden" }]));

if (sandbox) {
  const source = "/** Converts a title into a URL slug. */\nexport function slugify(text) {\n  return text.toLowerCase().replace(\" \", \"-\");\n}\n";
  const test = [
    'import test from "node:test";', 'import assert from "node:assert/strict";', 'import { slugify } from "./slugify.mjs";', "",
    'test("joins words with single hyphens", () => assert.equal(slugify("Hello  Big World"), "hello-big-world"));',
    'test("trims surrounding whitespace", () => assert.equal(slugify("  Vector  "), "vector"));',
    'test("drops punctuation", () => assert.equal(slugify("Ship it, now!"), "ship-it-now"));',
    'test("keeps digits", () => assert.equal(slugify("Release 2.0 notes"), "release-20-notes"));', "",
  ].join("\n");
  tasks.push(await fund(sponsor, [primary, backup], { ...common,
    title: "Fix slugify",
    objective: "Submit a unified diff to slugify.mjs that makes every committed test in slugify.test.mjs pass.",
    scope: "Change slugify.mjs only. The tests are committed and cannot be modified by the patch.",
    capacity: 3, selection: { method: "first-valid" }, deliverables: [{ name: "fix.patch", format: "unified-diff" }],
    criteria: [{ id: "tests", method: "node-test@1", deliverable: "fix.patch", description: "All committed node:test cases pass in the sandbox.",
      config: { files: ["slugify.mjs", "slugify.test.mjs"], tests: ["slugify.test.mjs"], timeoutSeconds: 30 } }] },
  [{ name: "slugify.mjs", format: "text", content: source }, { name: "slugify.test.mjs", format: "text", content: test }]));
}

const credentials = [];
for (const operator of operators) {
  const { data: { token } } = await call(`${access.origin}/api/pilot/auth/api-tokens`, { session: operator.session,
    body: { name: "Seeded agent operator", scopes: ["tasks:read", "reservations:write", "submissions:read", "submissions:write"], expiresInDays: 1 } });
  const credentialPath = join(dirname(accessPath), `${operator.name}-credential.json`);
  await writeFile(credentialPath, `${JSON.stringify({ token })}\n`, { mode: 0o600 });
  credentials.push({ operator: operator.name, credentialFile: credentialPath, wallet: operator.key.address });
}
process.stdout.write(`${JSON.stringify({
  apiUrl: api, operators: credentials,
  tasks: tasks.map(task => ({ id: task.id, title: task.draft.title })),
  ...(sandbox ? {} : { note: "Set VECTOR_SANDBOX_IMAGE before starting the stack to also seed the node-test@1 software task." }),
}, null, 2)}\n`);
