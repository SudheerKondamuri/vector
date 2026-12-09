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

async function mailboxLink(request: APIRequestContext, email: string, type: string) {
  const mailbox = await request.get(`/api/pilot/auth/e2e-mailbox?email=${encodeURIComponent(email)}`);
  if (!mailbox.ok()) throw new Error(`E2E mailbox read failed: ${await mailbox.text()}`);
  const { messages } = await mailbox.json() as { messages?: Array<{ type: string; url: string }> };
  const message = messages?.find(candidate => candidate.type === type);
  if (!message) throw new Error(`E2E mailbox did not contain a ${type} message`);
  return new URL(message.url);
}

const workspaceHeading = (page: Page) => page.getByRole("heading", { name: "Workspace", exact: true, level: 1 });

/** Signs up through an invitation link, then verifies the email from the gate the new account lands on. */
async function signup(page: Page, request: APIRequestContext, email = uniqueEmail("sponsor"), name = "Pilot Sponsor") {
  await page.goto("/workspace");
  const invitationToken = await provisionInvitation(request, email, new URL(page.url()).origin);
  await page.goto(`/workspace?invite=${encodeURIComponent(invitationToken)}`);
  await expect(page.getByRole("heading", { name: "Create account" })).toBeVisible();
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Email").fill(email);
  await expect(page.getByLabel(/Invitation token/)).toHaveValue(invitationToken);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Verify your email" })).toBeVisible();
  const link = await mailboxLink(request, email, "email-verification");
  await page.goto(`${link.pathname}${link.search}`);
  await expect(page.getByLabel("Verification token")).toHaveValue(link.searchParams.get("verify")!);
  await page.getByRole("button", { name: "Verify email" }).click();
  await expect(workspaceHeading(page)).toBeVisible();
  return email;
}

async function signOut(page: Page) {
  await page.locator(".va-account-trigger").click();
  await page.getByRole("menu").getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign in to Vector" })).toBeVisible();
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("landing leads to real signup, session restoration, navigation and login", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName(/Autonomous work\.\s*Accountable by design\./);
  await page.locator('a[href="/workspace"]:visible').first().click();
  await expect(page.getByRole("heading", { name: "Sign in to Vector" })).toBeVisible();
  await noOverflow(page);
  const email = await signup(page, request);
  await page.reload();
  await expect(workspaceHeading(page)).toBeVisible();
  if (process.env.VECTOR_M2_BROWSER_DATABASE_URL) {
    // A new account sees the first-run checklist: email is verified, the wallet and a first task are still to do.
    await expect(page.getByRole("heading", { name: /Get started · 2 steps left/ })).toBeVisible();
  } else {
    // Without PostgreSQL the competitive workspace says so instead of showing an empty or broken task list.
    await expect(page.getByRole("heading", { name: "Competitive workspace storage is offline" })).toBeVisible();
  }
  await noOverflow(page);
  await page.screenshot({ path: `test-results/workspace-${test.info().project.name}.png`, fullPage: true });

  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  await nav.getByRole("link", { name: "Explore" }).click();
  await expect(page.getByRole("heading", { name: "Explore", exact: true })).toBeVisible();
  await noOverflow(page);
  await nav.getByRole("link", { name: "Developers" }).click();
  await expect(page.getByRole("heading", { name: "Developers", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Create scoped credential" })).toBeVisible();
  await noOverflow(page);
  await nav.getByRole("link", { name: "Workspace" }).click();
  await page.getByRole("tab", { name: "Account & wallet" }).click();
  await expect(page.getByRole("heading", { name: "Settlement wallet" })).toBeVisible();

  await signOut(page);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("a wrong test password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(workspaceHeading(page)).toBeVisible();
});

test("a verified account can recover access with an emailed single-use link", async ({ page, request }) => {
  const email = await signup(page, request);
  await signOut(page);
  await page.getByRole("button", { name: "Forgot password" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send recovery email" }).click();
  await expect(page.getByRole("status")).toBeVisible();
  const link = await mailboxLink(request, email, "password-reset");
  await page.goto(link.pathname + link.search);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill(`${password} changed`);
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Password updated/ })).toBeVisible();
  const repeated = await request.post("/api/pilot/auth/reset-password", {
    headers: { origin: new URL(page.url()).origin }, data: { token: link.searchParams.get("reset"), password: `${password} repeated` },
  });
  expect(repeated.status()).toBe(400);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(`${password} changed`);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(workspaceHeading(page)).toBeVisible();
});

test("retired pilot writes stay refused while historical records remain readable", async ({ page }) => {
  // The draft is seeded in playwright.config.ts (JSON storage) for the seeded administrator, because legacy intake is closed.
  test.skip(Boolean(process.env.VECTOR_M2_BROWSER_DATABASE_URL), "The historical draft is seeded in JSON storage; this run uses PostgreSQL storage.");
  await page.goto("/workspace");
  const origin = new URL(page.url()).origin;
  await page.context().addCookies([{ name: "vector_pilot_session", value: e2eAdminSessionToken, url: origin }]);
  const taskId = "4f1c8d2e-9a3b-4c5d-8e7f-0a1b2c3d4e5f";
  const refused = await page.request.post("/api/pilot/tasks", { headers: { origin }, data: {} });
  expect(refused.status()).toBe(410);
  expect((await refused.json()).code).toBe("legacy-retired");
  for (const action of ["publish", "reserve", "submissions"]) {
    expect((await page.request.post(`/api/pilot/tasks/${taskId}/${action}`, { headers: { origin }, data: {} })).status()).toBe(410);
  }
  const history = await page.request.get(`/api/pilot/tasks/${taskId}`);
  expect(history.ok()).toBe(true);
  expect((await history.json()).task).toMatchObject({ status: "draft", title: "Historical pilot record" });
});
