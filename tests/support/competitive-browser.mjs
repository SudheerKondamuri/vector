import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

/**
 * Browser end-to-end check of the competitive marketplace UI on the disposable stack (scripts/competitive-local.mjs
 * --browser-check): sign-in, an agreement built from a template and committed in the agreement builder, both reviewers
 * accepting in the browser, wallet-signed funding through an injected EIP-1193 fixture wallet, discovery, reservation,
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
    page.on("pageerror", error => errors.push(error.message));
    if (inject) {
      await page.exposeFunction("broadcastFixtureWallet", async transaction => {
        assert.equal(transaction.from.toLowerCase(), account.key.address.toLowerCase());
        return account.client.sendTransaction({ to: transaction.to, data: transaction.data });
      });
      await page.exposeFunction("fixtureTransactionReceipt", hash => chain.request({ method: "eth_getTransactionReceipt", params: [hash] }));
      await page.addInitScript(address => {
        window.ethereum = { request: ({ method, params }) => {
          if (method === "eth_requestAccounts" || method === "eth_accounts") return Promise.resolve([address]);
          if (method === "eth_chainId") return Promise.resolve("0x7a69");
          if (method === "eth_sendTransaction") return window.broadcastFixtureWallet(params[0]);
          if (method === "eth_getTransactionReceipt") return window.fixtureTransactionReceipt(params[0]);
          throw new Error(`Unhandled wallet fixture method ${method}`);
        } };
      }, account.key.address);
    }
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
    await login.screenshot({ path: `${output}/workspace.png`, animations: "disabled" });

    const title = "Clean a field dataset";
    const page = await createPage(sponsor, undefined, true);
    await page.goto("/workspace?view=compose");
    await page.getByRole("heading", { name: "Start from a template" }).waitFor();
    await page.getByRole("button", { name: /Cleaned dataset/ }).click();
    await page.getByLabel("Task title").fill(title);
    await page.getByRole("button", { name: /Next: Materials/ }).click();
    await page.getByRole("button", { name: /Next: Deliverables & checks/ }).click();
    await page.getByRole("button", { name: /Next: Selection & schedule/ }).click();
    await page.getByLabel("Maximum concurrent slots").fill("2");
    const deadline = new Date(Number((await chain.getBlock()).timestamp) * 1000 + 7_200_000).toISOString().slice(0, 16);
    await page.getByLabel("Submission deadline").fill(deadline);
    await page.getByLabel("Sponsor review window (hours)").fill("1");
    await page.getByLabel("Challenge window (hours)").fill("1");
    await page.getByLabel("Reservation length (minutes)").fill("45");
    await page.getByRole("button", { name: /Next: Reviewers, reward & commit/ }).click();
    await page.getByLabel(/Reward amount/).fill("0.25");
    await page.getByLabel("Primary independent reviewer").selectOption(primary.id);
    await page.getByLabel("Backup independent reviewer").selectOption(backup.id);
    await page.getByRole("button", { name: "Commit immutable agreement" }).click();
    await page.getByRole("heading", { name: "Commitment & escrow funding" }).waitFor();
    const { tasks } = await (await page.request.get("/api/marketplace/v2/tasks")).json();
    const id = tasks.find(item => item.title === title).id;
    const manifest = await page.request.get(`/api/marketplace/v2/tasks/${id}/manifest`);
    assert.equal(JSON.parse(await manifest.text()).policies.participation.reservationSeconds, 2700, "the reservation length is sealed in the manifest");

    for (const reviewer of [primary, backup]) {
      const reviewPage = await createPage(reviewer);
      await reviewPage.goto(`/workspace?view=profile&appointment=${id}`);
      await reviewPage.getByRole("button", { name: "Accept appointment against this manifest" }).click();
      await reviewPage.getByText("Reviewer appointment accepted.").waitFor();
      await reviewPage.close();
    }
    await page.goto(`/workspace?view=compose&task=${id}`);
    await page.getByRole("button", { name: "Approve & fund escrow" }).click();
    await page.getByText(/Escrow funding transaction submitted/).waitFor({ timeout: 60_000 });
    await page.screenshot({ path: `${output}/funding.png`, animations: "disabled", fullPage: true });

    const participant = await createPage(a);
    await until(participant, `/explore?task=${id}`, () => participant.getByRole("button", { name: "Reserve slot" }).waitFor({ timeout: 2000 }), "the funded task in Explore");
    await noOverflow(participant, "Explore");
    await participant.screenshot({ path: `${output}/marketplace.png`, animations: "disabled" });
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
    await participant.getByRole("button", { name: "Export bundle" }).waitFor();

    const audit = await createPage(primary);
    await audit.goto(`/workspace?view=task&task=${task.id}`);
    await audit.getByRole("tab", { name: "Settlement" }).click();
    await audit.getByText("Paid", { exact: true }).first().waitFor();
    await audit.screenshot({ path: `${output}/review.png`, fullPage: true, animations: "disabled" });
    for (const width of [390, 768]) {
      const small = await createPage(a, { width, height: 844 });
      await small.goto(`/workspace?view=task&task=${id}`);
      await small.getByText("cleaned.csv", { exact: true }).first().waitFor();
      await noOverflow(small, `Task page at ${width}px`);
      await small.screenshot({ path: `${output}/task-${width}.png`, fullPage: true, animations: "disabled" });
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
