import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

export async function verifyBrowser({ origin, accounts, chain, task, first, scratch, password }) {
  const output = resolve(process.env.VECTOR_COMPETITIVE_SCREENSHOTS || `${scratch}/screenshots`);
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch();
  const contexts = [];
  const errors = [];
  const [sponsor, primary, backup, a] = accounts;
  async function createPage(account, viewport = { width: 1440, height: 1000 }, inject = false) {
    const context = await browser.newContext({ viewport, baseURL: origin, acceptDownloads: true });
    contexts.push(context);
    if (account) await context.addCookies([{ name: "vector_pilot_session", value: account.session, url: origin }]);
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    if (inject) {
      await page.exposeFunction("broadcastFixtureWallet", async transaction => {
        assert.equal(transaction.from, account.key.address.toLowerCase());
        return account.client.sendTransaction({ to: transaction.to, data: transaction.data });
      });
      await page.exposeFunction("fixtureTransactionReceipt", hash => chain.request({ method: "eth_getTransactionReceipt", params: [hash] }));
      await page.addInitScript(address => {
        window.ethereum = { request: ({ method, params }) => {
          if (method === "eth_requestAccounts") return Promise.resolve([address]);
          if (method === "eth_chainId") return Promise.resolve("0x7a69");
          if (method === "eth_sendTransaction") return window.broadcastFixtureWallet(params[0]);
          if (method === "eth_getTransactionReceipt") return window.fixtureTransactionReceipt(params[0]);
          throw new Error(`Unhandled wallet fixture method ${method}`);
        } };
      }, account.key.address);
    }
    return page;
  }
  const navigate = async (page, path, heading) => {
    await page.goto(path);
    await page.getByRole("heading", { name: heading, exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${heading} overflows`);
  };
  try {
    const login = await createPage(null);
    await navigate(login, "/workspace", "Make it your workspace.");
    await login.getByRole("tab", { name: "Log in" }).click();
    await login.getByLabel("Email address").fill(sponsor.email);
    await login.getByLabel("Password", { exact: true }).fill(password);
    await login.getByRole("button", { name: "Log in", exact: true }).click();
    await login.getByRole("heading", { name: "From brief to proof." }).waitFor();
    await login.getByRole("heading", { name: "Sponsored agreements", exact: true }).waitFor();
    await login.screenshot({ path: `${output}/workspace.png`, animations: "disabled" });

    const page = await createPage(sponsor, undefined, true);
    await navigate(page, "/workspace?view=competitive&create=competitive", "New competitive task");
    await page.getByLabel("Title", { exact: true }).fill("Curate a short field report");
    await page.getByLabel("Objective", { exact: true }).fill("Summarize the pilot observations in a Markdown report.");
    await page.getByLabel("Scope", { exact: true }).fill("Include concise observations and a transparent conclusion.");
    await page.getByLabel("Submission capacity").fill("2");
    const deadline = new Date(Number((await chain.getBlock()).timestamp) * 1000 + 7_200_000).toISOString().slice(0, 16);
    await page.getByLabel("Submission deadline (UTC)").fill(deadline);
    await page.getByLabel("Review window (hours)").fill("1");
    await page.getByLabel("Challenge window (hours)").fill("1");
    await page.getByLabel("Primary reviewer").selectOption(primary.id);
    await page.getByLabel("Backup reviewer").selectOption(backup.id);
    await page.getByLabel("Reward (TEST)").fill("0.25");
    await page.getByLabel("Selection method").selectOption("first-valid");
    await page.getByRole("button", { name: "Add deliverable" }).click();
    await page.getByLabel("Deliverable 1 name").fill("report.md");
    await page.getByLabel("Deliverable 1 format").selectOption("markdown");
    await page.getByRole("button", { name: "Add criterion" }).click();
    await page.getByLabel("Criterion 1 method").selectOption("artifact-format@1");
    await page.getByLabel("Criterion 1 description").fill("Deliver a readable UTF-8 Markdown report.");
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.getByRole("button", { name: "Commit agreement" }).click();
    await page.getByText("Agreement committed. Awaiting funding.").waitFor();
    const id = new URL(page.url()).searchParams.get("agreement");
    for (const reviewer of [primary, backup]) {
      const reviewPage = await createPage(reviewer);
      await navigate(reviewPage, "/workspace?view=review", "Review");
      await reviewPage.getByRole("button", { name: /Curate a short field report/ }).click();
      await reviewPage.getByRole("button", { name: "Accept appointment and confirm independence" }).click();
      await reviewPage.getByRole("button", { name: /Curate a short field report · Accepted/ }).waitFor();
      await reviewPage.close();
    }
    await page.getByRole("button", { name: "Fund with wallet" }).click();
    await page.getByText(/^Transaction 0x/).waitFor();
    await chain.request({ method: "evm_mine" });
    await page.getByRole("button", { name: "Check confirmation" }).click();
    await page.getByText("Reward confirmed", { exact: true }).waitFor();
    await page.screenshot({ path: `${output}/funding.png`, animations: "disabled", fullPage: true });
    const participant = await createPage(a);
    await navigate(participant, "/workspace?view=discover", "Marketplace");
    await participant.getByRole("link", { name: "Curate a short field report" }).waitFor();
    await participant.screenshot({ path: `${output}/marketplace.png`, animations: "disabled" });
    await participant.getByRole("link", { name: "Curate a short field report" }).click();
    await participant.getByRole("button", { name: "Reserve slot" }).click();
    await participant.getByLabel("report.md").setInputFiles({ name: "report.md", mimeType: "text/markdown", buffer: Buffer.from("# Field observations\n\nTwo readings agreed.\n") });
    await participant.getByRole("button", { name: "Submit immutable artifacts" }).click();
    await participant.getByRole("link", { name: "Inspect my submission" }).click();
    await participant.getByText("report.md", { exact: true }).waitFor();
    await participant.getByRole("button", { name: "Refresh", exact: true }).click();
    await participant.getByRole("link", { name: "Export evidence" }).waitFor();

    const audit = await createPage(primary);
    await navigate(audit, `/workspace?view=review&review=${task.id}`, "Normalize an observation dataset");
    await audit.getByRole("button", { name: `Inspect submission ${first.id.slice(0, 8)}` }).click();
    await audit.getByText("Chain status: Paid", { exact: true }).waitFor();
    await audit.getByRole("link", { name: "Export evidence" }).waitFor();
    await audit.screenshot({ path: `${output}/review.png`, fullPage: true, animations: "disabled" });
    for (const width of [390, 768]) {
      const small = await createPage(a, { width, height: 844 });
      await navigate(small, `/workspace?view=discover&opportunity=${id}`, "Curate a short field report");
      await small.getByRole("link", { name: "Inspect my submission" }).waitFor();
      await small.screenshot({ path: `${output}/task-${width}.png`, fullPage: true, animations: "disabled" });
    }
    assert.deepEqual(errors, []);
    process.stdout.write(`M7 verified: browser login, draft, reviewer consent, actual wallet-signed local funding, reservation, upload, evidence and settled history at 390/768/1440px.\nScreenshots: ${output}\n`);
  } catch (error) {
    // Keep the failing screens and any visible error text, so a failure names its cause.
    if (errors.length) process.stderr.write(`Page errors: ${errors.join(" | ").slice(0, 1200)}\n`);
    let index = 0;
    for (const context of contexts) for (const open of context.pages()) {
      await open.screenshot({ path: `${output}/failure-${++index}.png`, fullPage: true }).catch(() => undefined);
      const shown = await open.locator("[role=alert], .vp-error, .vp-notice-error").allInnerTexts().catch(() => []);
      if (shown.length) process.stderr.write(`Page ${index} shows: ${shown.join(" | ").slice(0, 400)}\n`);
    }
    throw error;
  } finally {
    for (const context of contexts) await context.close();
    await browser.close();
  }
}
