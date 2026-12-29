#!/usr/bin/env node
/**
 * Fills a running local stack (`node scripts/competitive-local.mjs --serve`) with tasks at every stage, so that somebody can look at
 * them as each of the demo accounts and point an agent of their own at the open ones. Everything goes through the API and the command
 * line, like the work of real people. Later it can bring a task to its end.
 *
 *   node scripts/competitive-seed.mjs ACCESS_JSON              Links the wallets, creates the tasks and writes a credential for
 *                                                               an agent of operator-a, operator-b and operator-c.
 *   node scripts/competitive-seed.mjs ACCESS_JSON --settle ID  Moves the disposable chain past the task's review and
 *                                                               challenge windows, signs the outcome as the primary reviewer
 *                                                               and sends it from the winner's wallet (the sponsor's for a refund).
 *   node scripts/competitive-seed.mjs ACCESS_JSON --stand ID   Nobody reviews: the attestor announces the outcome, and
 *                                                               sends the payment or refund 48 hours later (chain time).
 *   node scripts/competitive-seed.mjs ACCESS_JSON --timeout ID Moves the disposable chain past the authorization and recovery periods
 *                                                               without settling, so the authorization-timeout refund (U-1)
 *                                                               can be tried in the workspace or with the CLI.
 *
 * All tasks share the clock of the chain: the last three move it for every one of them.
 *
 * ACCESS_JSON is the private file the launcher prints. It works only against loopback chain 31337 with the public Anvil
 * test mnemonic. The credentials are written next to ACCESS_JSON with mode 0600; their values are never printed.
 */
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createPublicClient, createWalletClient, http } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import * as demo from "../tests/support/demo-content.mjs";
import * as pictures from "../tests/support/demo-pictures.mjs";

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
  try {
    const { data: { message } } = await call("/wallet/challenge", { session: person.session, body: { address: person.key.address } });
    await call("/wallet/link", { session: person.session, body: { signature: await person.key.signMessage({ message }) } });
  } catch (error) {
    if (!/already linked to your account/.test(error.message)) throw error; // from an earlier run
  }
}

async function send(person, plan) {
  const receipt = await chain.waitForTransactionReceipt({ hash: await person.wallet.sendTransaction(plan) });
  if (receipt.status !== "success") throw new Error("A local transaction reverted.");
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
  const recorded = async () => (await call(`/reviews/${settleId}`, { session: sponsor.session })).data.resolution;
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

const { data: capabilities } = await call("/capabilities", { session: sponsor.session });
const sandbox = capabilities.adapters.find(item => item.id === "repository-tests@1")?.available === true;
const say = text => process.stderr.write(`${text}\n`);
const run = promisify(execFile);

// ── Everybody the tasks need ────────────────────────────────────────────────────────────────────────────────────────
const [a, b, c] = [await signIn("operator-a"), await signIn("operator-b"), await signIn("operator-c")];
for (const person of [sponsor, primary, backup, a, b, c]) await linkWallet(person);
const folder = dirname(accessPath);
for (const operator of [a, b, c]) {
  const { data: { token } } = await call(`${access.origin}/api/pilot/auth/api-tokens`, { session: operator.session,
    body: { name: "Demo agent", scopes: ["tasks:read", "reservations:write", "submissions:read", "submissions:write"], expiresInDays: 7 } });
  operator.credentialFile = join(folder, `${operator.name}-credential.json`);
  // As "vector auth login" writes it: the command line needs nothing but VECTOR_CREDENTIALS.
  await writeFile(operator.credentialFile, `${JSON.stringify({ api, token, kind: "api-token" })}\n`, { mode: 0o600 });
}

// ── What a person does with the command line, in folders beside the access file ─────────────────────────────────────
const place = await mkdtemp(join(folder, "demo-"));
async function cli(person, ...args) {
  const env = { PATH: process.env.PATH, HOME: place, VECTOR_API_URL: api, VECTOR_CREDENTIALS: person.credentialFile };
  return JSON.parse((await run(process.execPath, ["cli/vector.ts", ...args], { env, maxBuffer: 32 * 1024 * 1024 })).stdout);
}
/** A folder with these files as a repository with one commit. */
async function repository(name, files, original) {
  const directory = join(place, name);
  if (original) await cp(original, directory, { recursive: true }); else await mkdir(directory);
  for (const [path, text] of Object.entries(files)) await writeFile(join(directory, path), text);
  const git = (...args) => run("git", ["-C", directory, "-c", "user.name=Demo", "-c", "user.email=demo@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args]);
  for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-qm", "First version"]]) await git(...args);
  return { directory, git };
}
sponsor.credentialFile = join(place, "sponsor-session.json");
await writeFile(join(place, "sponsor-login.json"), JSON.stringify({ email: "sponsor@example.test", password: access.accounts[0].password }), { mode: 0o600 });
await cli(sponsor, "account", "login", "--request", join(place, "sponsor-login.json"));

/** Work in a prepared workspace: each entry replaces a file, or changes the text that is there. */
async function deliver(person, task, files, revise = false) {
  const directory = join(place, `${person.name}-${task.id.slice(0, 8)}`);
  if (!revise) await cli(person, "work", "start", task.id, "--accept", task.manifestHash, "--output", directory);
  for (const [path, content] of Object.entries(files)) {
    const target = join(directory, path);
    await writeFile(target, typeof content === "function" ? content(await readFile(target, "utf8").catch(() => "")) : content);
  }
  return (await cli(person, "work", "submit", directory, ...(revise ? ["--revise"] : []))).submission.id;
}
const inRepository = files => Object.fromEntries(Object.entries(files).map(([path, content]) => [`repo/${path}`, content]));
/** Waits for the checks of these submissions and makes sure that they ended as the demonstration needs them. */
async function checked(expected) {
  for (const [submission, status] of Object.entries(expected)) {
    const evidence = await until(`the checks of submission ${submission}`, async () => {
      const { data } = await call(`/submissions/${submission}/evidence`, { session: sponsor.session });
      return ["complete", "unresolved"].includes(data.job.status) && data;
    });
    const results = evidence.receipts.at(-1)?.results.map(item => item.status) ?? [];
    if (evidence.job.status !== "complete" || results.includes("failed") !== (status === "failed")) throw new Error(`Submission ${submission} should have ${status}: ${JSON.stringify(evidence.receipts.at(-1)?.results ?? evidence.job)}`);
  }
}

// ── What a sponsor does ─────────────────────────────────────────────────────────────────────────────────────────────
const HOUR = 3_600_000;
const clock = async () => Math.max(Date.now(), Number((await chain.getBlock()).timestamp) * 1000);
const after = async hours => new Date(await clock() + hours * HOUR).toISOString();
const tokens = amount => String(amount * 1_000_000);
const reviewed = { primaryReviewerId: primary.id, backupReviewerId: backup.id };
const human = (id, deliverable, description) => ({ id, method: "sponsor-review@1", deliverable, description });
const tasks = [];

/** `from`: the paid task whose accepted files the new one starts from. */
async function draft(terms, { inputs = {}, hidden = {}, files = {}, repo, from } = {}) {
  let { data: { task } } = from ? await call(`/tasks/${from}/follow-up`, { session: sponsor.session, body: {} }) : await call("/tasks", { session: sponsor.session, body: terms });
  const revise = async (path, options) => { ({ data: { task } } = await call(`/tasks/${task.id}${path}`, { session: sponsor.session, ...options, headers: { ...options.headers, "if-match": `"${task.revision}"` } })); };
  if (from) await revise("", { method: "PATCH", body: terms });
  for (const [files, visibility] of [[inputs, null], [hidden, "hidden"]]) for (const [name, content] of Object.entries(files)) {
    await revise("/inputs", { raw: Buffer.from(content), headers: { "content-type": "application/octet-stream", "x-vector-input-name": name,
      "x-vector-input-format": { csv: "csv", json: "json", md: "markdown" }[name.split(".").at(-1)] ?? "text", ...(visibility ? { "x-vector-input-visibility": visibility } : {}) } });
  }
  if (repo) await cli(sponsor, "material", "add", task.id, "--repo", repo, "--name", basename(repo));
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(place, name), content);
    await cli(sponsor, "material", "add", task.id, "--file", join(place, name), "--name", name);
  }
  return (await call(`/tasks/${task.id}`, { session: sponsor.session })).data.task;
}
async function offer(terms, material = {}) {
  say(`Preparing "${terms.title}"`);
  let task = await draft(terms, material);
  const at = async (path, options = { body: {} }) => (await call(`/tasks/${task.id}${path}`, { session: sponsor.session, headers: { "if-match": `"${task.revision}"` }, ...options })).data;
  // Checks that run in the sandbox are tried on the original repository before anybody can rely on them.
  if (terms.criteria.some(item => ["repository-tests@1", "program-output@1", "score@1"].includes(item.method))) {
    await at("/setup-check");
    const setup = await until("the setup check", async () => { const found = (await at("/setup-check", {})).setup; return found.state === "done" && found; });
    if (setup.problems?.length) throw new Error(`The checks of "${terms.title}" do not work: ${JSON.stringify(setup.problems)}`);
  }
  ({ task } = await at("/commit"));
  if (material.unfunded) return task;
  if (terms.primaryReviewerId) for (const reviewer of [primary, backup]) await call(`/appointments/${task.id}`, { session: reviewer.session, body: { manifestHash: task.manifestHash } });
  const plan = await at("/funding");
  if (plan.approval) await send(sponsor, plan.approval);
  await send(sponsor, plan.funding);
  await chain.request({ method: "evm_mine" });
  return task;
}
const done = (task, title, state) => { tasks.push({ id: task.id, title, state }); return task; };
const decide = (task, submissionId, decisions) => Promise.all(Object.entries(decisions).map(([criterion, [outcome, reason]]) =>
  call(`/tasks/${task.id}/assessments`, { session: sponsor.session, body: { submissionId, criterion, outcome, reason } })));

// ── 1. Paid: one participant at a time, a mistake found by the checks, a revision, and no reviewers ─────────────────
const title = {
  symbol: "A symbol for the quiet carriage", count: "Add up the bicycle count of 14 May", stands: "Where should 60 new bicycle stands go?", page: "Write the page for our bicycle repairs", guide: "Write a getting-started guide for ledger-tools",
  rounding: "Make invoice totals follow the rounding rules", vans: "Shorten the round of our delivery vans", orders: "Summarize paid orders by customer", terms: "Rewrite our delivery terms in plain language",
};
const count = await offer({ title: title.count,
  objective: "Six volunteers counted parked bicycles at four places. Turn their sheets into one table with the stands and the bicycles of each place, and write down what you had to correct.",
  scope: "Use the place names of stands.csv. The volunteers wrote them in several ways. If a section was counted twice, the later count is the right one.\n\nIn notes.md, name every row that you did not use, and why.",
  capacity: 1, participation: { mode: "claim", reservationMinutes: 240, maxHoldMinutes: 1440, maxReservationsPerAccount: 1, maxRevisions: 3 },
  submissionDeadline: await after(72), reviewHours: 24, challengeHours: 48, rewardAtomic: tokens(25), selection: { method: "first-valid" },
  deliverables: [{ name: "counts.csv", format: "csv" }, { name: "notes.md", format: "markdown" }],
  criteria: [
    { id: "table", method: "csv-schema@1", deliverable: "counts.csv", description: "One row for each of the four places, with whole numbers.",
      config: { columns: [{ name: "place", type: "string", required: true, unique: true }, { name: "stands", type: "integer", required: true, minimum: 0 }, { name: "bicycles", type: "integer", required: true, minimum: 0 }], minRows: 4, maxRows: 4 } },
    { id: "totals", method: "output-match@1", deliverable: "counts.csv", description: "The totals are right. The order of the rows does not matter.", config: { expected: "expected-counts.csv", ignoreOrder: true } },
    { id: "notes", method: "document-structure@1", deliverable: "notes.md", description: "Explains the method and names the corrections.", config: { requiredHeadings: ["Method", "Corrections"], minWords: 40 } },
  ] }, { inputs: { "tallies.csv": demo.TALLIES, "stands.csv": demo.STANDS }, hidden: { "expected-counts.csv": demo.COUNTS } });
const files = (table, notes) => ({ "deliverables/counts.csv": table, "deliverables/notes.md": notes });
await checked({ [await deliver(a, count, files(demo.HASTY_COUNTS, demo.HASTY_NOTES))]: "failed" });
await checked({ [await deliver(a, count, files(demo.COUNTS, demo.COUNT_NOTES), true)]: "passed" });
const release = `/settlements/${count.id}/release`;
const { data: { typedData } } = await call(release, { session: sponsor.session, body: {} });
await call(release, { session: sponsor.session, body: { signature: await sponsor.key.signTypedData(typedData) } });
await until("the payment", async () => {
  await chain.request({ method: "evm_mine" });
  return (await call(`/settlements/${count.id}/reconcile`, { session: sponsor.session, body: {} })).data.status === "paid";
});
done(count, title.count, "Paid. The first delivery failed the checks, the revision passed, and the sponsor released the reward.");

// ── 2 to 4. Decided by people: one is contested, the others wait for the sponsor ─────────────────────────────────────
const soon = await after(0.25);
const headings = (deliverable, requiredHeadings, minWords, description) => ({ id: "structure", method: "document-structure@1", deliverable, description, config: { requiredHeadings, minWords } });
const stands = await offer({ title: title.stands,
  objective: "The council can pay for 60 more bicycle stands this year. Say where they should go, and why. The answer goes to a committee whose members were not at the count.",
  scope: "Start from counts.csv, the result of the earlier task. The library forecourt has room for 15 more stands.\n\nName every assumption, and a source for every number. Put your calculations and other material into supporting-files.zip.",
  ...reviewed, capacity: 3, submissionDeadline: soon, reviewHours: 1, challengeHours: 1, rewardAtomic: tokens(60),
  selection: { method: "sponsor-choice", rules: "The recommendation that the committee can follow and check most easily wins." },
  deliverables: [{ name: "report.md", format: "markdown" }, { name: "supporting-files.zip", format: "file" }],
  criteria: [headings("report.md", ["Summary", "Findings", "Recommendation", "Sources"], 200, "Has Summary, Findings, Recommendation and Sources sections."),
    human("accuracy", "report.md", "Every number can be found in the count or calculated from it, and the recommendation follows from the findings."),
    human("support", "supporting-files.zip", "Holds the calculations behind the recommendation.")] }, { from: count.id });
const page = await offer({ title: title.page,
  objective: "Our website needs a page about bicycle repairs. People should find out in a minute what we do, what it costs and when they get their bicycle back.",
  scope: "Everything you need is in facts.md. Do not promise anything that is not in there. Friendly and short, no superlatives.",
  ...reviewed, capacity: 3, submissionDeadline: soon, reviewHours: 336, challengeHours: 48, rewardAtomic: tokens(40),
  selection: { method: "sponsor-choice", rules: "Among the pages with correct facts, the one that we would put online with the fewest changes wins." },
  deliverables: [{ name: "page.md", format: "markdown" }],
  criteria: [headings("page.md", ["What we do", "What it costs", "Good to know"], 120, "Has the three sections we planned."),
    human("facts", "page.md", "Everything on the page agrees with facts.md, and nothing important is missing."),
    human("tone", "page.md", "Sounds like a friendly workshop and not like an advertisement.")] }, { inputs: { "facts.md": demo.SHOP_FACTS } });
const symbol = await offer({ title: title.symbol, ...demo.SYMBOL_TASK,
  ...reviewed, capacity: 3, submissionDeadline: soon, reviewHours: 336, challengeHours: 48, rewardAtomic: tokens(40),
  selection: { method: "sponsor-choice", rules: "The design that is understood fastest wins. Between equals, the simpler one." },
  deliverables: [{ name: "design.png", format: "file" }, { name: "design.svg", format: "file" }, { name: "explanation.md", format: "markdown" }],
  criteria: [human("purpose", "design.png", "People understand it without an explanation, at the smallest size it is used in."),
    human("constraints", "design.png", "Keeps to the size, the colours and the limits named in the scope."),
    human("source", "design.svg", "Is the same design as a vector file, so that it can be printed at any size."),
    { id: "explanation", method: "document-structure@1", deliverable: "explanation.md", description: "Explains the design in 40 to 400 words.", config: { minWords: 40, maxWords: 400 } }] },
{ files: { "seat-plan.png": pictures.seatPlan().png } });
const archive = async (name, texts) => { const { directory, git } = await repository(name, texts); await git("archive", "--format=zip", "-o", `${directory}.zip`, "HEAD"); return readFile(`${directory}.zip`); };
const report = (text, zip) => ({ "deliverables/report.md": text, "deliverables/supporting-files.zip": zip });
const bold = await deliver(a, stands, report(demo.BOLD_REPORT, await archive("files-a", { "shortage.csv": "place,bicycles,reserve,stands,missing\nStation square,171,5,120,56\nLibrary,66,5,40,31\nMarket hall,58,5,60,3\nSports centre,31,5,80,-44\n" })));
const careful = await deliver(b, stands, report(demo.REPORT, await archive("files-b", demo.SUPPORTING_FILES)));
await checked({ [bold]: "passed", [careful]: "passed", [await deliver(a, page, { "deliverables/page.md": demo.SHOP_PAGE })]: "passed", [await deliver(c, page, { "deliverables/page.md": demo.SHOP_PAGE_FAULTY })]: "passed" });
for (const [person, name] of [[a, "reading"], [b, "hushWithoutRing"], [c, "forbidden"]]) {
  const { png, svg } = pictures[name]();
  await checked({ [await deliver(person, symbol, { "deliverables/design.png": png, "deliverables/design.svg": svg, "deliverables/explanation.md": demo.SYMBOL_NOTES[name] })]: "passed" });
}
await advanceTo(Date.parse(soon) / 1000);
done(page, title.page, "Waits for the sponsor, who compares two deliveries and chooses the winner.");
done(symbol, title.symbol, "Waits for the sponsor, who compares three designs and chooses the winner.");
await decide(stands, careful, { accuracy: ["passed", "I checked every number against the count. The recommendation follows, and it respects the forecourt of the library."], support: ["passed", "Both ways to divide the stands can be followed."] });
await decide(stands, bold, { accuracy: ["failed", "The library is short of 26 stands, not 31, and its forecourt has room for 15 more, not 30."], support: ["passed", "The table shows how the numbers were calculated."] });
await call(`/reviews/${stands.id}/nominate`, { session: sponsor.session, body: { submissionId: careful, reason: "The committee can check every step, and nothing has to be rebuilt later." } });
await advanceTo(Date.parse(soon) / 1000 + 3600);
await call(`/reviews/${stands.id}/challenge`, { session: a.session, body: { submissionId: bold, criterion: "accuracy",
  reason: "The 31 stands are not a mistake. The report says that five stands per place stay free for visitors, and it says that this is an assumption, as the task asks: 66 bicycles and 5 in reserve at 40 stands leave 31 missing. For the forecourt it names the side wall as the alternative." } });
// Everybody has had the time to contest. From here on, the first reviewer has 24 hours.
await advanceTo(Date.parse(soon) / 1000 + 7200);
done(stands, title.stands, "Waits for the first reviewer, who decides about a contested result.");

// ── 5. The sponsor chooses who does the work ────────────────────────────────────────────────────────────────────────
const ledger = (await repository("ledger-tools", {}, demo.LEDGER)).directory;
const guide = await offer({ title: title.guide,
  objective: "New colleagues need half a day until their first invoice comes out right. Write the guide that brings them there in twenty minutes.",
  scope: "The guide covers the version in the attached repository. Readers know the command line but not our terms. Tell us in your proposal how you would go about it.",
  ...reviewed, capacity: 1, participation: { mode: "assigned", reservationMinutes: 1440, maxHoldMinutes: 4320, maxRevisions: 2 },
  submissionDeadline: await after(168), reviewHours: 48, challengeHours: 48, rewardAtomic: tokens(45), selection: { method: "first-valid" },
  deliverables: [{ name: "guide.md", format: "markdown" }],
  criteria: [headings("guide.md", ["Install", "First invoice", "Rounding"], 250, "Covers installation, the first invoice and rounding."),
    human("works", "guide.md", "Somebody who has never seen ledger-tools gets from an empty folder to a printed invoice by following it.")] }, { repo: ledger });
for (const person of [a, b]) {
  await writeFile(join(place, `${person.name}-proposal.txt`), demo.GUIDE_PROPOSALS[person.name]);
  await cli(person, "work", "propose", guide.id, "--accept", guide.manifestHash, "--message-file", join(place, `${person.name}-proposal.txt`));
}
done(guide, title.guide, "Waits for the sponsor, who reads two proposals and chooses who does the work.");

// ── 6 to 8. Open for work ───────────────────────────────────────────────────────────────────────────────────────────
const open = async (terms = {}) => ({ capacity: 3, submissionDeadline: await after(72), reviewHours: 24, challengeHours: 48, participation: { reservationMinutes: 240, ...terms } });
if (sandbox) {
  const rounding = await offer({ title: title.rounding,
    objective: "Invoices with several small lines show too little tax, and credit notes do not cancel their invoice exactly. docs/rounding.md has the rules that the code should follow.",
    scope: "Change src/ only. Keep the exported functions and their arguments. No packages.",
    ...reviewed, ...await open({ maxRevisions: 2 }), rewardAtomic: tokens(55), selection: { method: "first-valid" },
    work: { access: "open", runtime: "Node.js 22 or later", test: "npm test" },
    deliverables: [{ name: "changes", format: "change-set" }],
    criteria: [
      { id: "tests", method: "repository-tests@1", deliverable: "changes", description: "The project's tests and one that you do not see pass.",
        config: { environment: "node", commands: ["npm test"], timeoutSeconds: 120, protected: ["test", "package.json"], tests: [{ input: "hidden.test.js", path: "test/hidden.test.js" }] } },
      { id: "invoice", method: "program-output@1", deliverable: "changes", description: "The command line tool prints the right totals for an invoice that you do not see.",
        config: { environment: "node", timeoutSeconds: 60, protected: ["test", "package.json"], cases: [{ command: "node bin/invoice.js", stdin: "invoice.json", expected: "totals.txt" }], format: "text" } },
    ] }, { repo: ledger, hidden: { "hidden.test.js": demo.HIDDEN_TEST, "invoice.json": demo.HIDDEN_INVOICE, "totals.txt": demo.HIDDEN_TOTALS } });
  const vans = await offer({ title: title.vans,
    objective: "One van visits about 120 stops and returns to the depot. Plan the shortest round you can.\n\nREADME.md describes the input and the output. We measure the length in metres on stops from a real day, which you do not get.",
    scope: "Change plan.js and src/. Keep the input and output format. No packages. The program has 60 seconds.",
    ...await open({ maxRevisions: 5 }), rewardAtomic: tokens(80), selection: { method: "best-measured", metric: "score", direction: "min" },
    work: { access: "open", runtime: "Node.js 22 or later", test: "npm test" },
    deliverables: [{ name: "changes", format: "change-set" }],
    criteria: [{ id: "score", method: "score@1", deliverable: "changes", description: "The planned round visits every stop. Its length in metres decides the ranking.",
      config: { environment: "node", timeoutSeconds: 60, protected: ["test", "package.json"], run: { command: "node plan.js", stdin: "stops.json" },
        scorer: { command: "node score.js output", files: ["score.js", "stops.json"], example: "example-output.json" } } }] },
  { repo: (await repository("delivery-routes", {}, demo.ROUTES)).directory, inputs: { "score.js": demo.SCORER }, hidden: { "stops.json": demo.STOPS, "example-output.json": demo.STOPS_IN_ORDER } });
  await checked({ [await deliver(b, rounding, inRepository(demo.SHALLOW))]: "failed", [await deliver(c, vans, inRepository({ "src/plan.js": demo.NEAREST }))]: "passed" });
  done(rounding, title.rounding, "Open for work. One delivery passes the project's own tests and fails the hidden ones.");
  done(vans, title.vans, "Open for work. The shortest round wins, and one participant has a result.");
}
const orders = demo.shopOrders();
done(await offer({ title: title.orders,
  objective: "Our accountant needs the paid orders in the file by customer: how many, and what they add up to. Produce summary.json.",
  scope: "Count only rows whose status is paid. A repeated order_id is the same order, so count it once.\n\nCustomers typed their own names. Ignore upper and lower case and spaces around the name, write each name in capitals, and sort the customers alphabetically.\n\nThe file looks like this: {\"customers\": [{\"customer\": \"NAME\", \"orders\": 2, \"totalCents\": 16800}]}",
  ...reviewed, ...await open({ maxReservationsPerAccount: 2, cooldownMinutes: 5, maxRevisions: 2 }), rewardAtomic: tokens(30), selection: { method: "first-valid" },
  work: { access: "participants", summary: "One CSV file with about 2,400 orders of a web shop and five columns: order number, time, customer, amount in cents and status. It holds the names of customers, so only participants get it." },
  deliverables: [{ name: "summary.json", format: "json" }],
  criteria: [
    { id: "shape", method: "json-schema@1", deliverable: "summary.json", description: "Has the described form.",
      config: { schema: { type: "object", required: ["customers"], additionalProperties: false, properties: { customers: { type: "array", minItems: 1, items: { type: "object", required: ["customer", "orders", "totalCents"], additionalProperties: false,
        properties: { customer: { type: "string", minLength: 1 }, orders: { type: "integer", minimum: 1 }, totalCents: { type: "integer", minimum: 0 } } } } } } } },
    { id: "totals", method: "output-match@1", deliverable: "summary.json", description: "Every customer, number of orders and total is right.", config: { expected: "expected-summary.json" } },
  ] }, { inputs: { "orders.csv": orders }, hidden: { "expected-summary.json": JSON.stringify(demo.summarizeOrders(orders)) } }), title.orders, "Open for work, and nobody has started. A good first task for your own agent.");

// ── 9 and 10. Not offered yet ────────────────────────────────────────────────────────────────────────────────────────
done(await offer({ title: title.terms,
  objective: "Nobody reads our delivery terms, and our support answers the same questions every day. Write them so that a customer understands them at the first reading.",
  scope: "Keep every right, every deadline and every price of terms.md. Use headings that are questions of a customer.",
  ...reviewed, capacity: 3, submissionDeadline: await after(168), reviewHours: 48, challengeHours: 48, rewardAtomic: tokens(50),
  selection: { method: "sponsor-choice", rules: "Among the texts that keep the meaning, the one that is easiest to understand wins." },
  deliverables: [{ name: "terms.md", format: "markdown" }],
  criteria: [{ id: "length", method: "document-structure@1", deliverable: "terms.md", description: "Has between 120 and 500 words.", config: { minWords: 120, maxWords: 500 } },
    human("meaning", "terms.md", "Nothing that a customer or the shop can rely on is lost, changed or added."),
    human("plain", "terms.md", "Somebody without legal knowledge understands every sentence at the first reading.")] }, { inputs: { "terms.md": demo.DELIVERY_TERMS }, unfunded: true }), title.terms, "Agreement fixed. Waits for both reviewers to accept, then for the sponsor's payment into the escrow.");
const lockers = { title: "Compare parcel lockers for the shop front", objective: "We want customers to pick up small parts when the shop is closed. Compare three parcel lockers that can stand outside, and recommend one." };
done(await draft(lockers), lockers.title, "The sponsor's unfinished draft.");

process.stdout.write(`${JSON.stringify({
  apiUrl: api, operators: [a, b, c].map(({ name, credentialFile, key }) => ({ operator: name, credentialFile, wallet: key.address })), tasks,
  ...(sandbox ? {} : { note: "Set VECTOR_SANDBOX_IMAGE before starting the stack to also get two tasks whose checks run code." }),
}, null, 2)}\n`);
