import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { connectWallet } from "./fixture-wallet.mjs";
import { HIDDEN_INVOICE, HIDDEN_TEST, HIDDEN_TOTALS, LEDGER, SHALLOW, SOLUTIONS, TESTS } from "./demo-content.mjs";
import { picture, privateFields, watchPage } from "./page-watch.mjs";
import { chromium } from "@playwright/test";
import pg from "pg";

const run = promisify(execFile);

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

/** Browser, API and screenshot helpers shared by the journeys. `body` gets them; every page is closed afterwards. */
export async function stage({ origin, scratch, chain, accounts, password }, name, body) {
  const output = resolve(process.env.VECTOR_COMPETITIVE_SCREENSHOTS || `${scratch}/screenshots`);
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch();
  const contexts = [];
  const errors = [];
  const [sponsor, primary, backup, a, b, c] = accounts;
  async function open(account, viewport = { width: 1440, height: 1000 }, wallet = false, options = {}) {
    const context = await browser.newContext({ viewport, baseURL: origin, acceptDownloads: true, timezoneId: "UTC", ...options });
    contexts.push(context);
    // Without an account: somebody who has not signed in.
    if (account) await context.addCookies([{ name: "vector_pilot_session", value: account.session, url: origin }]);
    const page = await context.newPage();
    watchPage(page, errors);
    if (wallet) await connectWallet(page, account, chain);
    return page;
  }
  const api = async (account, method, path, body, headers = {}) => {
    const response = await fetch(`${origin}/api/${path}`, { method, headers: { cookie: `vector_pilot_session=${account.session}`, origin, ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body && JSON.stringify(body) });
    const result = await response.json();
    assert.ok(response.ok, `${method} ${path}: ${JSON.stringify(result)}`);
    return result;
  };
  const shot = (page, name, fullPage = true) => picture(page, `${output}/${name}.png`, fullPage);
  /** Follows an item of the Workspace's list of what to do, and shows the list at every size first if it has a `name`. */
  const follow = async (page, title, label, name) => {
    await page.goto("/workspace");
    const list = page.getByRole("region", { name: /waiting for you$/i });
    const link = list.getByRole("link").filter({ hasText: title }).filter({ hasText: label });
    // What nobody waits for, such as contesting a result, is folded away.
    await link.or(list.getByText(/^Also possible/)).first().waitFor();
    if (!await link.count()) await list.getByText(/^Also possible/).click();
    await link.waitFor();
    if (name) {
      for (const [width, height] of [[1440, 1000], [820, 1180], [390, 844]]) {
        await page.setViewportSize({ width, height });
        await shot(page, `${name}-${width}`);
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
    }
    await link.click();
    await list.waitFor({ state: "detached" });
  };
  /** Finishes the last two steps of the composer, commits in the browser, and funds from the sponsor's wallet. */
  async function commitAndFund(compose, title, reward, time = "240", reviewed = true) {
    await compose.getByLabel("Submission deadline").fill(new Date(Number((await chain.getBlock()).timestamp) * 1000 + 86_400_000).toISOString().slice(0, 16));
    if (time) await compose.getByLabel("Time to submit", { exact: true }).fill(time);
    await compose.getByRole("button", { name: /Next: Reward and reviewers/ }).click();
    await compose.getByLabel(/Reward amount/).fill(reward);
    if (reviewed) {
      // Where automatic checks decide everything, reviewers are a choice; otherwise the fields are simply there.
      const choice = compose.getByLabel("Two reviewers");
      if (await choice.count()) await choice.check();
      await compose.getByLabel("First reviewer").selectOption(primary.id);
      await compose.getByLabel("Second reviewer, if the first does not act").selectOption(backup.id);
    }
    await compose.getByRole("button", { name: "Commit the agreement" }).click();
    await compose.getByRole("heading", { name: "Open the task" }).waitFor();
    const { id } = (await api(sponsor, "GET", "marketplace/v2/tasks")).tasks.find(item => item.title === title);
    const { task } = await api(sponsor, "GET", `marketplace/v2/tasks/${id}`);
    if (reviewed) for (const reviewer of [primary, backup]) await api(reviewer, "POST", `marketplace/v2/appointments/${id}`, { manifestHash: task.manifestHash });
    const plan = await api(sponsor, "POST", `marketplace/v2/tasks/${id}/funding`, {});
    for (const step of [plan.approval, plan.funding].filter(Boolean)) await chain.waitForTransactionReceipt({ hash: await sponsor.client.sendTransaction({ to: step.to, data: step.data }) });
    for (let attempt = 0; ; attempt++) {
      await chain.request({ method: "evm_mine" });
      if ((await api(a, "GET", "marketplace/v2/discovery")).tasks.some(item => item.id === id)) break;
      assert.ok(attempt < 40, "the funded task is listed");
      await new Promise(done => setTimeout(done, 1000));
    }
    return { id, task };
  }
  /** How the workbench names the participant behind a submission: numbered by their first submission. */
  const participant = async (viewer, id, submission) => {
    const { candidates, revisions } = await api(viewer, "GET", `marketplace/v2/reviews/${id}`);
    const started = item => Date.parse(revisions[item.id]?.[0]?.createdAt ?? item.at);
    return new RegExp(`^Participant ${candidates.sort((x, y) => started(x) - started(y)).findIndex(item => item.id === submission) + 1}\\b`);
  };
  const place = join(scratch, name);
  await rm(place, { recursive: true, force: true });
  await mkdir(place);
  /** The installed CLI with a credential of `account`. A failing command returns its output too. */
  const cliFor = async account => {
    const { token } = await api(account, "POST", "pilot/auth/api-tokens", { name, scopes: ["tasks:read", "reservations:write", "submissions:read", "submissions:write"], expiresInDays: 1 });
    return async (...args) => {
      const { stdout, stderr } = await run(process.execPath, ["cli/vector.ts", ...args], { env: { PATH: process.env.PATH, HOME: place, VECTOR_TOKEN: token, VECTOR_API_URL: `${origin}/api/marketplace/v2` } }).catch(error => error);
      assert.ok(stdout, stderr);
      return JSON.parse(stdout);
    };
  };
  try {
    for (const account of accounts.slice(0, 6)) {
      if ((await api(account, "GET", "marketplace/v2/wallet")).address) continue;
      const { message } = await api(account, "POST", "marketplace/v2/wallet/challenge", { address: account.key.address });
      await api(account, "POST", "marketplace/v2/wallet/link", { signature: await account.key.signMessage({ message }) });
    }
    const result = await body({ output, place, open, api, shot, follow, participant, commitAndFund, cliFor, sponsor, primary, backup, a, b, c, password });
    assert.deepEqual(errors, []);
    return result;
  } catch (error) {
    if (errors.length) process.stderr.write(`Page errors: ${errors.join(" | ").slice(0, 1200)}\n`);
    let index = 0;
    for (const context of contexts) for (const page of context.pages()) {
      await page.screenshot({ path: `${output}/${name}-failure-${++index}.png`, fullPage: true, mask: privateFields(page), timeout: 10_000 }).catch(failure => process.stderr.write(`Page ${index} at ${new URL(page.url()).pathname} could not be pictured: ${failure.message.split("\n")[0]}\n`));
    }
    throw error;
  } finally {
    for (const context of contexts) await context.close();
    await browser.close();
  }
}

/**
 * Repository work from end to end, on the disposable stack: a sponsor offers a multi-file project in the browser, one
 * participant works through the browser and one through the CLI, and the sponsor reads, compares and integrates the result.
 * The participants are scripted; their solutions are real and run against the project's tests.
 */
export async function verifyWork({ title = "Fix tax rounding on invoices", ...context }) {
  return stage(context, "work-demonstration", async ({ output, place, open, api, shot, participant, commitAndFund, cliFor, sponsor, a, b, password }) => {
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
    await cp(LEDGER, upload, { recursive: true });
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
    const { id, task } = await commitAndFund(compose, title, "40");

    // ── Somebody without an account reads the task and signs in from it ─────────────────────────────────────────────
    // Visitors see what the worker has recorded about the chain.
    await context.pass();
    const visitor = await open(null);
    await visitor.goto("/");
    await visitor.getByRole("heading", { level: 1 }).waitFor();
    await visitor.screenshot({ path: `${output}/landing.png` });
    await visitor.goto("/explore");
    await visitor.getByRole("link", { name: title }).waitFor();
    await shot(visitor, "visitor-explore");
    await visitor.getByRole("link", { name: title }).click();
    await visitor.getByText("Sign in to open the files.").waitFor();
    for (const [width, height] of [[1440, 1000], [820, 1180], [390, 844]]) {
      await visitor.setViewportSize({ width, height });
      await shot(visitor, `visitor-task-${width}`);
    }
    await visitor.setViewportSize({ width: 1440, height: 1000 });
    await visitor.getByRole("link", { name: "Developers", exact: true }).first().click();
    await visitor.getByRole("heading", { name: "Developers", exact: true }).waitFor();
    for (const [width, height] of [[1440, 1000], [820, 1180], [390, 844]]) {
      await visitor.setViewportSize({ width, height });
      await shot(visitor, `visitor-developers-${width}`);
    }
    await visitor.setViewportSize({ width: 1440, height: 1000 });
    await visitor.getByRole("button", { name: "Codex", exact: true }).click();
    await visitor.getByText("codex mcp add vector", { exact: false }).waitFor();
    await visitor.getByRole("button", { name: "REST API", exact: true }).click();
    await visitor.getByRole("cell", { name: "GET /inbox" }).waitFor();
    await shot(visitor, "visitor-developers-api");
    await visitor.getByRole("button", { name: "Repeat the checks" }).click();
    await shot(visitor, "visitor-developers-replay");
    await visitor.goBack();
    await visitor.getByRole("button", { name: "Sign in to take part" }).click();
    await visitor.getByRole("button", { name: "Keep reading without an account" }).waitFor();
    await shot(visitor, "visitor-sign-in");
    await visitor.getByLabel("Email").fill(a.email);
    await visitor.getByLabel("Password", { exact: true }).fill(password);
    await visitor.getByRole("button", { name: "Sign in", exact: true }).click();
    await visitor.getByRole("heading", { name: title }).waitFor();
    await visitor.getByRole("button", { name: "Reserve slot" }).waitFor();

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
    const cli = await cliFor(b);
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
    await review.getByRole("button", { name: await participant(sponsor, id, first) }).click();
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
    await cp(LEDGER, home, { recursive: true });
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
    process.stdout.write(`Repository work verified: folder upload, file browsing, browser and CLI delivery of ${applied.files} and more changed files, comparison, and integration into the sponsor's repository with passing tests. Screenshots ${output}.\n`);
    return { id, first, other };
  });
}

/**
 * A task that decides itself: the sponsor sets up commands, protected paths, a hidden test and a compared output in the
 * browser. One participant submits a plausible but wrong fix, one a right fix that was checked locally first.
 */
export async function verifyChecks({ title = "Make invoice totals follow the rounding rules", ...context }) {
  return stage(context, "checks-demonstration", async ({ output, place, open, api, shot, follow, participant, commitAndFund, cliFor, sponsor, a, b }) => {
    const compose = await open(sponsor);
    await compose.goto("/workspace?view=compose");
    await compose.getByRole("button", { name: /Code change checked by your tests/ }).click();
    await compose.getByLabel("Task title").fill(title);
    await compose.getByLabel("Objective").fill("Invoices with several small lines show too little tax, and credit notes do not cancel their invoice exactly. docs/rounding.md has the rules.");
    await compose.getByLabel(/Scope/).fill("Change src/ only. Keep the exported functions and their arguments.");
    await compose.getByRole("button", { name: /Next: Materials/ }).click();
    await compose.getByRole("button", { name: "Folder on this computer" }).click();
    const upload = join(place, "ledger-tools");
    await cp(LEDGER, upload, { recursive: true });
    await compose.getByLabel("Repository folder").setInputFiles(upload);
    await compose.getByRole("button", { name: "Remove ledger-tools" }).waitFor();
    for (const [name, content] of [["hidden.test.js", HIDDEN_TEST], ["invoice.json", HIDDEN_INVOICE], ["totals.txt", HIDDEN_TOTALS]]) {
      await compose.getByLabel(/Hide the next file from participants/).check();
      await compose.getByLabel("Attach input file").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(content) });
      await compose.getByRole("button", { name: `Remove ${name}` }).waitFor();
    }
    await compose.getByRole("button", { name: /Next: Deliverables & checks/ }).click();
    await compose.getByRole("button", { name: "Add a test file" }).click();
    await compose.getByLabel("File", { exact: true }).selectOption("hidden.test.js");
    await compose.getByLabel("Path in the repository").fill("test/hidden.test.js");
    await compose.getByRole("button", { name: "Add criterion" }).click();
    await compose.getByLabel("Criterion ID").nth(1).fill("invoice");
    await compose.getByLabel("Description", { exact: true }).nth(1).fill("The command line tool prints the right totals for an invoice you have not seen.");
    await compose.getByLabel("Verification method").nth(1).selectOption("program-output@1");
    await compose.getByLabel("Command", { exact: true }).fill("node bin/invoice.js");
    await compose.getByLabel("Standard input").selectOption("invoice.json");
    await compose.getByLabel("Expected output").selectOption("totals.txt");
    await compose.getByLabel("Compare as").selectOption("text");
    // Commitment waits for the setup check. A wrong program name is found here, not by the participants.
    const commands = compose.getByLabel("Commands", { exact: true });
    const intended = await commands.inputValue();
    await commands.fill("jest --ci");
    await compose.getByRole("button", { name: "Run setup check" }).click();
    await compose.getByText("no program called jest").waitFor({ timeout: 90_000 });
    await shot(compose, "compose-setup-problem");
    await commands.fill(intended);
    await compose.getByRole("button", { name: "Run again" }).or(compose.getByRole("button", { name: "Run setup check" })).click();
    await compose.getByText("no program called jest").waitFor({ state: "detached" });
    await compose.getByText(/^The checks work/).waitFor({ timeout: 90_000 });
    assert.equal(await compose.getByText(/^Fails on the original repository/).count(), 2);
    await shot(compose, "compose-checks");
    for (const [width, height] of [[820, 1180], [390, 844]]) {
      await compose.setViewportSize({ width, height });
      await shot(compose, `compose-checks-${width}`);
    }
    await compose.setViewportSize({ width: 1440, height: 1000 });
    await compose.getByRole("button", { name: /Next: Selection & schedule/ }).click();
    await compose.getByLabel("Submissions per participant").fill("2");
    const { id, task } = await commitAndFund(compose, title, "55");

    const reader = await open(a);
    await reader.goto(`/explore?task=${id}`);
    await reader.getByRole("heading", { name: "How it is checked" }).waitFor();
    await reader.getByText("Do not change").waitFor();
    assert.equal(await reader.getByText("The original repository fails this.").count(), 2);
    await shot(reader, "task-checks");
    await reader.setViewportSize({ width: 390, height: 844 });
    await shot(reader, "task-checks-390");

    const edit = async (directory, solution) => { for (const [path, change] of Object.entries(solution)) await writeFile(join(directory, path), change(await readFile(join(directory, path), "utf8").catch(() => ""))); };
    const [guess, careful] = [await cliFor(a), await cliFor(b)];
    const [wrong, right] = [join(place, "wrong"), join(place, "right")];
    await guess("work", "start", id, "--accept", task.manifestHash, "--output", wrong);
    await edit(join(wrong, "repo"), SHALLOW);
    const early = (await guess("work", "submit", wrong)).submission.id;
    await careful("work", "start", id, "--accept", task.manifestHash, "--output", right);
    await edit(join(right, "repo"), SOLUTIONS.second);
    // Both criteria use hidden files here, so a local run says which parts it cannot check.
    const local = await careful("work", "check", right, "--run");
    assert.deepEqual([local.ready, local.ran.notChecked.map(item => item.criterion)], [true, ["tests", "invoice"]]);
    const late = (await careful("work", "submit", right)).submission.id;
    const settled = async submission => {
      for (let attempt = 0; attempt < 90; attempt++) {
        const evidence = await api(sponsor, "GET", `marketplace/v2/submissions/${submission}/evidence`);
        if (evidence.job.status === "complete") return evidence;
        assert.notEqual(evidence.job.status, "unresolved", JSON.stringify(evidence.verification));
        await new Promise(done => setTimeout(done, 1000));
      }
      throw new Error("The checks did not finish.");
    };
    const outcomes = async submission => (await settled(submission)).receipts[0].results.map(item => [item.criterion, item.status]);
    assert.deepEqual(await outcomes(early), [["tests", "failed"], ["invoice", "failed"]]);
    assert.deepEqual(await outcomes(late), [["tests", "passed"], ["invoice", "passed"]]);
    const seen = JSON.stringify(await api(a, "GET", `marketplace/v2/submissions/${early}/evidence`));
    assert.ok(!/hidden\.test\.js:|price: 4|0\.11/.test(seen), "the participant learns the result, not the hidden material");

    const review = await open(sponsor);
    await review.goto(`/workspace?view=task&task=${id}`);
    await review.getByRole("button", { name: await participant(sponsor, id, early) }).click();
    await review.getByText(/hidden from the participant/).first().waitFor();
    await shot(review, "check-results");
    await review.setViewportSize({ width: 390, height: 844 });
    await shot(review, "check-results-390");
    await review.setViewportSize({ width: 1440, height: 1000 });

    // ── The sponsor explains, and the participant tries again ──────────────────────────────────────────────────────
    await review.getByRole("button", { name: "Request changes" }).click();
    await review.getByLabel("What should this participant change?").fill("The tax is still rounded line by line. docs/rounding.md asks for one rounding per rate.");
    await review.getByRole("checkbox", { name: /right totals for an invoice/ }).check();
    await shot(review, "request-changes", false);
    await review.getByRole("button", { name: "Send request" }).click();
    await review.getByText("Changes requested", { exact: true }).waitFor();

    await reader.setViewportSize({ width: 1440, height: 1000 });
    await follow(reader, title, "Make the requested changes");
    await reader.getByText("The sponsor asked you for changes").waitFor();
    await reader.getByText("one rounding per rate").waitFor();
    await shot(reader, "changes-requested", false);
    await reader.getByRole("link", { name: "Submit again" }).click();
    await reader.getByText("Submission 1 of up to 2 sent").waitFor();
    await reader.getByRole("button", { name: "Submit again" }).click();
    await edit(join(wrong, "repo"), SOLUTIONS.second);
    await reader.getByLabel("changes", { exact: true }).setInputFiles(join(wrong, "repo"));
    await reader.getByText(/files? changed:/).waitFor();
    await shot(reader, "submit-again", false);
    await reader.getByRole("button", { name: "Replace submission 1" }).click();
    await reader.waitForURL(/view=task/);
    const { submissions } = await api(sponsor, "GET", `marketplace/v2/tasks/${id}/submissions`);
    const again = submissions.find(item => item.revision === 2).id;
    assert.deepEqual(submissions.map(item => item.id), [late, again], "the replaced submission is no longer an entry, and the new one comes later");
    assert.deepEqual(await outcomes(again), [["tests", "passed"], ["invoice", "passed"]]);
    await review.reload();
    await review.getByRole("button", { name: await participant(sponsor, id, again) }).click();
    await review.getByRole("button", { name: "Submission 1", exact: true }).click();
    await review.getByText("This submission was replaced.").waitFor();
    await shot(review, "revisions", false);
    await review.setViewportSize({ width: 390, height: 844 });
    await shot(review, "revisions-390", false);
    process.stdout.write(`Automatic repository checks verified: set up in the browser, a plausible wrong fix refused by a hidden test and a compared output, a right fix accepted, and the wrong one replaced after the sponsor's request. Screenshots ${output}.\n`);
    return { id, early, late, again };
  });
}

/**
 * Work that one person does, chosen by the sponsor from proposals: written and answered in the browser, with time that
 * can be extended, and a report as the result.
 */
export async function verifyParticipation({ title = "Explain the March outage to our customers", ...context }) {
  return stage(context, "participation-demonstration", async ({ output, open, api, shot, follow, commitAndFund, sponsor, a, b }) => {
    const compose = await open(sponsor);
    await compose.goto("/workspace?view=compose");
    await compose.getByRole("button", { name: /Written report with your review/ }).click();
    await compose.getByLabel("Task title").fill(title);
    await compose.getByRole("button", { name: /Next: Materials/ }).click();
    await compose.getByLabel("Attach input file").setInputFiles({ name: "timeline.md", mimeType: "text/markdown", buffer: Buffer.from("# Timeline\n\n- 09:02 A certificate expires.\n- 09:10 Checkout fails for 12 % of requests.\n- 09:41 The certificate is replaced.\n") });
    await compose.getByRole("button", { name: "Remove timeline.md" }).waitFor();
    await compose.getByRole("button", { name: /Next: Deliverables & checks/ }).click();
    await compose.getByRole("button", { name: /Next: Selection & schedule/ }).click();
    await shot(compose, "compose-participation-open");
    await compose.getByRole("radio", { name: /chosen by you/ }).check();
    assert.equal(await compose.getByLabel("Who wins").count(), 0, "one participant at a time leaves nothing to rank");
    assert.equal(await compose.getByLabel("Unit of time to submit").inputValue(), "1440");
    await compose.getByLabel("Unit of time to submit").selectOption("hours");
    await compose.getByLabel("Can be extended to", { exact: true }).fill("12");
    await compose.getByLabel("Time to submit", { exact: true }).fill("3");
    await compose.getByLabel("Submissions per participant").fill("2");
    await shot(compose, "compose-participation");
    await compose.setViewportSize({ width: 390, height: 844 });
    await shot(compose, "compose-participation-390");
    await compose.setViewportSize({ width: 1440, height: 1000 });
    const { id, task } = await commitAndFund(compose, title, "35", null);
    assert.deepEqual([task.draft.capacity, task.draft.participation, task.draft.selection.method], [1, { mode: "assigned", reservationMinutes: 180, maxHoldMinutes: 720, maxRevisions: 2 }, "first-valid"]);

    // With one task to a page, all of them can still be reached. A page whose task has closed is passed over.
    const narrow = await open(b);
    const openTasks = (await (await narrow.request.get("/api/marketplace/v2/discovery?limit=50")).json()).tasks.map(item => item.id);
    assert.ok(openTasks.length > 1, "the repository task is still open");
    await narrow.route(/\/marketplace\/v2\/discovery\?/, route => {
      const url = new URL(route.request().url());
      url.searchParams.set("limit", "1");
      return route.continue({ url: url.href });
    });
    await narrow.goto("/explore");
    const rows = narrow.locator(".va-table tbody tr");
    for (let shown = 1; ; shown++) {
      await rows.nth(shown - 1).waitFor();
      assert.equal(await rows.count(), shown);
      if (shown === openTasks.length) break;
      await narrow.getByRole("button", { name: "Load more tasks" }).click();
    }
    await narrow.close();

    // ── Two people say how they would do it ─────────────────────────────────────────────────────────────────────────
    const propose = async (account, text) => {
      const page = await open(account);
      await page.goto("/explore");
      await page.getByLabel("Way to take part").selectOption("assigned");
      await page.getByRole("link", { name: title }).click();
      await page.getByLabel("How would you do this work?").fill(text);
      return page;
    };
    const first = await propose(a, "I have written public incident reports for a payment company.\n\nI would start with what customers saw, then explain the certificate in two sentences.");
    await shot(first, "propose");
    await first.setViewportSize({ width: 390, height: 844 });
    await shot(first, "propose-390");
    await first.setViewportSize({ width: 1440, height: 1000 });
    await first.getByRole("button", { name: "Send proposal" }).click();
    await first.getByText("Proposal sent", { exact: true }).waitFor();
    const second = await propose(b, "I would write it tomorrow.");
    await second.getByRole("button", { name: "Send proposal" }).click();
    await second.getByRole("button", { name: "Withdraw proposal" }).click();
    await second.getByLabel("How would you do this work?").fill("Short report within the hour, straight from the timeline.");
    await second.getByRole("button", { name: "Send proposal" }).click();
    await second.getByText("Proposal sent", { exact: true }).waitFor();
    assert.equal(await second.getByText(/public incident reports/).count(), 0, "proposals are private");

    // ── The sponsor chooses one ─────────────────────────────────────────────────────────────────────────────────────
    const manage = await open(sponsor);
    await follow(manage, title, "Choose from 2 proposals", "waiting-sponsor");
    await manage.getByRole("listitem").filter({ hasText: "public incident reports" }).waitFor();
    await shot(manage, "proposals");
    await manage.setViewportSize({ width: 390, height: 844 });
    await shot(manage, "proposals-390");
    await manage.setViewportSize({ width: 1440, height: 1000 });
    await manage.getByRole("listitem").filter({ hasText: "public incident reports" }).getByRole("button", { name: /^Choose/ }).click();
    await manage.getByText(/^Working until/).waitFor();
    const other = manage.getByRole("listitem").filter({ hasText: "within the hour" });
    assert.equal(await other.getByRole("button", { name: /^Choose/ }).count(), 0, "the task is taken");
    await other.getByRole("button", { name: "Decline", exact: true }).click();
    await other.getByLabel("Reason (optional)").fill("We want more explanation than the timeline gives.");
    await other.getByRole("button", { name: "Decline proposal" }).click();
    await other.getByText("Declined", { exact: true }).waitFor();
    await shot(manage, "proposals-answered");
    await second.reload();
    await second.getByText("We want more explanation").waitFor();

    // ── The chosen participant takes more time and submits ──────────────────────────────────────────────────────────
    await first.reload();
    await first.getByText("You have this task", { exact: true }).waitFor();
    await shot(first, "assigned");
    // Extending adds nothing in the first minute, so the page only says that it is possible.
    await first.getByText("you can take more time here later, up to 12 hours in total").waitFor();
    const start = (await api(a, "GET", `marketplace/v2/discovery/${id}`)).reservation;
    // Reservations follow the server's clock, so an hour of work is simulated in the disposable database.
    const database = new pg.Client({ connectionString: context.database });
    await database.connect();
    try {
      await database.query("BEGIN; SET LOCAL session_replication_role = replica");
      await database.query("UPDATE vector_competitive_reservations SET created_at = created_at - interval '1 hour', expires_at = expires_at - interval '1 hour' WHERE id = $1", [start.id]);
      await database.query("COMMIT");
    } finally { await database.end(); }
    await first.reload();
    await first.getByRole("button", { name: /^Take more time/ }).waitFor();
    await shot(first, "take-more-time", false);
    await first.getByRole("button", { name: /^Take more time/ }).click();
    await first.getByText("You have more time now.").waitFor();
    assert.ok(Date.parse((await api(a, "GET", `marketplace/v2/discovery/${id}`)).reservation.expiresAt) >= Date.parse(start.expiresAt), "the time counts from now again");
    await first.getByRole("button", { name: "Submit your work" }).click();
    await first.getByLabel("summary.md content").fill("# March outage\n\n## Summary\n\nFor 39 minutes, about one in eight checkouts failed.\n\n## Cause\n\nA certificate expired at 09:02 and nothing warned us beforehand.\n\n## Follow-up\n\nCertificates now renew automatically, and a warning comes 30 days before one ends.\n");
    await first.getByRole("button", { name: "Submit work", exact: true }).click();
    await first.waitForURL(/view=task/);
    // The address names the tab that the list opened, so a reload stays there.
    await manage.reload();
    await manage.getByText("Submitted", { exact: true }).waitFor();
    await manage.getByRole("tab", { name: /^Submissions/ }).click();
    await manage.getByRole("heading", { name: "Delivered work" }).waitFor();
    process.stdout.write(`One participant at a time verified: a task offered for proposals in the browser, two private proposals, one chosen and one declined with a reason, more time taken, and the report submitted. Screenshots ${output}.\n`);
    return { id };
  });
}

/**
 * The end of a competition judged by people, and the task that follows it: the sponsor decides each requirement next to the
 * work, compares, and chooses. A reviewer confirms, the winner is paid on the chain, and the accepted repository becomes the
 * start of a new task that another participant can work on. `done` is the task that verifyWork left open.
 */
export async function verifyFollowUp({ done, title = "Add discounts to the corrected invoices", ...context }) {
  const { chain, pass } = context;
  return stage(context, "follow-up-demonstration", async ({ output, place, open, api, shot, participant, commitAndFund, cliFor, sponsor, primary, b }) => {
    const { id, first, other } = done;
    const view = account => api(account, "GET", `marketplace/v2/reviews/${id}`);
    const advance = async at => {
      await chain.request({ method: "evm_setNextBlockTimestamp", params: [`0x${BigInt(Math.floor(Date.parse(at) / 1000) + 1).toString(16)}`] });
      for (let block = 0; block < 3; block++) await chain.request({ method: "evm_mine" });
    };
    const ends = async stage => (await view(sponsor)).schedule.find(item => item.stage === stage).endsAt;

    // ── Each requirement is decided next to the work ───────────────────────────────────────────────────────────────
    const review = await open(sponsor);
    await review.goto(`/workspace?view=task&task=${id}`);
    const decide = async (submission, requirement, meets, reason) => {
      const who = await participant(sponsor, id, submission);
      await review.getByRole("button", { name: who }).click();
      const form = review.locator("form").filter({ has: review.locator(`#reason-${requirement}`) });
      await form.getByRole("button", { name: meets ? "Meets it" : "Does not meet it", exact: true }).click();
      await form.getByLabel(/^Why\?/).fill(reason);
      if (submission === first && requirement === "behaviour") await shot(review, "decide-requirement", false);
      await form.getByRole("button", { name: "Record decision" }).click();
      await form.waitFor({ state: "detached" });
    };
    await decide(first, "behaviour", true, "Every example in docs/rounding.md gives the expected amount.");
    await decide(first, "scope", true, "Only src and test changed, and all tests pass.");
    await decide(other, "behaviour", true, "The amounts are right, and the new tests cover credit notes.");
    await decide(other, "scope", false, "It adds a new file for one function that money.js could hold.");
    await review.getByRole("tab", { name: "Review & disputes" }).click();
    const table = review.getByRole("region", { name: "Submissions by requirement" });
    await table.getByText("Meets every requirement").waitFor();
    await table.getByText("Fails a requirement").waitFor();
    await table.getByText("0 added", { exact: false }).or(table.getByText("1 added", { exact: false })).first().waitFor();
    await shot(review, "compare-submissions");
    for (const [width, height] of [[820, 1180], [390, 844]]) {
      await review.setViewportSize({ width, height });
      await shot(review, `compare-submissions-${width}`);
    }
    await review.setViewportSize({ width: 1440, height: 1000 });

    // ── The sponsor chooses, a reviewer confirms, and the winner is paid ────────────────────────────────────────────
    await advance(await ends("submission"));
    await review.reload();
    await review.getByRole("tab", { name: "Review & disputes" }).click();
    await review.getByLabel("Winner", { exact: true }).selectOption(first);
    await review.getByLabel("Why this submission").fill("It meets every requirement and is the smallest change.");
    await shot(review, "choose-winner");
    await review.getByRole("button", { name: "Record your choice" }).click();
    await review.getByRole("button", { name: "Record your choice" }).waitFor({ state: "detached" });
    await advance(await ends("challenge"));
    await pass();
    assert.equal((await fetch(`${context.origin}/api/marketplace/v2/tasks/${id}/follow-up`, { method: "POST", body: "{}", headers: { cookie: `vector_pilot_session=${sponsor.session}`, origin: context.origin, "content-type": "application/json" } })).status, 409, "work that is not paid starts nothing");
    const confirm = await open(primary, undefined, true);
    await confirm.goto(`/workspace?view=task&task=${id}`);
    await confirm.getByText(/The outcome is final/).waitFor();
    await confirm.getByText(/^Participant \d/).first().waitFor();
    await shot(confirm, "payment-reviewer-signs");
    await confirm.getByRole("button", { name: "Sign the payment as reviewer" }).click();
    await confirm.getByRole("button", { name: "Send the payment" }).click();
    await confirm.getByRole("heading", { name: "Paid", exact: true }).waitFor({ timeout: 60_000 });
    await shot(confirm, "payment-paid");
    assert.equal((await api(sponsor, "GET", `marketplace/v2/settlements/${id}`)).status, "paid");

    // ── The accepted repository starts the next task ────────────────────────────────────────────────────────────────
    await review.goto(`/workspace?view=task&task=${id}`);
    await review.getByText("You accepted and paid for this work").waitFor();
    await shot(review, "accepted-work", false);
    await review.goto("/workspace");
    await review.getByRole("tab", { name: "Accepted work" }).click();
    await review.getByRole("link", { name: "Download the complete repository of" }).first().waitFor();
    for (const [width, height] of [[1440, 1000], [820, 1180], [390, 844]]) {
      await review.setViewportSize({ width, height });
      await shot(review, `accepted-work-list-${width}`);
    }
    await review.setViewportSize({ width: 1440, height: 1000 });
    await review.getByRole("heading", { name: "Delivered to you" }).waitFor();
    await review.getByRole("link", { name: done.title ?? "Fix tax rounding on invoices", exact: true }).click();
    await review.getByRole("tab", { name: "Submissions", exact: false }).first().waitFor();
    await review.goto(`/workspace?view=task&task=${id}`);
    await review.getByRole("button", { name: "Start a follow-up task" }).click();
    await review.waitForURL(/view=compose&task=/);
    await review.getByLabel("Task title").fill(title);
    await review.getByLabel("Objective").fill("Customers with a contract pay less. Read the discount from the contract and take it off each line before tax.");
    await review.getByLabel(/Scope/).fill("Change src/ and add tests. Keep the rounding as it is now.");
    await review.getByRole("button", { name: /Next: Materials/ }).click();
    await review.getByText("It starts from the work you accepted there.").waitFor();
    await review.getByText("What participants will see").click();
    await review.getByText("Accepted work from an earlier task of this sponsor", { exact: false }).first().waitFor();
    await shot(review, "follow-up-materials");
    await review.setViewportSize({ width: 390, height: 844 });
    await shot(review, "follow-up-materials-390");
    await review.setViewportSize({ width: 1440, height: 1000 });
    await review.getByRole("button", { name: /Next: Deliverables & checks/ }).click();
    await review.getByRole("button", { name: /Next: Selection & schedule/ }).click();
    const next = await commitAndFund(review, title, "20");
    const { continues } = await api(sponsor, "GET", `marketplace/v2/tasks/${next.id}/manifest`);
    assert.deepEqual([continues.taskId, continues.submissionId], [id, first]);
    const { artifacts } = await api(sponsor, "GET", `marketplace/v2/submissions/${first}`);
    assert.equal(continues.materials.find(item => item.treeDigest).treeDigest, artifacts.find(item => item.name === "changes").change.resultTree, "the new task starts from exactly the work that was paid for");

    // ── Somebody else continues from it ─────────────────────────────────────────────────────────────────────────────
    const reader = await open(b);
    await reader.goto(`/explore?task=${next.id}`);
    await reader.getByText("Accepted work from an earlier task of this sponsor", { exact: false }).first().waitFor();
    await shot(reader, "follow-up-task");
    const theirs = join(place, "next");
    const cli = await cliFor(b);
    await cli("work", "start", next.id, "--accept", next.task.manifestHash, "--output", theirs);
    await tests(join(theirs, "repo"));
    assert.match(await readFile(join(theirs, "repo/test/rounding.test.js"), "utf8"), /a credit note cancels its invoice/, "the winner's tests are part of the new start");
    process.stdout.write(`Comparison and follow-up verified: requirements decided next to the work, submissions compared, one chosen and paid on the chain, and its repository made the start of a new funded task that another participant prepared. Screenshots ${output}\n`);
    return { id: next.id };
  });
}

/**
 * The money, on screen. A sponsor who relies on automatic checks appoints nobody; the outcome is recorded, announced and paid while
 * the sponsor does nothing. Then a sponsor pays accepted work at once. Every signature and transaction comes from the page.
 */
export async function verifyPayments(context) {
  const { attest, chain, pass } = context;
  return stage(context, "payment-demonstration", async ({ output, open, api, shot, follow, commitAndFund, sponsor, a }) => {
    const sizes = [[820, 1180], [390, 844]];
    const everySize = async (page, name) => {
      await shot(page, name);
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await shot(page, `${name}-${width}`);
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
    };
    const advance = async at => {
      await chain.request({ method: "evm_setNextBlockTimestamp", params: [`0x${BigInt(Math.floor(Date.parse(at) / 1000) + 1).toString(16)}`] });
      for (let block = 0; block < 3; block++) await chain.request({ method: "evm_mine" });
    };
    const compose = await open(sponsor);
    /** From a template to a funded task, in the composer. */
    async function published(template, title, mode, picture) {
      await compose.goto("/workspace?view=compose");
      await compose.getByRole("button", { name: template }).click();
      await compose.getByLabel("Task title").fill(title);
      await compose.getByRole("button", { name: /Next: Materials/ }).click();
      await compose.getByRole("button", { name: /Next: Deliverables & checks/ }).click();
      await compose.getByRole("button", { name: /Next: Selection & schedule/ }).click();
      if (mode) await compose.getByLabel(mode).check();
      if (!picture) return commitAndFund(compose, title, "12.50", null);
      await compose.getByLabel("Submission deadline").fill(new Date(Number((await chain.getBlock()).timestamp) * 1000 + 86_400_000).toISOString().slice(0, 16));
      await compose.getByRole("button", { name: /Next: Reward and reviewers/ }).click();
      await compose.getByLabel(/Reward amount/).fill("12.50");
      await compose.getByText("What the agreement will say about payment").click();
      await compose.getByText(/The escrow cannot check that a signed outcome is right/).waitFor();
      assert.equal(await compose.getByLabel("No reviewers").isChecked(), true, "reviewers are optional where automatic checks decide");
      await everySize(compose, picture);
      await compose.getByRole("button", { name: "← Back" }).click();
      return commitAndFund(compose, title, "12.50", "60", false);
    }
    async function submit(task, name, content) {
      const accept = { manifestHash: task.manifestHash };
      await api(a, "POST", `marketplace/v2/discovery/${task.id}/reserve`, accept);
      return (await api(a, "POST", `marketplace/v2/discovery/${task.id}/submissions`, { ...accept, artifacts: [{ name, base64: Buffer.from(content).toString("base64") }] })).submission;
    }
    const checked = async submission => {
      for (let attempt = 0; attempt < 60; attempt++) {
        if ((await api(a, "GET", `marketplace/v2/submissions/${submission.id}`)).job?.status === "complete") return;
        await new Promise(done => setTimeout(done, 1000));
      }
      throw new Error("the submission was not checked");
    };

    // ── Nobody has to act ───────────────────────────────────────────────────────────────────────────────────────────
    const { task } = await published(/Cleaned dataset/, "Clean the visitor counts", null, "compose-no-reviewers");
    const entry = await submit(task, "cleaned.csv", "id,score\n1,4\n2,7\n");
    await checked(entry);
    const schedule = (await api(sponsor, "GET", `marketplace/v2/reviews/${task.id}`)).schedule;
    const winner = await open(a, undefined, true);
    const payment = async (page, state) => {
      await page.goto(`/workspace?view=task&task=${task.id}`);
      await page.getByRole("tab", { name: "Payment" }).click();
      await page.getByText(state).waitFor();
    };
    await payment(winner, /The reward is held in escrow/);
    await shot(winner, "payment-held");
    await advance(schedule.find(item => item.stage === "challenge").endsAt);
    await pass();
    await payment(winner, /The attestor checks it and signs/);
    await attest();
    await chain.request({ method: "evm_mine" });
    await payment(winner, /^The payment is announced on chain/);
    await everySize(winner, "payment-announced");
    const { standing } = await api(a, "GET", `marketplace/v2/settlements/${task.id}`);
    await advance(standing.announced.readyAt);
    await pass();
    await follow(winner, task.draft.title, "Send the payment", "waiting-participant");
    await winner.getByText(/has waited long enough/).waitFor();
    await winner.getByRole("button", { name: "Send the payment" }).click();
    await winner.getByRole("heading", { name: "Paid", exact: true }).waitFor({ timeout: 60_000 });
    await everySize(winner, "payment-paid-standing");

    // ── The sponsor does not want to wait ───────────────────────────────────────────────────────────────────────────
    const { task: early } = await published(/Written report/, "Report on the visitor counts", /One at a time, first come/);
    const report = await submit(early, early.draft.deliverables[0].name, `# Summary\n${"The counts rose in spring and fell in winter. ".repeat(40)}\n\n# Cause\nThe museum closed two rooms.\n\n# Follow-up\nCount again in spring.\n`);
    await checked(report);
    assert.equal((await api(a, "GET", `marketplace/v2/submissions/${report.id}`)).receipts[0].results.find(item => item.criterion === "structure").status, "passed", "the report has the structure the template asks for");
    for (const item of early.draft.criteria.filter(item => item.method === "sponsor-review@1")) {
      await api(sponsor, "POST", `marketplace/v2/tasks/${early.id}/assessments`, { submissionId: report.id, criterion: item.id, outcome: "passed", reason: "It answers the question with the numbers we gave." });
    }
    const payer = await open(sponsor, undefined, true);
    await payer.goto(`/workspace?view=task&task=${early.id}`);
    await payer.getByRole("button", { name: /^Pay Participant 1 without waiting/ }).waitFor();
    await everySize(payer, "payment-at-once");
    await payer.getByRole("button", { name: /^Pay Participant 1 without waiting/ }).click();
    await payer.getByText(/The sponsor signed to pay at once/).waitFor();
    // The attestor agrees and sends the payment itself.
    await attest();
    await chain.request({ method: "evm_mine" });
    await pass();
    await payer.reload();
    await payer.getByRole("tab", { name: "Payment" }).click();
    await payer.getByRole("heading", { name: "Paid", exact: true }).waitFor({ timeout: 60_000 });
    process.stdout.write(`Payments verified in the browser: a task without reviewers paid by its winner after the wait, and accepted work paid at once by the sponsor. Screenshots ${output}\n`);
  });
}
