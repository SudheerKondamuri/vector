import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";

const run = promisify(execFile);
const project = resolve("tests/support/ledger-project");

/** Two correct but different solutions of the same defect, which spans src/money.js and src/invoice.js. */
const SOLUTIONS = {
  first: {
    "src/money.js": text => text.replace("return Math.floor((cents * basisPoints) / 10_000);", "const exact = (cents * basisPoints) / 10_000;\n  return Math.sign(exact) * Math.round(Math.abs(exact));"),
    "src/invoice.js": text => text.replace("  let tax = 0;\n", "").replace("    const reduced = line - share(line, discount);\n    net += reduced;\n    tax += share(reduced, rateFor(country));\n", "    net += line - share(line, discount);\n").replace("  return {", "  const tax = share(net, rateFor(country));\n  return {"),
  },
  second: {
    "src/rounding.js": () => "/** Rounds half away from zero. */\nexport const nearest = value => Math.sign(value) * Math.round(Math.abs(value));\n",
    "src/money.js": text => `import { nearest } from "./rounding.js";\n\n${text.replace("Math.floor(", "nearest(")}`,
    "src/invoice.js": text => text.replace("  let tax = 0;\n", "").replace("    tax += share(reduced, rateFor(country));\n", "").replace("  return {", "  const tax = share(net, rateFor(country));\n  return {"),
  },
};
const TESTS = `import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/index.js";

test("rounds the tax once for the whole invoice", () => {
  assert.equal(total({ country: "DE", lines: [{ quantity: 1, price: 3 }, { quantity: 1, price: 3 }, { quantity: 1, price: 3 }] }).tax, 2);
});

test("a credit note cancels its invoice", () => {
  const [invoice, credit] = [1, -1].map(quantity => total({ country: "FR", lines: [{ quantity, price: 1998 }] }));
  assert.equal(invoice.gross + credit.gross, 0);
});
`;
const NOTES = "# Notes\n\n## Cause\n\nTax was calculated for each line and always rounded down, so small lines lost their tax and credit notes did not cancel.\n\n## Solution\n\nAmounts round half away from zero, and tax is calculated once from the net total.\n";

async function solve(directory, solution) {
  for (const [path, change] of Object.entries(SOLUTIONS[solution])) {
    const before = await readFile(join(directory, path), "utf8").catch(() => "");
    const after = change(before);
    assert.notEqual(after, before, `the ${solution} solution changes ${path}`);
    await writeFile(join(directory, path), after);
  }
  await writeFile(join(directory, "test/rounding.test.js"), TESTS);
}
const tests = directory => run(process.execPath, ["--test"], { cwd: directory, env: { PATH: process.env.PATH } });

/**
 * Repository work from end to end, on the disposable stack: a sponsor offers a multi-file project in the browser, one
 * participant works through the browser and one through the CLI, and the sponsor reads, compares and integrates the result.
 * The participants are scripted; their solutions are real and run against the project's tests.
 */
export async function verifyWork({ origin, accounts, chain, scratch, title = "Fix tax rounding on invoices" }) {
  const output = resolve(process.env.VECTOR_COMPETITIVE_SCREENSHOTS || `${scratch}/screenshots`);
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch();
  const contexts = [];
  const errors = [];
  const [sponsor, primary, backup, a, b] = accounts;
  async function open(account, viewport = { width: 1440, height: 1000 }) {
    const context = await browser.newContext({ viewport, baseURL: origin, acceptDownloads: true, timezoneId: "UTC" });
    contexts.push(context);
    await context.addCookies([{ name: "vector_pilot_session", value: account.session, url: origin }]);
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    return page;
  }
  const api = async (account, method, path, body, headers = {}) => {
    const response = await fetch(`${origin}/api/${path}`, { method, headers: { cookie: `vector_pilot_session=${account.session}`, origin, ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body && JSON.stringify(body) });
    const result = await response.json();
    assert.ok(response.ok, `${method} ${path}: ${JSON.stringify(result)}`);
    return result;
  };
  const shot = async (page, name, fullPage = true) => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name} overflows`);
    if (fullPage) await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: `${output}/${name}.png`, fullPage, animations: "disabled" });
  };
  const place = join(scratch, "work-demonstration");
  await rm(place, { recursive: true, force: true });
  await mkdir(place);
  try {
    // ── The sponsor describes the work and attaches the project ──────────────────────────────────────────────────────
    const compose = await open(sponsor);
    await compose.goto("/workspace?view=compose");
    await compose.getByRole("button", { name: /Change to a code repository/ }).click();
    await compose.getByLabel("Task title").fill(title);
    await compose.getByLabel("Objective").fill("Invoices with several small lines show too little tax, and credit notes do not cancel their invoice exactly.\n\nExample: three lines of 0.03 in Germany give 0.00 tax. The correct tax is 0.02.");
    await compose.getByLabel(/Scope/).fill("Change src/ and add tests. Follow docs/rounding.md. Keep the exported functions and their arguments. Do not add dependencies.");
    await compose.getByRole("button", { name: /Next: Materials/ }).click();
    await compose.getByRole("button", { name: "Folder on this computer" }).click();
    const upload = join(place, "ledger-tools");
    await cp(project, upload, { recursive: true });
    await compose.getByLabel("Repository folder").setInputFiles(upload);
    await compose.getByRole("button", { name: "Remove ledger-tools" }).waitFor();
    await compose.getByText("What participants will see").click();
    await compose.getByRole("button", { name: /README\.md/ }).waitFor();
    await compose.getByLabel("Environment").fill("Node.js 22 or later");
    await compose.getByLabel("Test commands").fill("npm test");
    await shot(compose, "compose-materials");
    await compose.getByRole("button", { name: /Next: Deliverables & checks/ }).click();
    await shot(compose, "compose-deliverables");
    await compose.getByRole("button", { name: /Next: Selection & schedule/ }).click();
    await compose.getByLabel("Submission deadline").fill(new Date(Number((await chain.getBlock()).timestamp) * 1000 + 86_400_000).toISOString().slice(0, 16));
    await compose.getByLabel("Reservation length (minutes)").fill("240");
    await compose.getByRole("button", { name: /Next: Reviewers, reward & commit/ }).click();
    await compose.getByLabel(/Reward amount/).fill("40");
    await compose.getByLabel("Primary independent reviewer").selectOption(primary.id);
    await compose.getByLabel("Backup independent reviewer").selectOption(backup.id);
    await compose.getByRole("button", { name: "Commit immutable agreement" }).click();
    await compose.getByRole("heading", { name: "Commitment & escrow funding" }).waitFor();
    const { id } = (await api(sponsor, "GET", "marketplace/v2/tasks")).tasks.find(item => item.title === title);
    const { task } = await api(sponsor, "GET", `marketplace/v2/tasks/${id}`);
    for (const reviewer of [primary, backup]) await api(reviewer, "POST", `marketplace/v2/appointments/${id}`, { manifestHash: task.manifestHash });
    const plan = await api(sponsor, "POST", `marketplace/v2/tasks/${id}/funding`, {});
    for (const step of [plan.approval, plan.funding].filter(Boolean)) await chain.waitForTransactionReceipt({ hash: await sponsor.client.sendTransaction({ to: step.to, data: step.data }) });
    for (let attempt = 0; ; attempt++) {
      await chain.request({ method: "evm_mine" });
      if ((await api(a, "GET", "marketplace/v2/discovery")).tasks.some(item => item.id === id)) break;
      assert.ok(attempt < 40, "the funded task is listed");
      await new Promise(done => setTimeout(done, 1000));
    }

    // ── A participant understands the task and works in the browser ──────────────────────────────────────────────────
    const work = await open(a);
    await work.goto("/explore");
    await work.getByRole("link", { name: title }).waitFor();
    await shot(work, "explore");
    await work.getByRole("link", { name: title }).click();
    await work.getByRole("heading", { name: "What you start from" }).waitFor();
    await work.getByRole("region", { name: "File content" }).getByText("Invoice arithmetic for the billing service").waitFor();
    await shot(work, "task");
    for (const [width, height] of [[820, 1180], [390, 844]]) {
      await work.setViewportSize({ width, height });
      await shot(work, `task-page-${width}`);
    }
    await work.setViewportSize({ width: 1440, height: 1000 });
    await work.getByRole("button", { name: /^money\.js/ }).click();
    await work.getByText("return Math.floor").waitFor();
    await work.getByRole("button", { name: "Reserve slot" }).click();
    await work.getByText("Slot reserved", { exact: true }).waitFor();
    const [download] = await Promise.all([work.waitForEvent("download"), work.getByRole("link", { name: "Download repository" }).click()]);
    const mine = join(place, "browser", "ledger-tools");
    await mkdir(mine, { recursive: true });
    await run("tar", ["-xf", await download.path(), "-C", mine]);
    await solve(mine, "first");
    await tests(mine);
    await work.getByRole("button", { name: "Submit your work" }).click();
    await work.getByLabel("changes", { exact: true }).setInputFiles(mine);
    await work.getByText("3 files changed:").waitFor();
    await work.getByLabel("notes.md content").fill(NOTES);
    await shot(work, "deliver", false);
    await work.getByRole("button", { name: "Submit work", exact: true }).click();
    await work.waitForURL(/view=task/);

    // ── Another participant uses the CLI ─────────────────────────────────────────────────────────────────────────────
    const { token } = await api(b, "POST", "pilot/auth/api-tokens", { name: "Work demonstration", scopes: ["tasks:read", "reservations:write", "submissions:read", "submissions:write"], expiresInDays: 1 });
    const cli = async (...args) => JSON.parse((await run(process.execPath, ["cli/vector.ts", ...args], { env: { PATH: process.env.PATH, HOME: place, VECTOR_TOKEN: token, VECTOR_API_URL: `${origin}/api/marketplace/v2` } })).stdout);
    const theirs = join(place, "cli");
    await cli("work", "start", id, "--accept", task.manifestHash, "--output", theirs);
    await solve(join(theirs, "repo"), "second");
    await tests(join(theirs, "repo"));
    await writeFile(join(theirs, "deliverables/notes.md"), NOTES);
    assert.equal((await cli("work", "check", theirs)).ready, true);
    const other = (await cli("work", "submit", theirs)).submission.id;

    // ── The sponsor reads, compares and takes the work home ──────────────────────────────────────────────────────────
    const review = await open(sponsor);
    await review.goto(`/workspace?view=task&task=${id}`);
    await review.getByRole("heading", { name: "Delivered work" }).waitFor();
    await review.getByRole("region", { name: /Changes to/ }).waitFor();
    await shot(review, "delivered");
    const { submissions } = await api(sponsor, "GET", `marketplace/v2/tasks/${id}/submissions`);
    const first = submissions.find(item => item.id !== other).id;
    await review.getByRole("button", { name: new RegExp(first.slice(0, 8)) }).click();
    await review.getByLabel("Compare with").selectOption(other);
    await review.getByRole("navigation", { name: "Files that differ" }).getByRole("button", { name: /rounding\.js/ }).click();
    await review.getByText("Rounds half away from zero.").waitFor();
    await shot(review, "compare", false);
    await review.getByLabel("Compare with").selectOption("");
    await review.getByRole("navigation", { name: "Changed files" }).waitFor();
    const [changes] = await Promise.all([review.waitForEvent("download"), review.getByRole("link", { name: "Download changes" }).click()]);
    const archive = join(place, "changes.tar");
    await changes.saveAs(archive);
    const home = join(place, "sponsor");
    await cp(project, home, { recursive: true });
    const git = (...args) => run("git", ["-C", home, "-c", "user.name=Sponsor", "-c", "user.email=sponsor@localhost", "-c", "commit.gpgsign=false", ...args]);
    await git("init", "-q", "-b", "main");
    await git("config", "user.name", "Sponsor");
    await git("config", "user.email", "sponsor@localhost");
    await git("add", "-A");
    await git("commit", "-qm", "Original");
    const { artifacts } = await api(sponsor, "GET", `marketplace/v2/submissions/${first}`);
    const { resultTree } = artifacts.find(item => item.name === "changes").change;
    const applied = await cli("work", "apply", archive, "--repo", home, "--tree", resultTree);
    await git("merge", "-q", "--ff-only", applied.branch);
    await tests(home);
    assert.match((await git("ls-files", "--stage", "bin/invoice.js")).stdout, /^100755 /, "the sponsor's executable flag stays");
    assert.equal(await readFile(join(home, "src/money.js"), "utf8"), await readFile(join(mine, "src/money.js"), "utf8"));
    for (const [width, height] of [[820, 1180], [390, 844]]) {
      await review.setViewportSize({ width, height });
      await shot(review, `delivered-${width}`);
    }
    assert.deepEqual(errors, []);
    process.stdout.write(`Repository work verified: folder upload, file browsing, browser and CLI delivery of ${applied.files} and more changed files, comparison, and integration into the sponsor's repository with passing tests. Screenshots ${output}.\n`);
    return { id, first, other };
  } catch (error) {
    if (errors.length) process.stderr.write(`Page errors: ${errors.join(" | ").slice(0, 1200)}\n`);
    let index = 0;
    for (const context of contexts) for (const page of context.pages()) await page.screenshot({ path: `${output}/work-failure-${++index}.png`, fullPage: true }).catch(() => undefined);
    throw error;
  } finally {
    for (const context of contexts) await context.close();
    await browser.close();
  }
}
