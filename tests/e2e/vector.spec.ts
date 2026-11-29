import { test, expect, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { pilotMailto } from "../../components/vector/landing/content";
import { createHash } from "node:crypto";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const password = "Vector browser test password 2026!";
const emailFor = (label: string) => `${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`;
const adminToken = Buffer.alloc(32, 7).toString("base64url");
const runtimeErrors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => { const errors: string[] = []; runtimeErrors.set(page, errors); page.on("pageerror", error => errors.push(error.message)); });
test.afterEach(async ({ page }) => { expect(runtimeErrors.get(page) || [], "Browser runtime errors").toEqual([]); });


async function invite(request: APIRequestContext, origin: string, email: string) {
  const response = await request.post("/api/pilot/auth/invitations", { headers: { origin, cookie: `vector_pilot_session=${adminToken}` }, data: { email } });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).token as string;
}
async function verification(request: APIRequestContext, email: string, type = "email-verification") {
  const response = await request.get(`/api/pilot/auth/e2e-mailbox?email=${encodeURIComponent(email)}`);
  expect(response.ok()).toBeTruthy();
  const { messages } = await response.json();
  const found = [...messages].reverse().find((item: { type: string }) => item.type === type);
  expect(found).toBeTruthy(); return new URL(found.url);
}
async function provision(context: BrowserContext, admin: APIRequestContext, origin: string, role: "sponsor" | "agent" | "reviewer", label: string) {
  const email = emailFor(label); const invitationToken = await invite(admin, origin, email);
  const registration = await context.request.post("/api/pilot/auth/register", { headers: { origin }, data: { name: label, email, password, invitationToken } });
  expect(registration.ok(), await registration.text()).toBeTruthy();
  const user = (await registration.json()).user;
  const link = await verification(context.request, email);
  expect((await context.request.post("/api/pilot/auth/verify-email", { headers: { origin }, data: { token: link.searchParams.get("verify") } })).ok()).toBeTruthy();
  const account = privateKeyToAccount(generatePrivateKey());
  const challengeResponse = await context.request.post("/api/vector/profile/challenge", { headers: { origin }, data: { address: account.address } });
  expect(challengeResponse.ok(), await challengeResponse.text()).toBeTruthy();
  const challenge = await challengeResponse.json();
  const signature = await account.signMessage({ message: challenge.message });
  const profile = await context.request.post("/api/vector/profile", { headers: { origin }, data: { challengeId: challenge.id, signature, role, conflictStatement: `${label}: independent controlled browser test participant with no production affiliation.` } });
  expect(profile.ok(), await profile.text()).toBeTruthy();
  return { user, email, account };
}
async function noOverflow(page: Page) { expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true); }
async function auditAccessibility(page: Page) {
  await page.addScriptTag({ path: "node_modules/axe-core/axe.min.js" });
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (options: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[]; failureSummary: string }[] }[] }> } }).axe;
    return (await axe.run({ runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] } })).violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => ({ target: node.target, reason: node.failureSummary })) }));
  });
  expect(violations.length, JSON.stringify(violations, null, 2)).toBe(0);
}


test("landing traces the reference patch from its terms to human review", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName("See the work before you pay.");
  const access = page.getByRole("link", { name: "Request pilot access", exact: true });
  await expect(access).toHaveCount(3);
  for (const link of await access.all()) await expect(link).toHaveAttribute("href", pilotMailto);
  await page.getByRole("link", { name: "See how it works" }).click();
  await expect(page).toHaveURL(/#workflow$/);

  const recorded = await request.get("/examples/gas-target/result.json");
  const evidence = await recorded.json();
  expect(evidence.outcome).toBe("passed");
  const aggregate = evidence.metrics.find((metric: { name: string }) => metric.name === "Aggregate fixed calls");
  await expect(page.getByText(aggregate.improvementPct.toFixed(2) + "% less gas")).toBeVisible();
  await noOverflow(page);
  await auditAccessibility(page);

  await page.locator("label[for='trace-terms']").click();
  await expect(page.getByText(/Save at least 10% gas/)).toBeVisible();
  await page.getByRole("radio", { name: /Terms/ }).press("ArrowRight");
  await expect(page.getByText("Inspect the patch.")).toBeVisible();
  const patchLink = page.getByRole("link", { name: "Download the patch" });
  const patch = await request.get((await patchLink.getAttribute("href"))!);
  expect(createHash("sha256").update(await patch.body()).digest("hex")).toBe(evidence.artifactHash);
  await page.locator("label[for='trace-decision']").click();
  await expect(page.locator("#record-decision").getByText("Backup reviewer", { exact: true })).toBeVisible();
  await expect(page.locator("#record-decision").getByText("Final timeout", { exact: true })).toBeVisible();
  await expect(page.getByText("Who can join?", { exact: true })).toBeVisible();
  await expect(page.getByText(/Request pilot access by email/)).toBeVisible();
  await page.locator(".admin-panel summary").click();
  await page.getByRole("link", { name: /Enter workspace/ }).click();
  await expect(page).toHaveURL(/\/workspace$/);
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
});

test("invitation, verification, navigation, token revocation and account recovery persist", async ({ page, request, baseURL }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: /legacy simulation/i })).toHaveCount(0);
  await page.getByRole("link", { name: "Open workspace", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await noOverflow(page);
  await page.getByLabel("Email address").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
  await page.screenshot({ path: test.info().outputPath("vector-auth.png"), fullPage: true });
  await auditAccessibility(page);
  const email = emailFor("browser-account"); const invitationToken = await invite(request, baseURL!, email);
  await page.goto(`/workspace?invite=${invitationToken}`);
  await expect(page.getByRole("heading", { name: "Accept your invitation." })).toBeVisible();
  await expect(page.getByLabel("Invitation token")).toHaveValue(invitationToken);
  await page.getByLabel("Your name").fill("Workspace Browser Participant");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox." })).toBeVisible();
  const verify = await verification(request, email);
  await page.goto(`${verify.pathname}${verify.search}`);
  await expect(page.getByRole("heading", { name: "Good work starts here." })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Good work starts here." })).toBeVisible();
  await noOverflow(page);
  const nav = page.getByRole("navigation", { name: "Workspace navigation" });
  await nav.getByRole("link", { name: "Settings", exact: true }).click();
  const walletAccount = privateKeyToAccount(generatePrivateKey());
  await page.exposeFunction("signVectorTestMessage", (raw: `0x${string}`) => walletAccount.signMessage({ message: { raw } }));
  await page.evaluate(address => {
    const target = window as unknown as { ethereum: { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> }; signVectorTestMessage: (raw: string) => Promise<string> };
    target.ethereum = { request: async ({ method, params }) => {
      if (method === "eth_requestAccounts") return [address];
      if (method === "personal_sign") return target.signVectorTestMessage(String(params?.[0]));
      throw new Error(`Unsupported test wallet method: ${method}`);
    } };
  }, walletAccount.address);
  await page.getByLabel("Participation role").selectOption("sponsor");
  await page.getByLabel("Affiliation and conflict-of-interest statement").fill("Independent browser test sponsor; no production affiliation or participant relationships.");
  await page.getByRole("button", { name: "Sign and save profile" }).click();
  await expect(page.getByText("Wallet ownership verified and participation profile saved.")).toBeVisible();
  await expect(page.getByText(walletAccount.address.toLowerCase(), { exact: true })).toBeVisible();
  await page.getByLabel("Token name").fill("Browser test runtime");
  await page.getByRole("button", { name: "Create API token" }).click();
  await expect(page.getByText("Copy this token now. It is shown only once.")).toBeVisible();
  const secret = await page.locator("pre").filter({ hasText: "vec_" }).textContent();
  expect((await request.get("/api/vector/bootstrap", { headers: { authorization: `Bearer ${secret}` } })).ok()).toBeTruthy();
  await page.getByRole("button", { name: "Hide token" }).click();
  await page.getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(page.getByText("Token revoked. It can no longer access the API.")).toBeVisible();
  expect((await request.get("/api/vector/bootstrap", { headers: { authorization: `Bearer ${secret}` } })).status()).toBe(401);
  await nav.getByRole("link", { name: "Workflow guide" }).click();
  await expect(page.getByRole("heading", { name: "From frozen rules to a final outcome." })).toBeVisible();
  await nav.getByRole("link", { name: "Review queue" }).click();
  await expect(page.getByRole("heading", { name: "No review assignments yet." })).toBeVisible();
  await nav.getByRole("link", { name: "Activity", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Every step, on the record." })).toBeVisible();
  await noOverflow(page);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await page.getByRole("button", { name: "Forgot your password?" }).click();
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send recovery email" }).click();
  await expect(page.getByRole("status")).toContainText("If the account is eligible");
  const reset = await verification(request, email, "password-reset");
  await page.goto(`${reset.pathname}${reset.search}`);
  await page.getByLabel("New password", { exact: true }).fill(`${password} changed`);
  await page.getByLabel("Confirm new password").fill(`${password} changed`);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("Password updated. Sign in using your new password.")).toBeVisible();
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(`${password} changed`);
  await page.getByRole("button", { name: "Sign in", exact: true }).last().click();
  await expect(page.getByRole("heading", { name: "Good work starts here." })).toBeVisible();
});

test("a committed draft is persisted and stays unfunded until setup and reviewer consent", async ({ page, browser, request, baseURL }) => {
  const sponsor = await provision(page.context(), request, baseURL!, "sponsor", "Draft Sponsor");
  const contexts = await Promise.all([browser.newContext({ baseURL }), browser.newContext({ baseURL }), browser.newContext({ baseURL })]);
  try {
    const agent = await provision(contexts[0], request, baseURL!, "agent", "Patch Operator");
    const primary = await provision(contexts[1], request, baseURL!, "reviewer", "Primary Reviewer");
    const backup = await provision(contexts[2], request, baseURL!, "reviewer", "Backup Reviewer");
    await page.goto("/workspace?create=task");
    await page.getByLabel("Task title").fill("Committed browser verification task");
    await page.getByLabel("Description and intended outcome").fill("Optimize the committed Solidity source while retaining the fixed reference behavior and matching the declared acceptance criteria.");
    await page.getByLabel("Submission cutoff").fill(new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16));
    await page.getByLabel("Reserved agent").selectOption(agent.user.id);
    await page.getByLabel("Primary reviewer", { exact: true }).selectOption(primary.user.id);
    await page.getByLabel("Backup reviewer", { exact: true }).selectOption(backup.user.id);
    await page.getByLabel("Agent reward (Test USDC)").fill("12.25");
    await page.getByRole("button", { name: "Create committed draft" }).click();
    await expect(page.getByRole("heading", { name: "Committed browser verification task", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "2. Fund and publish" })).toBeDisabled();
    await expect(page.getByText("12.25 Test USDC", { exact: false }).first()).toBeVisible();
    await noOverflow(page);
    const taskId = new URL(page.url()).searchParams.get("task")!;
    const taskResponse = await page.request.get(`/api/vector/tasks/${taskId}`);
    const originalDetail = await taskResponse.json();
    const { task } = originalDetail;
    expect(task.ownerId).toBe(sponsor.user.id);
    expect(task.manifest.settlement.rewardAtomic).toBe("12250000");
    const reviewerPage = await contexts[1].newPage();
    await reviewerPage.goto(`/workspace?task=${taskId}`);
    const consent = reviewerPage.getByRole("button", { name: "Consent to assignment" });
    await expect(consent).toBeDisabled();
    await reviewerPage.getByRole("checkbox").check();
    await consent.click();
    await expect(reviewerPage.getByText("Your consent to the committed task and review terms is recorded.")).toBeVisible();
    expect((await contexts[2].request.post(`/api/vector/tasks/${taskId}/consent`, { headers: { origin: baseURL! }, data: { manifestHash: task.manifestHash } })).ok()).toBeTruthy();
    await page.reload();
    await expect(page.getByText("Consented", { exact: true })).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath("vector-task.png"), fullPage: true });
    await auditAccessibility(page);
    const bundle = await page.request.get(`/api/vector/tasks/${taskId}/bundle`);
    expect(bundle.ok()).toBeTruthy();
    const manifestDownload = page.waitForEvent("download");
    await page.getByRole("link", { name: "Export manifest" }).click();
    const manifestFile = await manifestDownload;
    const stream = await manifestFile.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
    expect(`0x${createHash("sha256").update(Buffer.concat(chunks)).digest("hex")}`).toBe(task.manifestHash);
    await page.getByRole("button", { name: "Evidence", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Evidence begins with a submitted artifact." })).toBeVisible();
    await page.getByRole("button", { name: "Settlement", exact: true }).click();
    await expect(page.getByText("No transactions recorded for this task.")).toBeVisible();
    await page.getByRole("button", { name: "History", exact: true }).click();
    const historyDownload = page.waitForEvent("download");
    await page.getByRole("link", { name: "Export task history" }).click();
    const historyStream = await (await historyDownload).createReadStream();
    const historyChunks: Buffer[] = [];
    for await (const chunk of historyStream!) historyChunks.push(Buffer.from(chunk));
    const history = JSON.parse(Buffer.concat(historyChunks).toString());
    expect(history.taskId).toBe(task.id);
    expect(history.manifestHash).toBe(task.manifestHash);
    expect(history.consents).toHaveLength(2);
    await noOverflow(page);


  } finally { await Promise.all(contexts.map(context => context.close())); }
});


test("settlement controls follow confirmed-chain deadlines and verification state (display fixtures)", async ({ page, browser, request, baseURL }) => {
  await provision(page.context(), request, baseURL!, "sponsor", "Control Sponsor");
  const contexts = await Promise.all([browser.newContext({ baseURL }), browser.newContext({ baseURL }), browser.newContext({ baseURL })]);
  try {
    const agent = await provision(contexts[0], request, baseURL!, "agent", "Control Agent");
    const primary = await provision(contexts[1], request, baseURL!, "reviewer", "Control Primary");
    const backup = await provision(contexts[2], request, baseURL!, "reviewer", "Control Backup");
    const created = await page.request.post("/api/vector/tasks", { headers: { origin: baseURL! }, data: {
      title: "Settlement display regression fixture", description: "Controlled task to check display eligibility at confirmed chain deadlines.",
      deadline: new Date(Date.now() + 86400000).toISOString(), minImprovementPct: 20,
      rewardAtomic: "1000000", primaryFeeAtomic: "0", backupFeeAtomic: "0", agentId: agent.user.id,
      primaryReviewerId: primary.user.id, backupReviewerId: backup.user.id,
    } });
    expect(created.ok(), await created.text()).toBeTruthy();
    const taskId = (await created.json()).task.id as string;
    const originalDetail = await (await page.request.get(`/api/vector/tasks/${taskId}`)).json();
    await page.goto(`/workspace?task=${taskId}`);
    // Display-only regression cases. Actual signed settlement paths run in the
    // separate HTTP/CLI/Anvil workflow smoke, not these browser response fixtures.
    const synthetic = structuredClone(originalDetail);
    const start = Date.now() + 86400000;
    synthetic.task.manifest.deadlines = Object.fromEntries(["submission", "verification", "proposal", "challenge", "primary", "backup"].map((stage, index) => [stage, new Date(start + index * 60000).toISOString()]));
    synthetic.task.status = "reserved";
    synthetic.task.chain = { escrowId: "1", blockNumber: "10", blockHash: `0x${"ab".repeat(32)}`, timestamp: new Date(start + 360000).toISOString(), status: 1, reserved: true, submitted: false, verification: 0, challenged: false, proposal: 0, primaryReviewed: false, backupReviewed: false };
    synthetic.phase = "timeout";
    await page.route(`**/api/vector/tasks/${taskId}`, route => route.fulfill({ json: synthetic }));
    await page.reload();
    await page.getByRole("button", { name: "Settlement", exact: true }).click();
    await expect(page.getByRole("button", { name: "Refund: no on-chain submission" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Finalize unresolved timeout refund" })).toHaveCount(0);
    synthetic.task.syncError = "Stored status may be stale; reconcile before signing.";
    await page.reload();
    await page.getByRole("button", { name: "Settlement", exact: true }).click();
    await expect(page.getByRole("button", { name: "Refund: no on-chain submission" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Refresh chain" })).toBeEnabled();
    delete synthetic.task.syncError;
    synthetic.task.status = "submitted";
    synthetic.task.chain.submitted = true;
    synthetic.task.chain.timestamp = new Date(start + 90000).toISOString();
    synthetic.phase = "proposal";
    await page.reload();
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await expect(page.getByText(/A sponsor proposal requires a conclusive verification attestation/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign and record proposal" })).toHaveCount(0);
    synthetic.task.chain.verification = 2;
    await page.reload();
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await page.getByLabel("Proposed outcome").selectOption("refund");
    await expect(page.getByRole("button", { name: "Sign and record proposal" })).toBeEnabled();
    synthetic.task.chain.timestamp = new Date(start + 150000).toISOString();
    synthetic.phase = "challenge";
    await page.reload();
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign and record proposal" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign and record challenge" })).toBeVisible();
  } finally { await Promise.all(contexts.map(context => context.close())); }
});

test("legacy entry points resolve to the canonical workspace without demo identities", async ({ page }) => {
  for (const route of ["/arena", "/agents", "/escrows", "/activity", "/settings"]) {
    await page.goto(route);
    await expect(page).toHaveURL(/\/workspace\?view=/);
    await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
    await expect(page.getByText(/seeded balance|demo wallet|simulation/i)).toHaveCount(0);
  }
  await page.keyboard.press("Tab");
  await noOverflow(page);
});
