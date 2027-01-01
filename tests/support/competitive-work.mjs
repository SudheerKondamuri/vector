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
  const SIZES = [[1440, 1000], [820, 1180], [390, 844]];
  /** One page at every size, and wide again afterwards. */
  const everySize = async (page, name, full = true) => {
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await shot(page, `${name}-${width}`, full);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
  };
  /**
   * Does what the Workspace says is next for one agreement. What waits stands at the top, one at a time, and what is only possible stands
   * in the list below it. `name` pictures it at every size first.
   */
  const follow = async (page, title, verb, name) => {
    await page.goto("/workspace");
    await page.locator("main h1").waitFor();
    const lead = page.getByRole("region", { name: "What waits for you" }), act = lead.getByRole("button", { name: verb, exact: true });
    // A shortcut for the mouse: whoever uses a keyboard or a screen reader opens the agreement by its title.
    const row = page.locator(".board li").filter({ hasText: title }).locator(".board-act").getByText(verb, { exact: true });
    await row.waitFor();
    for (let step = 0; step < 12 && await lead.count() && !await lead.locator(".lead-name").getByText(title, { exact: true }).count(); step++) {
      const next = lead.getByRole("button", { name: "Next" });
      if (!await next.count()) break;
      await next.click();
    }
    const first = await lead.count() > 0 && await lead.locator(".lead-name").getByText(title, { exact: true }).count() > 0;
    if (name) await everySize(page, name);
    // The shortcut comes out when the mouse is on its row.
    if (!first) await page.locator(".board li").filter({ hasText: title }).first().hover();
    await (first ? act : row).click();
    await page.waitForURL(/\/agreements\//);
  };
  /** An empty text with one of the beginnings. */
  const write = async (page, beginning, title) => {
    await page.goto("/agreements/new");
    await page.getByRole("button", { name: beginning, exact: true }).click();
    await page.getByLabel("Title", { exact: true }).fill(title);
  };
  /** Copies a project from this computer into the text. */
  const attach = async (page, folder) => {
    await page.getByRole("button", { name: "Choose the project" }).click();
    const tray = page.getByRole("dialog", { name: "Which project should they change?" });
    await tray.getByRole("button", { name: "A folder" }).click();
    await tray.getByLabel("Choose the folder").setInputFiles(folder);
    await tray.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: /^Remove the project/ }).waitFor();
  };
  /** Adds files that the work starts from. `hidden`: only the checks get them. */
  const addFiles = async (page, files, hidden = false) => {
    for (const file of [files].flat()) {
      const name = file.name ?? file.split("/").at(-1);
      await page.getByLabel(/^Add (the files that they start from|other files|more files)$/).setInputFiles(file);
      await page.getByRole("button", { name: `Remove ${name}`, exact: true }).waitFor({ timeout: 90_000 });
      if (hidden) await page.getByLabel(`Who gets ${name}`).selectOption("checks");
    }
  };
  /** Answers one requirement about one delivery in the table of the decision, with a reason of its own. */
  const decide = async (page, name, requirement, meets, reason, picture) => {
    const answer = page.getByRole("group", { name: `${name}: ${requirement}` }), why = page.getByLabel(`Why, for ${name}`);
    await answer.getByRole("button", { name: meets ? "Yes" : "No", exact: true }).click();
    await why.fill(reason);
    if (picture) await everySize(page, picture);
    await page.locator("form").filter({ has: why }).getByRole("button", { name: "Save", exact: true }).click();
    await answer.waitFor({ state: "detached" });
  };
  /** Chooses the winner in the table, as the sponsor or in the sponsor's place. */
  const choose = async (page, name, reason, picture) => {
    const column = await page.locator("table.judging thead th").evaluateAll((heads, wanted) => heads.findIndex(head => head.textContent.startsWith(wanted) || head.querySelector(".judging-name")?.textContent.startsWith(wanted)), name);
    assert.ok(column >= 0, `${name} stands in the table`);
    await page.locator("tr.judging-choose td").nth(column).getByRole("button", { name: "Choose this one" }).click();
    const tray = page.getByRole("dialog", { name: new RegExp(`^${name} gets `) });
    await tray.getByLabel(/^Why this/).fill(reason);
    if (picture) await everySize(page, picture, false);
    await tray.getByRole("button", { name: `Choose ${name}`, exact: true }).click();
    await tray.waitFor({ state: "hidden" });
  };
  /** The name of whoever delivered something, as text. */
  const nameOf = async (viewer, task, submission) => `Participant ${(await participant(viewer, task, submission)).source.match(/\d+/)[0]}`;
  const lastDay = async page => {
    const at = new Date(Number((await chain.getBlock()).timestamp) * 1000 + 86_400_000).toISOString();
    await page.getByLabel("The last day", { exact: true }).fill(at.slice(0, 10));
    await page.getByLabel("The time of the last day").fill(at.slice(11, 16));
  };
  /** Writes what is still missing, fixes the text in the browser, and funds it from the sponsor's wallet. */
  async function commitAndFund(page, title, reward, time = "240", reviewed = true) {
    await lastDay(page);
    if (time) await page.getByLabel("How long one has for it").selectOption(time);
    await page.getByLabel(/^The reward in /).fill(reward);
    if (reviewed) {
      // Where automatic checks decide everything, reviewers are a choice. Otherwise the text simply names them.
      const choice = page.getByLabel("Reviewers", { exact: true });
      if (await choice.count()) await choice.selectOption("two");
      await page.getByLabel("First reviewer").selectOption(primary.id);
      await page.getByLabel("Second reviewer").selectOption(backup.id);
    }
    await page.getByRole("heading", { name: "Nothing is missing" }).waitFor();
    await page.getByRole("button", { name: "Fix the text" }).click();
    const opening = page.locator(".opening");
    const failure = page.locator("main [role=alert]").first();
    await opening.or(failure).first().waitFor();
    if (await failure.isVisible()) throw new Error("Could not fix the agreement: " + await failure.innerText());
    await opening.waitFor();
    const id = new URL(page.url()).pathname.split("/")[2];
    const { task } = await api(sponsor, "GET", `marketplace/v2/tasks/${id}`);
    assert.equal(task.draft.title, title);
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
  /** From the terms to a place that is held, by accepting exactly this text. */
  const take = async page => {
    await page.getByRole("button", { name: "Take a place", exact: true }).click();
    await page.getByRole("dialog", { name: "You accept exactly this text" }).getByRole("button", { name: "Accept and take a place" }).click();
    await page.getByRole("heading", { name: "Your place is held. Start here." }).waitFor();
  };
  /** Opens one stage of an agreement, and one delivery there. */
  const at = async (page, id, stage, entry) => {
    await page.goto(`/agreements/${id}/${stage}${entry ? `?entry=${entry}` : ""}`);
    await page.locator("#stage-panel h2, #stage-panel h3").first().waitFor();
  };
  /** How the pages name the participant behind a submission: numbered by their first submission. */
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
    const result = await body({ output, place, open, api, shot, everySize, follow, write, attach, addFiles, decide, choose, nameOf, take, at, participant, commitAndFund, cliFor, sponsor, primary, backup, a, b, c, password });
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
  return stage(context, "work-demonstration", async ({ output, place, open, api, shot, everySize, write, attach, take, at, participant, commitAndFund, cliFor, sponsor, a, b, password }) => {
    // ── The sponsor describes the work and attaches the project ──────────────────────────────────────────────────────
    const compose = await open(sponsor);
    await write(compose, "a change to a project", title);
    await compose.getByLabel("Why you need it").fill("Invoices with several small lines show too little tax, and credit notes do not cancel their invoice exactly.\n\nExample: three lines of 0.03 in Germany give 0.00 tax. The correct tax is 0.02.");
    await compose.getByLabel("Limits", { exact: true }).fill("Change src/ and add tests. Follow docs/rounding.md. Keep the exported functions and their arguments. Do not add dependencies.");
    const upload = join(place, "ledger-tools");
    await cp(LEDGER, upload, { recursive: true });
    await attach(compose, upload);
    await compose.getByText("How to work with the project").click();
    await compose.getByLabel("It runs on").fill("Node.js 22 or later");
    await compose.getByLabel("Try it with").fill("npm test");
    await everySize(compose, "write-project");
    const { id, task } = await commitAndFund(compose, title, "40");
    await at(compose, id, "work");
    await compose.getByRole("navigation", { name: "ledger-tools" }).getByRole("button", { name: /README\.md/ }).waitFor();

    // ── Somebody without an account reads the agreement and signs in from it ────────────────────────────────────────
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
    await visitor.getByText("You can open them when you are signed in.").waitFor();
    await everySize(visitor, "visitor-task");
    const terms = visitor.url();
    await visitor.goto("/developers");
    await visitor.getByRole("heading", { name: "What your agent reads" }).waitFor();
    await everySize(visitor, "visitor-developers");
    await visitor.getByRole("group", { name: "Your agent" }).getByRole("button", { name: "Codex", exact: true }).click();
    await visitor.getByText("codex mcp add vector", { exact: false }).waitFor();
    await visitor.getByRole("group", { name: "The way to Vector" }).getByRole("button", { name: "REST", exact: true }).click();
    await visitor.getByText("GET /inbox", { exact: true }).waitFor();
    await visitor.getByRole("heading", { name: "Check a result yourself" }).waitFor();
    await shot(visitor, "visitor-developers-api");
    await visitor.goto(terms);
    await visitor.getByRole("button", { name: "Sign in to take part" }).click();
    await visitor.getByText(/without an account/).waitFor();
    await shot(visitor, "visitor-sign-in");
    await visitor.getByLabel("Email").fill(a.email);
    await visitor.getByLabel("Password", { exact: true }).fill(password);
    await visitor.getByRole("button", { name: "Sign in", exact: true }).click();
    await visitor.getByRole("heading", { name: title, level: 1 }).waitFor();
    await visitor.getByRole("button", { name: "Take a place", exact: true }).waitFor();

    // ── A participant understands the work and does it in the browser ───────────────────────────────────────────────
    const work = await open(a);
    await work.goto("/explore");
    await work.getByRole("link", { name: title }).waitFor();
    await shot(work, "explore");
    await work.getByRole("link", { name: title }).click();
    await work.getByRole("link", { name: "Look at the files" }).click();
    await work.getByRole("heading", { name: "What the work starts from" }).waitFor();
    await work.getByText("Invoice arithmetic for the billing service").first().waitFor();
    await everySize(work, "task-files");
    await work.getByRole("navigation", { name: "ledger-tools" }).getByRole("button", { name: /^money\.js/ }).click();
    await work.getByText("return Math.floor").waitFor();
    await at(work, id, "terms");
    await take(work);
    const [download] = await Promise.all([work.waitForEvent("download"), work.getByRole("link", { name: "Download all of it" }).click()]);
    const mine = join(place, "browser", "ledger-tools");
    await mkdir(mine, { recursive: true });
    await run("tar", ["-xf", await download.path(), "-C", mine]);
    await solve(mine, "first");
    await tests(mine);
    await work.getByLabel("The project with your changes").setInputFiles(mine);
    await work.getByText(/(3|three) files are different/i).waitFor();
    await work.getByRole("button", { name: /^Paste it as text instead/ }).click();
    await work.getByRole("textbox", { name: "notes.md" }).fill(NOTES);
    await everySize(work, "deliver");
    await work.getByRole("button", { name: "Deliver", exact: true }).click();
    await work.waitForURL(/\/checks/);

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
    const { submissions } = await api(sponsor, "GET", `marketplace/v2/tasks/${id}/submissions`);
    const first = submissions.find(item => item.id !== other).id;
    await at(review, id, "work");
    await review.getByRole("heading", { name: /(2|two) .+ are in/i }).waitFor();
    await shot(review, "arrived");
    await at(review, id, "checks");
    await review.getByRole("group", { name: "Whose delivery" }).getByRole("button", { name: await participant(sponsor, id, first) }).click();
    await review.waitForURL(new RegExp(`entry=${first}`));
    const files = review.locator(".pick-file summary").or(review.getByRole("group", { name: "Delivered files" })).first();
    await files.waitFor();
    await everySize(review, "delivered");
    await review.getByLabel("Compare it with").selectOption(other);
    const list = review.getByRole("group", { name: "Delivered files" }).getByRole("button", { name: /rounding\.js/ });
    // The notes were open. They are compared too, and not only the files of the project.
    await review.getByText("The text is the same.").waitFor();
    if (!await list.count()) await review.locator(".pick-file summary").click();
    await list.or(review.getByRole("navigation", { name: "Delivered files" }).getByRole("button", { name: /^rounding\.js/ })).first().click();
    await review.getByText("Rounds half away from zero.").waitFor();
    await shot(review, "compare", false);
    await review.getByLabel("Compare it with").selectOption("");
    const [changes] = await Promise.all([review.waitForEvent("download"), review.getByRole("link", { name: "Download only the changes" }).click()]);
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
    // The page shows the command with this very fingerprint.
    await review.getByRole("button", { name: "Bring it into your project" }).click();
    const steps = review.getByRole("dialog", { name: "Bring it into your project" });
    await steps.getByText(`--tree ${resultTree}`).waitFor();
    await shot(review, "bring-it-in", false);
    await review.keyboard.press("Escape");
    const applied = await cli("work", "apply", archive, "--repo", home, "--tree", resultTree);
    await git("merge", "-q", "--ff-only", applied.branch);
    await tests(home);
    assert.match((await git("ls-files", "--stage", "bin/invoice.js")).stdout, /^100755 /, "the sponsor's executable flag stays");
    assert.equal(await readFile(join(home, "src/money.js"), "utf8"), await readFile(join(mine, "src/money.js"), "utf8"));
    process.stdout.write(`Repository work verified: folder upload, file browsing, browser and CLI delivery of ${applied.files} and more changed files, comparison, and integration into the sponsor's repository with passing tests. Screenshots ${output}.\n`);
    return { id, first, other, title };
  });
}

/**
 * A task that decides itself: the sponsor sets up commands, protected paths, a hidden test and a compared output in the
 * browser. One participant submits a plausible but wrong fix, one a right fix that was checked locally first.
 */
export async function verifyChecks({ title = "Make invoice totals follow the rounding rules", ...context }) {
  return stage(context, "checks-demonstration", async ({ output, place, open, api, shot, everySize, follow, write, attach, at, participant, commitAndFund, cliFor, sponsor, a, b }) => {
    const compose = await open(sponsor);
    await write(compose, "a fix that your tests prove", title);
    await compose.getByLabel("Why you need it").fill("Invoices with several small lines show too little tax, and credit notes do not cancel their invoice exactly. docs/rounding.md has the rules.");
    await compose.getByLabel("Limits", { exact: true }).fill("Change src/ only. Keep the exported functions and their arguments.");
    const upload = join(place, "ledger-tools");
    await cp(LEDGER, upload, { recursive: true });
    await attach(compose, upload);
    /** Gives a file to a check. It is there only for the check, and nobody has to say so. */
    const give = async (label, name, content) => {
      const spot = compose.locator(".give").filter({ has: compose.getByLabel(label, { exact: true }) }).or(compose.locator(".columns li").filter({ has: compose.getByLabel(`Where ${label.charAt(0).toLowerCase()}${label.slice(1)} belongs`) }).locator(".give"));
      await spot.first().locator("input[type=file]").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(content) });
      await compose.getByRole("button", { name: `Remove ${name}` }).waitFor();
      assert.equal(await compose.getByLabel(label, { exact: true }).inputValue(), name);
      assert.equal(await compose.getByLabel(`Who gets ${name}`).inputValue(), "checks", "only the checks read what is given to a check");
    };
    await compose.getByText("More about the tests").click();
    await compose.getByRole("button", { name: "Add a test file" }).click();
    await give("Test file 1", "hidden.test.js", HIDDEN_TEST);
    await compose.getByLabel("Where test file 1 belongs").fill("test/hidden.test.js");
    await compose.getByRole("button", { name: "Add another one" }).click();
    await compose.getByLabel("Requirement 2", { exact: true }).fill("The command line tool prints the right totals for an invoice you have not seen.");
    await compose.getByLabel("Who checks requirement 2").selectOption("program-output@1");
    await compose.getByLabel("Command of case 1").fill("node bin/invoice.js");
    await give("Input of case 1", "invoice.json", HIDDEN_INVOICE);
    await give("Right output of case 1", "totals.txt", HIDDEN_TOTALS);
    await compose.getByLabel("Compared as").selectOption("text");
    // The text waits for the trial. A wrong program name is found here, not by the participants.
    const commands = compose.getByLabel("Commands, one on each line");
    const intended = await commands.inputValue();
    await commands.fill("jest --ci");
    await compose.getByRole("button", { name: "Try the checks" }).click();
    await compose.getByText("no program called jest").first().waitFor({ timeout: 90_000 });
    await shot(compose, "write-trial-problem");
    await commands.fill(intended);
    await compose.getByRole("button", { name: /^Try (them again|the checks)$/ }).click();
    await compose.getByText("no program called jest").first().waitFor({ state: "detached" });
    await compose.getByRole("heading", { name: "The checks work" }).waitFor({ timeout: 90_000 });
    assert.equal(await compose.getByText(/fails on the project as it is, and the work has to change that/).count(), 2);
    await everySize(compose, "write-checks");
    await compose.getByLabel("Replacing a delivery").selectOption("2");
    const { id, task } = await commitAndFund(compose, title, "55");
    const [suite, invoice] = task.draft.criteria.map(item => item.id);

    const reader = await open(a);
    await at(reader, id, "terms");
    for (const more of await reader.getByText("Exactly how").all()) await more.click();
    await reader.getByText(/^Do not change/).first().waitFor();
    assert.equal(await reader.getByText("The original project fails this.").count(), 2);
    await everySize(reader, "terms-checks");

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
    assert.deepEqual([local.ready, local.ran.notChecked.map(item => item.criterion)], [true, [suite, invoice]]);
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
    assert.deepEqual(await outcomes(early), [[suite, "failed"], [invoice, "failed"]]);
    assert.deepEqual(await outcomes(late), [[suite, "passed"], [invoice, "passed"]]);
    const seen = JSON.stringify(await api(a, "GET", `marketplace/v2/submissions/${early}/evidence`));
    assert.ok(!/hidden\.test\.js:|price: 4|0\.11/.test(seen), "the participant learns the result, not the hidden material");

    const review = await open(sponsor);
    await at(review, id, "checks");
    await review.getByRole("group", { name: "Whose delivery" }).getByRole("button", { name: await participant(sponsor, id, early) }).click();
    await review.getByText("because it comes from hidden files", { exact: false }).first().waitFor({ state: "attached" });
    await everySize(review, "check-results");

    // ── The sponsor explains, and the participant tries again ──────────────────────────────────────────────────────
    await review.getByRole("button", { name: "Say what to change" }).click();
    const request = review.getByRole("dialog", { name: "What should they change?" });
    await request.getByLabel("Your request").fill("The tax is still rounded line by line. docs/rounding.md asks for one rounding per rate.");
    await request.getByRole("checkbox", { name: /right totals for an invoice/ }).check();
    await shot(review, "request-changes", false);
    await request.getByRole("button", { name: "Send it" }).click();
    await review.getByText(/^You asked for this/).waitFor();
    // One request for each version.
    await review.getByRole("button", { name: "Say what to change" }).waitFor({ state: "detached" });

    await follow(reader, title, "See what to change", "asked-to-change");
    await reader.getByText(/^The sponsor asked you for this/).waitFor();
    await reader.getByText("one rounding per rate").waitFor();
    await everySize(reader, "changes-requested");
    await reader.getByRole("link", { name: "Send it by hand" }).click();
    await reader.getByRole("heading", { name: "Send another version" }).waitFor();
    await edit(join(wrong, "repo"), SOLUTIONS.second);
    await reader.getByLabel("The project with your changes").setInputFiles(join(wrong, "repo"));
    await reader.getByText(/files? (is|are) different/).waitFor();
    await everySize(reader, "deliver-again");
    await reader.getByRole("button", { name: "Send this version" }).click();
    await reader.waitForURL(/\/checks/);
    const { submissions } = await api(sponsor, "GET", `marketplace/v2/tasks/${id}/submissions`);
    const again = submissions.find(item => item.revision === 2).id;
    assert.deepEqual(submissions.map(item => item.id), [late, again], "the replaced submission is no longer an entry, and the new one comes later");
    assert.deepEqual(await outcomes(again), [[suite, "passed"], [invoice, "passed"]]);
    await at(review, id, "checks", again);
    await review.getByRole("group", { name: "Which version" }).getByRole("button", { name: "Version 1", exact: true }).click();
    await review.getByText(/A newer version replaced it/).waitFor();
    await everySize(review, "versions");
    process.stdout.write(`Automatic repository checks verified: set up in the browser, a plausible wrong fix refused by a hidden test and a compared output, a right fix accepted, and the wrong one replaced after the sponsor's request. Screenshots ${output}.\n`);
    return { id, early, late, again };
  });
}

/**
 * Work that one person does, chosen by the sponsor from proposals: written and answered in the browser, with time that
 * can be extended, and a report as the result.
 */
export async function verifyParticipation({ title = "Explain the March outage to our customers", ...context }) {
  return stage(context, "participation-demonstration", async ({ output, open, api, shot, everySize, follow, write, at, commitAndFund, sponsor, a, b }) => {
    const compose = await open(sponsor);
    await write(compose, "a text", title);
    await compose.getByLabel("Why you need it").fill("Many customers could not pay on 3 March. They ask what happened and whether it can happen again.");
    await compose.getByLabel("Limits", { exact: true }).fill("No names of people. Say nothing that the timeline does not say.");
    await compose.getByLabel("Name of file 1").fill("summary.md");
    await compose.getByLabel("Add the files that they start from").setInputFiles({ name: "timeline.md", mimeType: "text/markdown", buffer: Buffer.from("# Timeline\n\n- 09:02 A certificate expires.\n- 09:10 Checkout fails for 12 % of requests.\n- 09:41 The certificate is replaced.\n") });
    await compose.getByRole("button", { name: "Remove timeline.md" }).waitFor();
    await compose.getByLabel("The fewest words").fill("20");
    await compose.getByLabel("Headings that it needs, one on each line").fill("Summary\nCause\nFollow-up");
    await shot(compose, "write-open");
    await compose.getByLabel("Who can do it").selectOption("assigned");
    assert.equal(await compose.getByLabel("Who wins", { exact: true }).count(), 0, "one participant at a time leaves nothing to rank");
    assert.equal(await compose.getByLabel("How long one has for it").inputValue(), "4320", "one person alone gets three days unless the sponsor says otherwise");
    await compose.getByLabel("How long one has for it").selectOption("240");
    await compose.getByText("More about time and places").click();
    await compose.getByLabel("More time", { exact: true }).selectOption("1440");
    await compose.getByLabel("Replacing a delivery").selectOption("2");
    await everySize(compose, "write-offers");
    const { id, task } = await commitAndFund(compose, title, "35", null);
    assert.deepEqual([task.draft.capacity, task.draft.participation, task.draft.selection.method], [1, { mode: "assigned", reservationMinutes: 240, maxHoldMinutes: 1440, maxRevisions: 2 }, "first-valid"]);

    // With one task to a page, all of them can still be reached. A page whose task has closed is passed over.
    const narrow = await open(b);
    const openTasks = (await (await narrow.request.get("/api/marketplace/v2/discovery?limit=50")).json()).tasks.map(item => item.id);
    if (!process.env.VECTOR_JOURNEY) assert.ok(openTasks.length > 1, "the repository task is still open");
    await narrow.route(/\/marketplace\/v2\/discovery\?/, route => {
      const url = new URL(route.request().url());
      url.searchParams.set("limit", "1");
      return route.continue({ url: url.href });
    });
    await narrow.goto("/explore");
    const rows = narrow.locator(".offers > li");
    for (let shown = 1; ; shown++) {
      await rows.nth(shown - 1).waitFor();
      assert.equal(await rows.count(), shown);
      if (shown === openTasks.length) break;
      await narrow.getByRole("button", { name: /^(Show more|Look further)$/ }).click();
    }
    await narrow.close();

    // ── Two people say how they would do it ─────────────────────────────────────────────────────────────────────────
    const offer = async (page, text, picture) => {
      await page.getByRole("button", { name: "Write an offer" }).click();
      const tray = page.getByRole("dialog", { name: "Your offer for exactly this text" });
      await tray.getByLabel("How would you do it?").fill(text);
      if (picture) await everySize(page, picture, false);
      await tray.getByRole("button", { name: "Send the offer" }).click();
      await page.getByRole("heading", { name: "Your offer is with the sponsor" }).waitFor();
    };
    const propose = async (account, text, picture) => {
      const page = await open(account);
      await page.goto("/explore");
      await page.getByRole("button", { name: "More exactly" }).click();
      await page.getByLabel("How I take part").selectOption("assigned");
      await page.getByRole("link", { name: title }).click();
      await offer(page, text, picture);
      return page;
    };
    const first = await propose(a, "I have written public incident reports for a payment company.\n\nI would start with what customers saw, then explain the certificate in two sentences.", "offer");
    await everySize(first, "offer-sent");
    const second = await propose(b, "I would write it tomorrow.");
    await second.getByRole("button", { name: "Take it back" }).click();
    await second.getByRole("heading", { name: "You took your offer back" }).waitFor();
    await second.getByRole("button", { name: "Write another one" }).click();
    await offer(second, "Short report within the hour, straight from the timeline.");
    assert.equal(await second.getByText(/public incident reports/).count(), 0, "proposals are private");

    // ── The sponsor chooses one ─────────────────────────────────────────────────────────────────────────────────────
    const manage = await open(sponsor);
    await follow(manage, title, "Read the offers", "waiting-sponsor");
    const chosen = manage.getByRole("article").filter({ hasText: "public incident reports" }), other = manage.getByRole("article").filter({ hasText: "within the hour" });
    await chosen.waitFor();
    await everySize(manage, "offers");
    await chosen.getByRole("button", { name: /^Choose/ }).click();
    await manage.getByRole("dialog").getByRole("button", { name: "Give them the work" }).click();
    await manage.getByText(/^They hold the work until/).waitFor();
    assert.equal(await other.getByRole("button", { name: /^Choose/ }).count(), 0, "the task is taken");
    await other.getByRole("button", { name: "Say no", exact: true }).click();
    const no = manage.getByRole("dialog", { name: /^Say no to/ });
    await no.getByLabel(/^Why not\?/).fill("We want more explanation than the timeline gives.");
    await no.getByRole("button", { name: "Say no", exact: true }).click();
    await other.getByText("You said no", { exact: true }).waitFor();
    await everySize(manage, "offers-answered");
    await second.reload();
    await second.getByText("We want more explanation").waitFor();

    // ── The chosen participant takes more time and delivers ─────────────────────────────────────────────────────────
    await at(first, id, "work");
    await first.getByRole("heading", { name: "Your place is held. Start here." }).waitFor();
    await everySize(first, "assigned");
    // More time adds nothing in the first minute, so the page only says that it is possible.
    await first.getByText(/you can take more time here later, up to (24 hours|1 day|one day) in total/).waitFor();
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
    await first.getByText("You have more time now.").first().waitFor();
    assert.ok(Date.parse((await api(a, "GET", `marketplace/v2/discovery/${id}`)).reservation.expiresAt) >= Date.parse(start.expiresAt), "the time counts from now again");
    await first.getByRole("button", { name: /^Paste it as text instead/ }).click();
    await first.getByRole("textbox", { name: "summary.md" }).fill("# March outage\n\n## Summary\n\nFor 39 minutes, about one in eight checkouts failed.\n\n## Cause\n\nA certificate expired at 09:02 and nothing warned us beforehand.\n\n## Follow-up\n\nCertificates now renew automatically, and a warning comes 30 days before one ends.\n");
    await first.getByRole("button", { name: "Deliver", exact: true }).click();
    await first.waitForURL(/\/checks/);
    // The address names the stage that the Workspace opened, so a reload stays there.
    await manage.reload();
    await manage.getByText("The work is in.").waitFor();
    await manage.getByRole("tab", { name: /^Checks/ }).click();
    await manage.getByText("For 39 minutes, about one in eight checkouts failed.").waitFor();
    await everySize(manage, "text-delivered");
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
  return stage(context, "follow-up-demonstration", async ({ output, place, open, api, everySize, at, decide, choose, nameOf, commitAndFund, cliFor, sponsor, primary, b }) => {
    const { id, first, other } = done;
    const view = account => api(account, "GET", `marketplace/v2/reviews/${id}`);
    const advance = async moment => {
      await chain.request({ method: "evm_setNextBlockTimestamp", params: [`0x${BigInt(Math.floor(Date.parse(moment) / 1000) + 1).toString(16)}`] });
      for (let block = 0; block < 3; block++) await chain.request({ method: "evm_mine" });
    };
    const ends = async stage => (await view(sponsor)).schedule.find(item => item.stage === stage).endsAt;

    // ── Each requirement is decided next to the work ───────────────────────────────────────────────────────────────
    const review = await open(sponsor);
    const { draft: { criteria } } = (await api(sponsor, "GET", `marketplace/v2/tasks/${id}`)).task;
    await at(review, id, "decision");
    const answer = async (submission, requirement, ...said) => decide(review, await nameOf(sponsor, id, submission), criteria.find(item => item.id === requirement).description, ...said);
    await answer(first, "behaviour", true, "Every example in docs/rounding.md gives the expected amount.", "decide");
    await answer(first, "scope", true, "Only src and test changed, and all tests pass.");
    await answer(other, "behaviour", true, "The amounts are right, and the new tests cover credit notes.");
    await answer(other, "scope", false, "It adds a new file for one function that money.js could hold.");
    const table = review.locator("table.judging");
    await table.getByText("It cannot win.").waitFor();
    assert.deepEqual([await table.getByText("Meets it", { exact: true }).count(), await table.getByText("Does not", { exact: true }).count()], [5, 1]);
    await table.getByRole("table", { name: /^Changes in/ }).first().waitFor();
    await everySize(review, "compare-submissions");

    // ── The sponsor chooses, a reviewer confirms, and the winner is paid ────────────────────────────────────────────
    await advance(await ends("submission"));
    await review.reload();
    await review.getByRole("button", { name: "Choose this one" }).first().waitFor();
    assert.equal(await review.getByRole("button", { name: "Choose this one" }).count(), 1, "only what meets every requirement");
    await choose(review, await nameOf(sponsor, id, first), "It meets every requirement and is the smallest change.", "choose-winner");
    await review.getByRole("button", { name: "What happens now" }).waitFor();
    assert.equal(await review.getByRole("button", { name: "Choose this one" }).count(), 0, "the sponsor chooses once");
    await everySize(review, "winner-chosen");
    await advance(await ends("challenge"));
    await pass();
    assert.equal((await fetch(`${context.origin}/api/marketplace/v2/tasks/${id}/follow-up`, { method: "POST", body: "{}", headers: { cookie: `vector_pilot_session=${sponsor.session}`, origin: context.origin, "content-type": "application/json" } })).status, 409, "work that is not paid starts nothing");
    const confirm = await open(primary, undefined, true);
    await at(confirm, id, "payout");
    await confirm.getByText("Outcome final").waitFor();
    await confirm.getByText(/^Participant \d wins\./).waitFor();
    await everySize(confirm, "payment-reviewer-signs");
    await confirm.getByRole("button", { name: "Sign with your wallet" }).click();
    await confirm.getByRole("button", { name: "Send the payment" }).click();
    await confirm.getByRole("heading", { name: "Paid to the winner", exact: true }).waitFor({ timeout: 60_000 });
    await everySize(confirm, "payment-paid");
    assert.equal((await api(sponsor, "GET", `marketplace/v2/settlements/${id}`)).status, "paid");

    // ── The accepted repository starts the next agreement ───────────────────────────────────────────────────────────
    await at(review, id, "payout");
    await review.getByRole("heading", { name: "What you got" }).waitFor();
    await everySize(review, "accepted-work");
    await review.goto("/settlements");
    await review.getByRole("link", { name: `Download the whole project of ${done.title}` }).waitFor();
    await everySize(review, "accepted-work-list");
    await review.locator(".kept").getByRole("link", { name: done.title, exact: true }).click();
    await review.getByRole("heading", { name: "Is there more to do?" }).waitFor();
    await review.getByRole("button", { name: "Continue from this work" }).click();
    await review.getByRole("heading", { name: "Write it as the others will read it." }).waitFor();
    assert.ok(!review.url().includes(id), "it is an agreement of its own");
    await review.getByText("The work that you accepted there is among the files.").waitFor();
    await review.getByLabel("Title", { exact: true }).fill(title);
    await review.getByLabel("Why you need it").fill("Customers with a contract pay less. Read the discount from the contract and take it off each line before tax.");
    await review.getByLabel("Limits", { exact: true }).fill("Change src/ and add tests. Keep the rounding as it is now.");
    await everySize(review, "follow-up");
    const next = await commitAndFund(review, title, "20");
    const { continues } = await api(sponsor, "GET", `marketplace/v2/tasks/${next.id}/manifest`);
    assert.deepEqual([continues.taskId, continues.submissionId], [id, first]);
    const { artifacts } = await api(sponsor, "GET", `marketplace/v2/submissions/${first}`);
    assert.equal(continues.materials.find(item => item.treeDigest).treeDigest, artifacts.find(item => item.name === "changes").change.resultTree, "the new task starts from exactly the work that was paid for");

    // ── Somebody else continues from it ─────────────────────────────────────────────────────────────────────────────
    const reader = await open(b);
    await at(reader, next.id, "work");
    await reader.getByText(/accepted work/i).first().waitFor();
    await everySize(reader, "follow-up-files");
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
  return stage(context, "payment-demonstration", async ({ output, open, api, shot, everySize, follow, write, at, commitAndFund, sponsor, a }) => {
    const advance = async moment => {
      await chain.request({ method: "evm_setNextBlockTimestamp", params: [`0x${BigInt(Math.floor(Date.parse(moment) / 1000) + 1).toString(16)}`] });
      for (let block = 0; block < 3; block++) await chain.request({ method: "evm_mine" });
    };
    const compose = await open(sponsor);
    /** From a beginning to a funded agreement, on the paper. `more` says what is special about it. */
    async function published(beginning, title, more, picture) {
      await write(compose, beginning, title);
      await compose.getByLabel("Why you need it").fill("The museum plans its opening hours with it.");
      await compose.getByLabel("Limits", { exact: true }).fill("Count every visitor once.");
      await more();
      if (!picture) return commitAndFund(compose, title, "12.50", null);
      await compose.getByLabel("The last day", { exact: true }).fill(new Date(Number((await chain.getBlock()).timestamp) * 1000 + 86_400_000).toISOString().slice(0, 10));
      await compose.getByLabel(/^The reward in /).fill("12.50");
      await compose.getByText("What the sealed text will say about the money").click();
      await compose.getByText(/The escrow cannot check that a signed outcome is right/).waitFor();
      assert.equal(await compose.getByLabel("Reviewers", { exact: true }).inputValue(), "none", "reviewers are optional where automatic checks decide");
      await everySize(compose, picture);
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
    const { task } = await published("a clean table", "Clean the visitor counts", async () => {
      await compose.getByRole("button", { name: "Another column" }).click();
      await compose.getByLabel("Name of column 2").fill("score");
      await compose.getByLabel("Kind of column 2").selectOption("number");
    }, "write-no-reviewers");
    const entry = await submit(task, "clean.csv", "id,score\n1,4\n2,7\n");
    await checked(entry);
    const schedule = (await api(sponsor, "GET", `marketplace/v2/reviews/${task.id}`)).schedule;
    const winner = await open(a, undefined, true);
    const payment = async (page, state) => {
      await at(page, task.id, "payout");
      await page.getByText(state).first().waitFor();
    };
    await payment(winner, /^Waits in escrow$/);
    await everySize(winner, "payment-held");
    await advance(schedule.find(item => item.stage === "challenge").endsAt);
    await pass();
    await payment(winner, "Signed by the attestor");
    await winner.locator(".receipt li[data-status=now]").getByText("Signed by the attestor").waitFor();
    await attest();
    await chain.request({ method: "evm_mine" });
    await payment(winner, /^It can be sent from/);
    await winner.locator(".receipt li[data-status=done]").getByText("Announced on the chain").waitFor();
    await everySize(winner, "payment-announced");
    const { standing } = await api(a, "GET", `marketplace/v2/settlements/${task.id}`);
    await advance(standing.announced.readyAt);
    await pass();
    await follow(winner, task.draft.title, "Send the payment", "waiting-participant");
    await winner.getByRole("heading", { name: "The payment can be sent" }).waitFor();
    await winner.getByRole("button", { name: "Send the payment" }).click();
    await winner.getByRole("heading", { name: "Paid to you", exact: true }).waitFor({ timeout: 60_000 });
    await everySize(winner, "payment-paid-standing");

    // ── The sponsor does not want to wait ───────────────────────────────────────────────────────────────────────────
    const { task: early } = await published("a text", "Report on the visitor counts", async () => {
      await compose.getByLabel("Who can do it").selectOption("claim");
      await compose.getByLabel("Headings that it needs, one on each line").fill("Summary\nCause\nFollow-up");
    });
    const report = await submit(early, early.draft.deliverables[0].name, `# Summary\n${"The counts rose in spring and fell in winter. ".repeat(40)}\n\n# Cause\nThe museum closed two rooms.\n\n# Follow-up\nCount again in spring.\n`);
    await checked(report);
    assert.equal((await api(a, "GET", `marketplace/v2/submissions/${report.id}`)).receipts[0].results.find(item => item.criterion === early.draft.criteria.find(each => each.method === "document-structure@1").id).status, "passed", "the report has the structure the text asks for");
    for (const item of early.draft.criteria.filter(item => item.method === "sponsor-review@1")) {
      await api(sponsor, "POST", `marketplace/v2/tasks/${early.id}/assessments`, { submissionId: report.id, criterion: item.id, outcome: "passed", reason: "It answers the question with the numbers we gave." });
    }
    const payer = await open(sponsor, undefined, true);
    await at(payer, early.id, "payout");
    await payer.getByRole("heading", { name: "Pay Participant 1 without waiting" }).waitFor();
    await everySize(payer, "payment-at-once");
    await payer.getByRole("button", { name: "Pay now", exact: true }).click();
    await payer.locator(".receipt li[data-status=done]").getByText("Signed by the sponsor").waitFor();
    // The attestor agrees and sends the payment itself.
    await attest();
    await chain.request({ method: "evm_mine" });
    await pass();
    await at(payer, early.id, "payout");
    await payer.getByRole("heading", { name: "Paid to the winner", exact: true }).waitFor({ timeout: 60_000 });
    process.stdout.write(`Payments verified in the browser: a task without reviewers paid by its winner after the wait, and accepted work paid at once by the sponsor. Screenshots ${output}\n`);
  });
}
