import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

const password = "Test-only Vector password 2026!";
const uniqueEmail = (label: string) => `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}@example.test`;
const e2eAdminSessionToken = Buffer.alloc(32, 7).toString("base64url");

async function provisionInvitation(request: APIRequestContext, email: string, origin: string): Promise<string> {
  const headers = { origin, cookie: `vector_pilot_session=${e2eAdminSessionToken}` };
  const invitation = await request.post("/api/pilot/auth/invitations", { data: { email }, headers });
  if (!invitation.ok()) throw new Error(`E2E invitation failed: ${await invitation.text()}`);
  const result = await invitation.json() as { token?: string };
  if (!result.token) throw new Error("E2E invitation response did not include a token");
  return result.token;
}

async function verifySignup(page: Page, request: APIRequestContext, email: string): Promise<void> {
  const mailbox = await request.get(`/api/pilot/auth/e2e-mailbox?email=${encodeURIComponent(email)}`);
  if (!mailbox.ok()) throw new Error(`E2E mailbox read failed: ${await mailbox.text()}`);
  const result = await mailbox.json() as { messages?: Array<{ type: string; url: string }> };
  const message = result.messages?.find(candidate => candidate.type === "email-verification");
  if (!message) throw new Error("E2E mailbox did not contain a verification message");
  const link = new URL(message.url);
  await page.goto(`${link.pathname}${link.search}`);
  await expect(page.getByRole("heading", { name: "From brief to proof." })).toBeVisible();
}

async function signup(page: Page, request: APIRequestContext, email = uniqueEmail("sponsor"), name = "Pilot Sponsor") {
  await page.goto("/workspace");
  const invitationToken = await provisionInvitation(request, email, new URL(page.url()).origin);
  await page.goto(`/workspace?invite=${encodeURIComponent(invitationToken)}`);
  await page.getByRole("tab", { name: "Sign up" }).click();
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email address").fill(email);
  await expect(page.getByLabel(/Invitation token/)).toHaveValue(invitationToken);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Verify your email." })).toBeVisible();
  await verifySignup(page, request, email);
  return email;
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("landing leads to real signup, session restoration, navigation and login", async ({ page, isMobile, request }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName(/Autonomous work\.\s*Accountable by design\./);
  await page.locator('a[href="/workspace"]:visible').first().click();
  await expect(page.getByRole("heading", { name: "Make it your workspace." })).toBeVisible();
  await noOverflow(page);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "highlighted fields" })).toBeVisible();
  const email = await signup(page, request);
  await page.reload();
  await expect(page.getByRole("heading", { name: "From brief to proof." })).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: `test-results/workspace-${test.info().project.name}.png`, fullPage: true });
  if (isMobile) {
    await page.screenshot({ path: "test-results/workspace-mobile-viewport.png" });
    const heading = await page.getByRole("heading", { name: "From brief to proof." }).boundingBox();
    const navigation = await page.getByRole("complementary", { name: "Workspace sidebar" }).boundingBox();
    expect(heading!.y).toBeGreaterThanOrEqual(navigation!.y + navigation!.height);
  }
  const nav = page.getByRole("navigation", { name: "Workspace navigation" });
  await nav.getByRole("link", { name: "Guide" }).click();
  await expect(page.getByRole("heading", { name: /Know what the evidence means/ })).toBeVisible();
  await noOverflow(page);
  await nav.getByRole("link", { name: "Marketplace" }).click();
  await expect(page.getByRole("heading", { name: "Marketplace", exact: true })).toBeVisible();
  await noOverflow(page);
   await nav.getByRole("link", { name: "Pilot records" }).click();
   await expect(page.getByRole("heading", { name: "Pilot records", exact: true })).toBeVisible();
   await nav.getByRole("link", { name: "Network" }).click();
   await expect(page.getByRole("heading", { name: /Work with a/ })).toBeVisible();
   await expect(page.getByRole("tab", { name: /Find briefs/ })).toBeVisible();
   await nav.getByRole("link", { name: "Profile" }).click();
   await expect(page.getByRole("heading", { name: /Your profile/ })).toBeVisible();
   await expect(page.getByRole("heading", { name: "API credentials", exact: true })).toBeVisible();
   await nav.getByRole("link", { name: "Activity" }).click();
  await expect(page.getByRole("heading", { name: "Work leaves a record." })).toBeVisible();
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("a wrong test password");
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "incorrect" })).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "From brief to proof." })).toBeVisible();
});

test("a verified account can recover access with an emailed single-use link", async ({ page, request }) => {
  const email = await signup(page, request);
  await page.getByRole("button", { name: "Log out" }).click();
  await page.getByRole("button", { name: "Forgot your password?" }).click();
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: /Send.*email/i }).click();
  await expect(page.getByRole("status").filter({ hasText: /eligible/i })).toBeVisible();
  const mailbox = await request.get(`/api/pilot/auth/e2e-mailbox?email=${encodeURIComponent(email)}`);
  expect(mailbox.ok()).toBeTruthy();
  const { messages } = await mailbox.json() as { messages: { type: string; url: string }[] };
  const link = new URL(messages.find(item => item.type === "password-reset")!.url);
  await page.goto(link.pathname + link.search);
  await page.getByLabel("New password", { exact: true }).fill(`${password} changed`);
  await page.getByLabel("Confirm new password").fill(`${password} changed`);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByText(/Your password was reset/)).toBeVisible();
  const repeated = await request.post("/api/pilot/auth/reset-password", {
    headers: { origin: new URL(page.url()).origin }, data: { token: link.searchParams.get("reset"), password: `${password} repeated` },
  });
  expect(repeated.status()).toBe(400);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(`${password} changed`);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "From brief to proof." })).toBeVisible();
});

test("keeps a historical pilot draft readable with intake closed", async ({ page, request }) => {
  await signup(page, request);
  const origin = new URL(page.url()).origin;
  const title = `Historical pilot record ${test.info().project.name}`;
  const created = await page.request.post("/api/pilot/tasks", { headers: { origin }, data: {
    title, description: "A historical reference draft retained for inspection.", fixture: "external",
    repoUrl: "https://example.test/fixture", baseCommit: "a".repeat(40), target: "Example.target",
    scopePaths: ["src/Example.sol"], constraints: "Preserve the brief.", minImprovementPct: 10,
    deadline: new Date(Date.now() + 86400_000).toISOString(), maxSubmissions: 5, priceUsd: 100,
    operatorRewardUsd: 50, paymentTerms: "Recorded separately.", reviewTerms: "Historical review.", inviteEmails: [],
  } });
  expect(created.status()).toBe(201);
  const { task } = await created.json();
  await page.goto(`/workspace?view=tasks&task=${task.id}`);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByRole("button", { name: "Publish task" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Submit patch" })).toHaveCount(0);
  for (const action of ["publish", "reserve", "submissions"]) {
    expect((await page.request.post(`/api/pilot/tasks/${task.id}/${action}`, { headers: { origin }, data: {} })).status()).toBe(410);
  }
  const history = await page.request.get(`/api/pilot/tasks/${task.id}`);
  expect(history.ok()).toBe(true);
  expect((await history.json()).task.status).toBe("draft");
});
