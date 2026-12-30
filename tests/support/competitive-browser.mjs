import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { adapter } from "../../lib/verification/adapters.ts";
import { connectWallet } from "./fixture-wallet.mjs";
import { picture, watchPage } from "./page-watch.mjs";
import { chromium } from "@playwright/test";

const SIZES = [[1440, 1000], [820, 1180], [390, 844]];
/**
 * A sponsor starts without a beginning, chooses a check before adding the file that it needs, and sets up every check that
 * reads a file with the fields on the paper. What the server stores is what the fields said, and it accepts the result as an agreement.
 */
async function verifyCheckForms({ page, output, chain }) {
  const add = page.getByLabel(/^Add (the files that they start from|other files|more files)$/);
  const attach = async (name, content) => {
    await add.setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(content) });
    await page.getByRole("button", { name: `Remove ${name}`, exact: true }).waitFor();
  };
  const wanted = [["output-match@1", { expected: "expected.csv", ignoreOrder: true, absoluteTolerance: 0.5 }]];
  const title = "Every check in its form";
  await page.goto("/agreements/new");
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Name of file 1").fill("cleaned.csv");
  await page.getByLabel("Kind of cleaned.csv").selectOption("csv");
  await page.getByRole("button", { name: "Add the first requirement" }).click();
  await page.getByLabel("Requirement 1", { exact: true }).fill("Set up on the paper.");
  await page.getByLabel("Who checks requirement 1").selectOption("output-match@1");
  /** What belongs to one requirement: everything in its own entry of the list. */
  const need = number => page.locator("li").filter({ has: page.getByLabel(`Requirement ${number}`, { exact: true }) }).last();
  await need(1).getByText("More about comparing").click();
  await need(1).getByLabel("The order").selectOption("no");
  await attach("expected.csv", "id,score,state\n1,4,open\n");
  await attach("source.mjs", "export const one = 2;\n");
  await attach("source.test.mjs", "import './source.mjs';\n");
  await need(1).getByLabel("The right answer").selectOption("expected.csv");
  await need(1).getByLabel("By how much a number may differ").fill("0.5");
  assert.equal(await need(1).getByLabel("The order").inputValue(), "no", "what was chosen before the file is still there");
  for (const [index, [name, kind]] of [["report.md", "markdown"], ["summary.json", "json"], ["fix.patch", "unified-diff"]].entries()) {
    await page.getByRole("button", { name: "Another file", exact: true }).click();
    await page.getByLabel(`Name of file ${index + 2}`).fill(name);
    await page.getByLabel(`Kind of ${name}`).selectOption(kind);
  }
  const check = async (deliverable, method, config, fill) => {
    const number = wanted.length + 1;
    await page.getByRole("button", { name: "Add another one" }).click();
    await page.getByLabel(`Requirement ${number}`, { exact: true }).fill(`Set up on the paper, number ${number}.`);
    await page.getByLabel(`What requirement ${number} is about`).selectOption(deliverable);
    await page.getByLabel(`Who checks requirement ${number}`).selectOption(method);
    await fill(need(number));
    wanted.push([method, config]);
  };
  await check("cleaned.csv", "csv-schema@1", { columns: [{ name: "id", type: "integer", unique: true }, { name: "score", type: "number", minimum: 0, maximum: 100 }, { name: "state", type: "string", required: false, enum: ["open", "closed"] }], minRows: 2, maxRows: 500, allowExtraColumns: true }, async group => {
    for (const [index, [name, kind]] of [["id", "integer"], ["score", "number"], ["state", "string"]].entries()) {
      await group.getByRole("button", { name: index ? "Another column" : "Name the first column" }).click();
      await group.getByLabel(`Name of column ${index + 1}`).fill(name);
      await group.getByLabel(`Kind of column ${index + 1}`).selectOption(kind);
    }
    await group.getByLabel("Repeated values").first().selectOption("yes");
    await group.getByLabel("The lowest value").nth(1).fill("0");
    await group.getByLabel("The highest value").nth(1).fill("100");
    await group.getByLabel("Allowed values").fill("open, closed");
    await group.getByLabel("Empty values").nth(2).selectOption("no");
    await group.getByLabel("The lowest number of rows").fill("2");
    await group.getByLabel("The highest number of rows").fill("500");
    await group.getByLabel("Other columns").selectOption("yes");
  });
  await check("cleaned.csv", "numeric-metric@1", { aggregate: "mean", field: "score", minimum: 1 }, async group => {
    await group.getByLabel("What is measured").selectOption("mean");
    await group.getByLabel("The field that is measured").fill("score");
    await group.getByLabel("The lowest result").fill("1");
  });
  await check("report.md", "document-structure@1", { requiredHeadings: ["Summary", "What we found"], minWords: 100 }, async group => {
    await group.getByLabel("Headings that it needs, one on each line").fill("Summary\nWhat we found\n");
    await group.getByLabel("The fewest words").fill("100");
  });
  const schema = { type: "object", required: ["total"], properties: { total: { type: "integer", minimum: 0 } } };
  await check("summary.json", "json-schema@1", { schema }, async group => {
    await group.getByText("Say more about the form").click();
    await group.getByLabel("The JSON Schema").fill(JSON.stringify(schema).slice(0, -1));
    await group.getByText("This is not valid JSON yet.").waitFor();
    await group.getByLabel("The JSON Schema").fill(JSON.stringify(schema));
    await group.getByText("This is not valid JSON yet.").waitFor({ state: "detached" });
  });
  const pick = (group, name, files) => Promise.all(files).then(async names => { for (const file of names) await group.getByRole("group", { name }).getByRole("checkbox", { name: file, exact: true }).check(); });
  await check("fix.patch", "patch-applies@1", { files: ["source.mjs"] }, group => pick(group, "Files that the patch is for", ["source.mjs"]));
  // Offered only where a sandbox runs.
  await page.getByRole("button", { name: "Add another one" }).click();
  const last = wanted.length + 1;
  await page.getByLabel(`What requirement ${last} is about`).selectOption("fix.patch");
  const possible = await page.getByLabel(`Who checks requirement ${last}`).locator('option[value="node-test@1"]').count() > 0;
  await page.getByRole("button", { name: `Remove requirement ${last}` }).click();
  if (possible) await check("fix.patch", "node-test@1", { files: ["source.mjs", "source.test.mjs"], tests: ["source.test.mjs"], timeoutSeconds: 60 }, async group => {
    await pick(group, "Files that the patch is for", ["source.mjs", "source.test.mjs"]);
    await pick(group, "Tests that have to pass", ["source.test.mjs"]);
    await group.getByLabel("It stops after").selectOption("60");
  });
  await page.getByLabel("Who wins", { exact: true }).selectOption("best-measured");
  await page.getByLabel("The result that decides").selectOption({ index: await page.getByLabel("The result that decides").locator("option").evaluateAll(options => options.findIndex(option => option.textContent.includes("number 3"))) });
  await page.getByLabel("Which result is better").selectOption("max");
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await picture(page, `${output}/check-forms-${width}.png`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const missing = page.locator(".gaps").getByRole("listitem");
  const gaps = await missing.allTextContents();
  assert.deepEqual(gaps, ["Why you need it", "The limits: what may change, and what may not", "The last day", "What it pays"]);
  await page.getByText("Stored", { exact: true }).waitFor();
  const { id } = (await (await page.request.get("/api/marketplace/v2/tasks")).json()).tasks.find(item => item.title === title);
  const stored = async () => (await (await page.request.get(`/api/marketplace/v2/tasks/${id}`)).json()).task;
  const { criteria, selection } = (await stored()).draft;
  assert.deepEqual(criteria.map(item => [item.method, adapter(item.method).config(item.config)]), wanted.map(([method, config]) => [method, adapter(method).config(config)]));
  assert.deepEqual(selection, { method: "best-measured", metric: criteria[2].id, direction: "max" }, "only the terms of this way to win");
  await page.getByLabel("Why you need it").fill("Clean the readings, and say what was wrong with them.");
  await page.getByLabel("Limits", { exact: true }).fill("The attached files only.");
  await untilLastDay(page, chain);
  await page.getByLabel(/^The reward in /).fill("0.25");
  await page.getByRole("button", { name: "Fix the text" }).click();
  await page.locator(".opening").waitFor();
  const fixed = await stored();
  assert.equal(fixed.state, "committed");
  assert.equal(fixed.draft.selection.metric, fixed.draft.criteria[2].id, "the requirement that decides is found by the name that it has now");
}

/** Two hours from now, by the chain. */
async function untilLastDay(page, chain) {
  const at = new Date(Number((await chain.getBlock()).timestamp) * 1000 + 7_200_000).toISOString();
  await page.getByLabel("The last day", { exact: true }).fill(at.slice(0, 10));
  await page.getByLabel("The time of the last day").fill(at.slice(11, 16));
}

/**
 * Browser end-to-end check of the competitive marketplace UI on the disposable stack (scripts/competitive-local.mjs
 * --browser-check): sign-in, an agreement written from one of the beginnings and fixed in the browser, a reviewer who
 * declines and a new draft without them, both reviewers accepting in the browser, wallet-signed funding through an injected EIP-1193 fixture wallet, discovery, reservation,
 * upload, evidence, and the settled history of the stack's already-paid task, at 1440, 768 and 390 px.
 */
export async function verifyBrowser({ origin, accounts, chain, task, scratch, password }) {
  const output = resolve(process.env.VECTOR_COMPETITIVE_SCREENSHOTS || `${scratch}/screenshots`);
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch();
  const contexts = [];
  const errors = [];
  const [sponsor, primary, backup, a] = accounts;
  async function createPage(account, viewport = { width: 1440, height: 1000 }, inject = false) {
    const context = await browser.newContext({ viewport, baseURL: origin, acceptDownloads: true, timezoneId: "UTC" });
    contexts.push(context);
    if (account) await context.addCookies([{ name: "vector_pilot_session", value: account.session, url: origin }]);
    const page = await context.newPage();
    watchPage(page, errors);
    if (inject) await connectWallet(page, account, chain);
    return page;
  }
  const noOverflow = async (page, label) =>
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${label} overflows`);
  /** Mines blocks and reloads until `ready` resolves, for states that need confirmations and a reconciliation pass. */
  async function until(page, path, ready, label, attempts = 30) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      await chain.request({ method: "evm_mine" });
      await page.goto(path);
      if (await ready().then(() => true, () => false)) return;
      await page.waitForTimeout(1000);
    }
    throw new Error(`Timed out waiting for ${label}`);
  }
  try {
    const login = await createPage(null);
    await login.goto("/workspace");
    await login.getByLabel("Email").fill(sponsor.email);
    await login.getByLabel("Password", { exact: true }).fill(password);
    await login.getByRole("button", { name: "Sign in", exact: true }).click();
    await login.getByRole("link", { name: "New agreement" }).first().waitFor();
    await login.locator("main h1").waitFor();
    await noOverflow(login, "Workspace");
    await picture(login, `${output}/workspace.png`, false);

    await verifyCheckForms({ page: login, output, chain });

    const title = "Clean a field dataset";
    const page = await createPage(sponsor, undefined, true);
    await page.goto("/agreements/new");
    await page.getByRole("button", { name: "a clean table", exact: true }).click();
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page.getByLabel("Why you need it").fill("Our program reads the table, and some rows stop it.");
    await page.getByLabel("Limits", { exact: true }).fill("Leave out rows without a score. Change no value.");
    await page.getByLabel("Name of file 1").fill("cleaned.csv");
    await page.getByRole("button", { name: "Another column" }).click();
    await page.getByLabel("Name of column 2").fill("score");
    await page.getByLabel("Kind of column 2").selectOption("number");
    await page.getByLabel("Places", { exact: true }).fill("2");
    await page.getByLabel("How long one has for it").selectOption("45");
    await untilLastDay(page, chain);
    await page.getByLabel(/^(Time to decide|When the result is shown)$/).selectOption("60");
    await page.getByLabel("Time to object").selectOption("60");
    await page.getByLabel(/^The reward in /).fill("0.25");
    await page.getByLabel("Reviewers", { exact: true }).selectOption("two");
    await page.getByLabel("First reviewer").selectOption(primary.id);
    await page.getByLabel("Second reviewer").selectOption(backup.id);
    await page.getByRole("button", { name: "Fix the text" }).click();
    await page.locator(".opening").waitFor();
    const committed = async () => (await (await page.request.get("/api/marketplace/v2/tasks")).json()).tasks.filter(item => item.title === title && item.state === "committed").map(item => item.id);
    const [refused] = await committed();

    // The second reviewer declines. The terms are fixed, so the sponsor asks again with a copy of them.
    const second = await createPage(backup);
    // The address that the email names.
    await second.goto(`/workspace?view=profile&appointment=${refused}`);
    await second.getByRole("heading", { name: title, level: 1 }).waitFor();
    await second.getByRole("heading", { name: "Will you review it?" }).waitFor();
    await noOverflow(second, "The reviewer's page");
    await picture(second, `${output}/appointment.png`);
    await second.getByRole("button", { name: "No", exact: true }).click();
    await second.getByLabel(/^Why not\?/).fill("I am away that week.");
    await second.getByRole("button", { name: "Decline", exact: true }).click();
    await second.getByText(/You wrote: “I am away that week\.”/).waitFor();
    await page.goto(`/agreements/${refused}/terms`);
    await page.getByText(/said no, .*I am away that week\./).waitFor();
    await picture(page, `${output}/reviewer-declined.png`);
    await page.getByRole("button", { name: "Choose somebody else" }).click();
    await page.getByRole("button", { name: "Fix the text" }).waitFor();
    // The page of the old agreement shows the same words. Only a draft can be fixed.
    const other = page.getByLabel("Second reviewer");
    assert.deepEqual([await page.getByLabel("First reviewer").inputValue(), await other.inputValue()], [primary.id, ""], "the copy keeps the reviewer who did not decline");
    await other.selectOption(backup.id);
    await page.getByRole("button", { name: "Fix the text" }).click();
    await page.locator(".opening").waitFor();
    const [id, ...more] = await committed();
    assert.ok(id !== refused && !more.length, "the new agreement replaces the old one");
    const manifest = await page.request.get(`/api/marketplace/v2/tasks/${id}/manifest`);
    assert.equal(JSON.parse(await manifest.text()).policies.participation.reservationSeconds, 2700, "the reservation length is sealed in the manifest");

    for (const reviewer of [primary, backup]) {
      const reviewPage = await createPage(reviewer, { width: 390, height: 844 });
      await reviewPage.goto("/workspace");
      await reviewPage.getByRole("region", { name: "What waits for you" }).getByRole("button", { name: "Read the terms" }).click();
      await reviewPage.getByRole("heading", { name: title, level: 1 }).waitFor();
      await reviewPage.getByRole("button", { name: "Yes, I will" }).click();
      await reviewPage.getByRole("heading", { name: "You review it." }).waitFor();
      await noOverflow(reviewPage, "The reviewer's page at 390px");
      await picture(reviewPage, `${output}/appointment-390.png`);
      await reviewPage.close();
    }
    await page.goto(`/agreements/${id}/terms`);
    await page.getByRole("button", { name: /^Pay / }).click();
    // The page follows the chain by itself, from the payment until the reward is in escrow and the agreement is open.
    await page.getByText(/^Open\. Nobody has started/).first().waitFor({ timeout: 60_000 });
    await page.getByText("in escrow", { exact: true }).filter({ visible: true }).first().waitFor();
    await picture(page, `${output}/funding.png`);

    const participant = await createPage(a);
    await until(participant, `/explore?task=${id}`, () => participant.getByRole("button", { name: "Take a place", exact: true }).waitFor({ timeout: 2000 }), "the funded task in Explore");
    await noOverflow(participant, "The open agreement");
    await picture(participant, `${output}/open-agreement.png`, false);
    await participant.getByRole("button", { name: "Take a place", exact: true }).click();
    await participant.getByRole("dialog").getByRole("button", { name: "Accept and take a place" }).click();
    await participant.getByRole("heading", { name: "Your place is held. Start here." }).waitFor();
    await participant.getByLabel("cleaned.csv", { exact: true }).setInputFiles({ name: "cleaned.csv", mimeType: "text/csv", buffer: Buffer.from("id,score\n1,4\n2,7\n") });
    await participant.getByRole("button", { name: "Deliver", exact: true }).click();
    // The checks open once the delivery is recorded, and the participant sees the own work there.
    await participant.waitForURL(/\/checks/);
    await participant.getByText("cleaned.csv", { exact: true }).first().waitFor();
    // The worker checks the table against the agreed columns, and the page shows that it passed.
    await until(participant, `/agreements/${id}/checks`, () => participant.getByRole("heading", { name: /passes|meets/ }).first().waitFor({ timeout: 2000 }), "the verification receipt");
    const [bundle] = await Promise.all([participant.waitForEvent("download"), participant.getByText("Download the evidence", { exact: true }).click()]);
    assert.ok(JSON.parse(await readFile(await bundle.path(), "utf8")), "the evidence is a file that programs can read");

    // One request fails, and only that one. The page may not say then that nobody delivered anything, and it gets it when asked again.
    const partly = await createPage(a), asked = url => url.pathname === `/api/marketplace/v2/reviews/${id}/history`;
    await partly.route(asked, route => route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Not now."}' }));
    await partly.goto(`/agreements/${id}/checks`);
    await partly.getByRole("heading", { name: "What was delivered could not be loaded" }).waitFor();
    assert.doesNotMatch(await partly.locator("main").innerText(), /nobody|nothing (came|was)|places? (is|are) free/i, "nothing is said that depends on the failed request");
    await partly.unrouteAll();
    await partly.getByRole("tabpanel").getByRole("button", { name: "Try again" }).click();
    await partly.getByText("cleaned.csv", { exact: true }).first().waitFor();
    await partly.close();

    const audit = await createPage(primary);
    await audit.goto(`/agreements/${task.id}/payout`);
    await audit.getByRole("heading", { name: "Paid to the winner", exact: true }).waitFor();
    await picture(audit, `${output}/review.png`);
    // What was agreed stays readable for everybody whom it concerns, long after the agreement has closed.
    for (const [index, account] of [primary, sponsor, a].entries()) {
      const reader = await createPage(account);
      await reader.goto(`/explore?task=${task.id}`);
      // The old address opens the agreement where it stands now. What was agreed is one step away.
      await reader.waitForURL(new RegExp(`/agreements/${task.id}`));
      await reader.getByRole("tab", { name: /^Terms/ }).click();
      await reader.getByText("What to deliver", { exact: true }).waitFor();
      await reader.getByText("The same as data", { exact: true }).click();
      await reader.locator("pre").filter({ hasText: `"taskId": "${task.id}"` }).waitFor();
      if (!index) await picture(reader, `${output}/agreed-task.png`);
      await reader.goto(`/agreements/${task.id}/payout`);
      await reader.getByRole("heading", { name: /^Paid to (you|the winner)$/ }).waitFor();
      if (account === a) await picture(reader, `${output}/closed-task.png`);
      await reader.close();
    }
    await participant.goto("/workspace?view=profile");
    await participant.getByRole("heading", { name: "What others see of you" }).waitFor();
    await picture(participant, `${output}/account.png`);
    const reviewer = await createPage(primary);
    await reviewer.goto("/workspace?view=profile");
    await reviewer.getByText(/review/i).first().waitFor();
    await picture(reviewer, `${output}/account-reviewer.png`);
    for (const width of [390, 768]) {
      const small = await createPage(a, { width, height: 844 });
      await small.goto(`/agreements/${id}/checks`);
      await small.getByText("cleaned.csv", { exact: true }).first().waitFor();
      await noOverflow(small, `Task page at ${width}px`);
      await picture(small, `${output}/task-${width}.png`);
    }
    assert.deepEqual(errors, []);
    process.stdout.write(`Browser verified: sign-in, every check set up on the paper, commit with sealed reservation length, reviewer acceptance, wallet-signed local funding, discovery, reservation, upload, evidence and settled history at 390/768/1440px.\nScreenshots: ${output}\n`);
  } catch (error) {
    // Keep the failing screens and any visible error text, so a failure names its cause.
    if (errors.length) process.stderr.write(`Page errors: ${errors.join(" | ").slice(0, 1200)}\n`);
    let index = 0;
    for (const context of contexts) for (const open of context.pages()) {
      await open.screenshot({ path: `${output}/failure-${++index}.png`, fullPage: true }).catch(() => undefined);
      const shown = await open.locator("[role=alert]").allInnerTexts().catch(() => []);
      if (shown.length) process.stderr.write(`Page ${index} shows: ${shown.join(" | ").slice(0, 400)}\n`);
    }
    throw error;
  } finally {
    for (const context of contexts) await context.close();
    await browser.close();
  }
}
