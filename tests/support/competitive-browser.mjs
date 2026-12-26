import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { adapter } from "../../lib/verification/adapters.ts";
import { connectWallet } from "./fixture-wallet.mjs";
import { picture, watchPage } from "./page-watch.mjs";
import { chromium } from "@playwright/test";

/**
 * A sponsor starts without a template, chooses a check before adding the file that it needs, and sets up every check that
 * reads a file in its form. What the server stores is what the fields said, and it accepts the result as an agreement.
 */
async function verifyCheckForms({ page, output, chain }) {
  const step = name => page.getByRole("button", { name: new RegExp(`^\\d ?${name}$`) }).click();
  const attach = async (name, content) => {
    await page.getByLabel("Attach input file").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(content) });
    await page.getByRole("button", { name: `Remove ${name}` }).waitFor();
  };
  const wanted = [["output-match@1", { expected: "expected.csv", ignoreOrder: true, absoluteTolerance: 0.5 }]];
  const first = page.getByRole("group", { name: "Criterion 1", exact: true });
  await page.goto("/workspace?view=compose");
  await step("Deliverables & checks");
  await page.getByLabel("Deliverable 1 name").fill("cleaned.csv");
  await page.getByLabel("Deliverable 1 kind").selectOption("csv");
  assert.equal(await first.getByLabel("Target deliverable").inputValue(), "cleaned.csv", "the criterion follows the new name");
  await first.getByLabel("Verification method").selectOption("output-match@1");
  await first.getByLabel("The order does not matter").check();
  await step("Materials");
  // There is no draft yet, and the check cannot be saved without this file.
  await attach("expected.csv", "id,score,state\n1,4,open\n");
  await attach("source.mjs", "export const one = 2;\n");
  await attach("source.test.mjs", "import './source.mjs';\n");
  await step("Brief");
  const title = "Every check in its form";
  await page.getByLabel("Task title").fill(title);
  await step("Deliverables & checks");
  await first.getByLabel("Expected output").selectOption("expected.csv");
  await first.getByLabel("Allowed difference in numbers").fill("0.5");
  assert.equal(await first.getByLabel("The order does not matter").isChecked(), true, "what was chosen before the file is still there");
  for (const [index, [name, kind]] of [["report.md", "markdown"], ["summary.json", "json"], ["fix.patch", "unified-diff"]].entries()) {
    await page.getByRole("button", { name: "Add deliverable" }).click();
    await page.getByLabel(`Deliverable ${index + 2} name`).fill(name);
    await page.getByLabel(`Deliverable ${index + 2} kind`).selectOption(kind);
  }
  const add = async (deliverable, method, config, fill) => {
    await page.getByRole("button", { name: "Add criterion" }).click();
    const group = page.getByRole("group", { name: `Criterion ${wanted.length + 1}`, exact: true });
    await group.getByLabel("Target deliverable").selectOption(deliverable);
    await group.getByLabel("Verification method").selectOption(method);
    await group.getByLabel("Description", { exact: true }).fill("Set up in the form.");
    await fill(group);
    wanted.push([method, config]);
  };
  await add("cleaned.csv", "csv-schema@1", { columns: [{ name: "id", type: "integer", unique: true }, { name: "score", type: "number", minimum: 0, maximum: 100 }, { name: "state", type: "string", required: false, enum: ["open", "closed"] }], minRows: 2, maxRows: 500, allowExtraColumns: true }, async group => {
    for (const [index, [name, kind]] of [["id", "integer"], ["score", "number"], ["state", "string"]].entries()) {
      if (index) await group.getByRole("button", { name: "Add a column" }).click();
      await group.getByLabel("Column name").nth(index).fill(name);
      await group.getByLabel("Kind of value").nth(index).selectOption(kind);
    }
    await group.getByLabel("Each value only once").first().check();
    await group.getByLabel("Lowest value").nth(1).fill("0");
    await group.getByLabel("Highest value").nth(1).fill("100");
    await group.getByLabel("Allowed values, if only some").fill("open, closed");
    await group.getByLabel("May be empty").nth(2).check();
    await group.getByLabel("Fewest rows, without the header").fill("2");
    await group.getByLabel("Most rows").fill("500");
    await group.getByLabel("Other columns are allowed").check();
  });
  await add("cleaned.csv", "numeric-metric@1", { aggregate: "mean", field: "score", minimum: 1 }, async group => {
    await group.getByLabel("What is measured").selectOption("mean");
    await group.getByLabel("Column", { exact: true }).fill("score");
    await group.getByLabel("Lowest result that passes (optional)").fill("1");
  });
  await add("report.md", "document-structure@1", { requiredHeadings: ["Summary", "What we found"], minWords: 100 }, async group => {
    await group.getByLabel("Headings that must be there").fill("Summary\nWhat we found\n");
    await group.getByLabel("Fewest words").fill("100");
  });
  const schema = { type: "object", required: ["total"], properties: { total: { type: "integer", minimum: 0 } } };
  await add("summary.json", "json-schema@1", { schema }, async group => {
    await group.getByLabel("JSON Schema").fill(JSON.stringify(schema).slice(0, -1));
    await group.getByText("This is not valid JSON.").waitFor();
    await group.getByLabel("JSON Schema").fill(JSON.stringify(schema));
    await group.getByText("This is not valid JSON.").waitFor({ state: "detached" });
  });
  await add("fix.patch", "patch-applies@1", { files: ["source.mjs"] }, group => group.getByLabel("source.mjs").check());
  // Offered only where a sandbox runs.
  if (await page.getByLabel("Verification method").last().locator('option[value="node-test@1"]:not([disabled])').count()) {
    await add("fix.patch", "node-test@1", { files: ["source.mjs", "source.test.mjs"], tests: ["source.test.mjs"], timeoutSeconds: 45 }, async group => {
      const [files, tests] = ["Files the patch is applied to", "Tests that must pass"].map(name => group.getByRole("group", { name }));
      for (const name of ["source.mjs", "source.test.mjs"]) await files.getByLabel(name).check();
      await tests.getByLabel("source.test.mjs").check();
      await group.getByLabel("Time limit in seconds").fill("45");
    });
  }
  for (const [width, height] of [[1440, 1000], [820, 1180], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await picture(page, `${output}/check-forms-${width}.png`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });

  await step("Selection & schedule");
  await page.getByLabel("How you will choose").fill("The clearest one.");
  await page.getByLabel("Who wins").selectOption("best-measured");
  await page.getByLabel("Result that decides").selectOption({ label: "criterion-3: the measured value" });
  await page.getByLabel("Which result is best").selectOption("max");
  await picture(page, `${output}/selection-step.png`);
  await step("Deliverables & checks");
  await page.getByLabel("Criterion ID").nth(2).fill("average");
  await step("Reward and reviewers");
  const missing = page.getByText("Before you commit").locator("..").getByRole("listitem");
  assert.deepEqual(await missing.allTextContents(), ["Describe the objective.", "Say what participants may change or use, and what is out of scope.", "Enter a positive escrow reward amount."]);
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.getByText(/^Draft saved/).waitFor();
  const { id } = (await (await page.request.get("/api/marketplace/v2/tasks")).json()).tasks.find(item => item.title === title);
  const stored = async () => (await (await page.request.get(`/api/marketplace/v2/tasks/${id}`)).json()).task;
  const { criteria, selection } = (await stored()).draft;
  assert.deepEqual(criteria.map(item => [item.method, adapter(item.method).config(item.config)]), wanted.map(([method, config]) => [method, adapter(method).config(config)]));
  assert.deepEqual(selection, { method: "best-measured", metric: "average", direction: "max" }, "only the terms of this way to win, with the new name");
  await step("Brief");
  await page.getByLabel("Objective").fill("Clean the readings, and say what was wrong with them.");
  await page.getByLabel(/Scope/).fill("The attached files only.");
  await step("Selection & schedule");
  await page.getByLabel("Submission deadline").fill(new Date(Number((await chain.getBlock()).timestamp) * 1000 + 7_200_000).toISOString().slice(0, 16));
  await step("Reward and reviewers");
  await page.getByLabel(/Reward amount/).fill("0.25");
  await page.getByRole("button", { name: "Commit the agreement" }).click();
  await page.getByRole("heading", { name: "Open the task" }).waitFor();
  assert.equal((await stored()).state, "committed");
}

/**
 * Browser end-to-end check of the competitive marketplace UI on the disposable stack (scripts/competitive-local.mjs
 * --browser-check): sign-in, an agreement built from a template and committed in the agreement builder, a reviewer who
 * declines and a new draft without them, both reviewers accepting in the browser, wallet-signed funding through an injected EIP-1193 fixture wallet, discovery, reservation,
 * upload, evidence, and the settled history of the stack's already-paid task, at 1440, 768 and 390 px.
 */
export async function verifyBrowser({ origin, accounts, chain, task, scratch, password }) {
  const output = resolve(process.env.VECTOR_COMPETITIVE_SCREENSHOTS || `${scratch}/screenshots`);
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch();
  const contexts = [];
  const errors = [];
  const [sponsor, primary, backup, a, b] = accounts;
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
    await login.getByRole("heading", { name: "Sign in to Vector" }).waitFor();
    await login.getByLabel("Email").fill(sponsor.email);
    await login.getByLabel("Password", { exact: true }).fill(password);
    await login.getByRole("button", { name: "Sign in", exact: true }).click();
    await login.getByRole("heading", { name: "Workspace", exact: true, level: 1 }).waitFor();
    await noOverflow(login, "Workspace");
    await picture(login, `${output}/workspace.png`, false);

    await verifyCheckForms({ page: login, output, chain });

    const title = "Clean a field dataset";
    const page = await createPage(sponsor, undefined, true);
    await page.goto("/workspace?view=compose");
    await page.getByRole("heading", { name: "Start from a template" }).waitFor();
    await page.getByRole("button", { name: /Cleaned dataset/ }).click();
    await page.getByLabel("Task title").fill(title);
    await page.getByRole("button", { name: /Next: Materials/ }).click();
    await page.getByRole("button", { name: /Next: Deliverables & checks/ }).click();
    await page.getByRole("button", { name: /Next: Selection & schedule/ }).click();
    await page.getByLabel("Participants at once").fill("2");
    const deadline = new Date(Number((await chain.getBlock()).timestamp) * 1000 + 7_200_000).toISOString().slice(0, 16);
    await page.getByLabel("Submission deadline").fill(deadline);
    await page.getByLabel("Sponsor review window (hours)").fill("1");
    await page.getByLabel("Challenge window (hours)").fill("1");
    await page.getByLabel("Time to submit", { exact: true }).fill("45");
    await page.getByRole("button", { name: /Next: Reward and reviewers/ }).click();
    await page.getByLabel(/Reward amount/).fill("0.25");
    await page.getByLabel("Two reviewers").check();
    await page.getByLabel("First reviewer").selectOption(primary.id);
    await page.getByLabel("Second reviewer, if the first does not act").selectOption(backup.id);
    await page.getByRole("button", { name: "Commit the agreement" }).click();
    await page.getByRole("heading", { name: "Open the task" }).waitFor();
    const committed = async () => (await (await page.request.get("/api/marketplace/v2/tasks")).json()).tasks.filter(item => item.title === title && item.state === "committed").map(item => item.id);
    const [refused] = await committed();

    // The second reviewer declines. The terms are fixed, so the sponsor asks again with a copy of them.
    const second = await createPage(backup);
    await second.goto(`/workspace?view=profile&appointment=${refused}`);
    await second.getByRole("heading", { name: title }).waitFor();
    await second.getByRole("heading", { name: "How payment works" }).waitFor();
    await noOverflow(second, "The reviewer's page");
    await picture(second, `${output}/appointment.png`);
    await second.getByRole("button", { name: "Decline…" }).click();
    await second.getByLabel("Reason (optional)").fill("I am away that week.");
    await second.getByRole("button", { name: "Decline", exact: true }).click();
    await second.getByText("You wrote: I am away that week.").waitFor();
    await page.goto(`/workspace?view=compose&task=${refused}`);
    await page.getByText(/: declined .*I am away that week\./).waitFor();
    await picture(page, `${output}/reviewer-declined.png`);
    await page.getByRole("button", { name: "Choose another reviewer" }).click();
    // The page of the old task shows the same fields. Only a draft can be committed.
    const other = page.getByLabel("Second reviewer, if the first does not act");
    await page.getByRole("button", { name: "Commit the agreement" }).waitFor();
    assert.deepEqual([await page.getByLabel("First reviewer").inputValue(), await other.inputValue()], [primary.id, ""], "the copy keeps the reviewer who did not decline");
    await other.selectOption(backup.id);
    await page.getByRole("button", { name: "Commit the agreement" }).click();
    await page.getByRole("heading", { name: "Open the task" }).waitFor();
    const [id, ...more] = await committed();
    assert.ok(id !== refused && !more.length, "the new agreement replaces the old one");
    const manifest = await page.request.get(`/api/marketplace/v2/tasks/${id}/manifest`);
    assert.equal(JSON.parse(await manifest.text()).policies.participation.reservationSeconds, 2700, "the reservation length is sealed in the manifest");

    for (const reviewer of [primary, backup]) {
      const reviewPage = await createPage(reviewer, { width: 390, height: 844 });
      await reviewPage.goto("/workspace");
      await reviewPage.getByRole("link", { name: new RegExp(`Accept or decline to review.*${title}`) }).click();
      await reviewPage.getByRole("button", { name: "Accept", exact: true }).click();
      await reviewPage.getByText(/^You accepted on/).waitFor();
      await noOverflow(reviewPage, "The reviewer's page at 390px");
      await picture(reviewPage, `${output}/appointment-390.png`);
      await reviewPage.close();
    }
    await page.goto(`/workspace?view=compose&task=${id}`);
    await page.getByRole("button", { name: /^Deposit / }).click();
    await page.getByText("The deposit was sent.").waitFor({ timeout: 60_000 });
    await picture(page, `${output}/funding.png`);

    const participant = await createPage(a);
    await until(participant, `/explore?task=${id}`, () => participant.getByRole("button", { name: "Reserve slot" }).waitFor({ timeout: 2000 }), "the funded task in Explore");
    await noOverflow(participant, "Explore");
    await picture(participant, `${output}/marketplace.png`, false);
    // With one task to a page, all of them can still be reached. A page whose task has closed is passed over.
    const narrow = await createPage(b);
    const openTasks = (await (await narrow.request.get("/api/marketplace/v2/discovery?limit=50")).json()).tasks.map(item => item.id);
    assert.ok(openTasks.length > 1);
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
    await participant.getByRole("button", { name: "Reserve slot" }).click();
    await participant.getByText("Slot reserved", { exact: true }).waitFor();
    await participant.getByRole("button", { name: "Submit your work" }).click();
    await participant.getByLabel("cleaned.csv", { exact: true }).setInputFiles({ name: "cleaned.csv", mimeType: "text/csv", buffer: Buffer.from("id,score\n1,4\n2,7\n") });
    await participant.getByRole("button", { name: "Submit work", exact: true }).click();
    // Explore opens the task page once the submission is recorded; the participant sees its own entry there.
    await participant.waitForURL(/view=task/);
    await participant.getByText("cleaned.csv", { exact: true }).first().waitFor();
    // The verifier worker evaluates the committed CSV schema and the receipt shows the criterion as passed.
    await until(participant, `/workspace?view=task&task=${id}`, () => participant.getByText("Passed", { exact: true }).first().waitFor({ timeout: 2000 }), "the verification receipt");
    await participant.getByText("Evidence, and how to repeat the checks yourself").click();
    await participant.getByRole("button", { name: "Download the bundle" }).waitFor();

    const audit = await createPage(primary);
    await audit.goto(`/workspace?view=task&task=${task.id}`);
    await audit.getByRole("tab", { name: "Payment" }).click();
    await audit.getByText("Paid", { exact: true }).first().waitFor();
    await picture(audit, `${output}/review.png`);
    // What was agreed stays readable for everybody whom it concerns, long after the task has closed.
    for (const [index, account] of [primary, sponsor, a].entries()) {
      const reader = await createPage(account);
      await reader.goto(`/workspace?view=task&task=${task.id}&tab=task`);
      await reader.getByRole("heading", { name: "What to deliver" }).waitFor();
      await reader.getByText("Agreement record", { exact: true }).click();
      await reader.locator("pre").filter({ hasText: `"taskId": "${task.id}"` }).waitFor();
      if (!index) await picture(reader, `${output}/agreed-task.png`);
      await reader.goto(`/explore?task=${task.id}`);
      await reader.getByText("Paid to winner", { exact: true }).waitFor();
      await reader.getByText("was held in an escrow contract").waitFor();
      if (account === a) await picture(reader, `${output}/closed-task.png`);
      await reader.close();
    }
    await participant.goto("/workspace?view=profile");
    await participant.getByText(/^Submitted to \d+ tasks?, won \d+/).waitFor();
    await picture(participant, `${output}/account.png`);
    const reviewer = await createPage(primary);
    await reviewer.goto("/workspace?view=profile");
    await reviewer.getByRole("heading", { name: "You review" }).waitFor();
    await picture(reviewer, `${output}/account-reviewer.png`);
    for (const width of [390, 768]) {
      const small = await createPage(a, { width, height: 844 });
      await small.goto(`/workspace?view=task&task=${id}`);
      await small.getByText("cleaned.csv", { exact: true }).first().waitFor();
      await noOverflow(small, `Task page at ${width}px`);
      await picture(small, `${output}/task-${width}.png`);
    }
    assert.deepEqual(errors, []);
    process.stdout.write(`Browser verified: sign-in, template draft, commit with sealed reservation length, reviewer acceptance, wallet-signed local funding, discovery, reservation, upload, evidence and settled history at 390/768/1440px.\nScreenshots: ${output}\n`);
  } catch (error) {
    // Keep the failing screens and any visible error text, so a failure names its cause.
    if (errors.length) process.stderr.write(`Page errors: ${errors.join(" | ").slice(0, 1200)}\n`);
    let index = 0;
    for (const context of contexts) for (const open of context.pages()) {
      await open.screenshot({ path: `${output}/failure-${++index}.png`, fullPage: true }).catch(() => undefined);
      const shown = await open.locator("[role=alert], .va-callout[data-tone=fail]").allInnerTexts().catch(() => []);
      if (shown.length) process.stderr.write(`Page ${index} shows: ${shown.join(" | ").slice(0, 400)}\n`);
    }
    throw error;
  } finally {
    for (const context of contexts) await context.close();
    await browser.close();
  }
}
