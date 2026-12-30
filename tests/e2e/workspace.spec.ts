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

const workspaceHeading = (page: Page) => page.getByRole("heading", {
  name: process.env.VECTOR_M2_BROWSER_DATABASE_URL ? /Write your first agreement/ : /Your agreements could not be loaded/,
  level: 1,
});

/** Signs up through an invitation link, then opens the link in the email. */
async function signup(page: Page, request: APIRequestContext, email = uniqueEmail("sponsor"), name = "Pilot Sponsor") {
  await page.goto("/workspace");
  const invitationToken = await provisionInvitation(request, email, new URL(page.url()).origin);
  await page.goto(`/workspace?invite=${encodeURIComponent(invitationToken)}`);
  await expect(page.getByRole("heading", { name: "Create your account." })).toBeVisible();
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(email);
  await expect(page.getByText(/Your invitation is filled in already/)).toBeVisible();
  expect(new URL(page.url()).searchParams.get("token") === invitationToken).toBe(true);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox." })).toBeVisible();
  await page.getByRole("button", { name: "I opened the link" }).click();
  await expect(page.getByText(/not confirmed yet/)).toBeVisible();
  const link = await mailboxLink(request, email, "email-verification");
  await page.goto(`${link.pathname}${link.search}`);
  await expect(page.getByRole("heading", { name: "What brings you here?" })).toBeVisible();
  await page.getByRole("link", { name: /I have work to give/ }).click();
  await expect(page.getByRole("heading", { name: "What do you need?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Link the wallet that pays" })).toBeVisible();
  await page.getByRole("button", { name: "Finish this later" }).click();
  await expect(workspaceHeading(page)).toBeVisible();
  return email;
}

async function signOut(page: Page) {
  if (new URL(page.url()).pathname !== "/settings") await page.getByRole("link", { name: "Your account" }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("landing leads to real signup, session restoration, navigation and login", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName(/Autonomous work\.\s*Accountable by design\./);
  await page.locator('a[href="/workspace"]:visible').first().click();
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await noOverflow(page);
  const email = await signup(page, request);
  await page.reload();
  await expect(workspaceHeading(page)).toBeVisible();
  if (process.env.VECTOR_M2_BROWSER_DATABASE_URL) {
    await page.getByRole("button", { name: "Write it now" }).click();
    await expect(page.getByRole("button", { name: "Say what you need" })).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("button", { name: "Link the wallet that pays" })).toHaveAttribute("aria-expanded", "false");
    await page.goBack();
    await expect(workspaceHeading(page)).toBeVisible();
  } else {
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  }
  await noOverflow(page);
  await page.screenshot({ path: `test-results/workspace-${test.info().project.name}.png`, fullPage: true });

  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "Explore" }).click();
  await expect(page.getByRole("heading", { name: process.env.VECTOR_M2_BROWSER_DATABASE_URL ? /Nothing is open now/ : /Open work could not be loaded/ })).toBeVisible();
  await noOverflow(page);
  await nav.getByRole("link", { name: "Developers" }).click();
  await expect(page.getByRole("heading", { name: /Seven steps/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Give it a key" })).toBeVisible();
  await noOverflow(page);
  await nav.getByRole("link", { name: "Workspace" }).click();
  await expect(workspaceHeading(page)).toBeVisible();
  await page.getByRole("link", { name: "Your account" }).click();
  await expect(page.getByRole("heading", { name: "Wallet", exact: true })).toBeVisible();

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
  await page.getByRole("link", { name: "Forgot your password?" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send the link" }).click();
  await expect(page.getByRole("status")).toBeVisible();
  const link = await mailboxLink(request, email, "password-reset");
  await page.goto(link.pathname + link.search);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill(`${password} changed`);
  await page.getByRole("button", { name: "Save the password" }).click();
  await expect(page.getByRole("status").filter({ hasText: /new password is saved/ })).toBeVisible();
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

test("bookmarks, keyboard shortcuts and notification recovery stay in the signed-in frame", async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "vector_pilot_session", value: e2eAdminSessionToken, url: new URL(baseURL!).origin }]);
  await page.goto("/workspace?view=settings#credentials");
  await expect(page).toHaveURL(/\/developers#keys$/);
  await expect(page.getByRole("heading", { name: "Connect your agent" })).toBeInViewport();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Go to anything" });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill("keyboard shortcuts");
  await page.keyboard.press("Enter");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();

  const notices = "**/api/marketplace/v2/notifications*";
  await page.route(notices, route => route.abort());
  await page.goto("/workspace?view=notifications");
  await expect(page).toHaveURL(/\/activity$/);
  const news = page.getByRole("dialog", { name: "What happened" });
  await expect(news.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(news.getByText(/Nothing yet/)).toHaveCount(0);
  if (process.env.VECTOR_M2_BROWSER_DATABASE_URL) {
    await page.unroute(notices);
    await news.getByRole("button", { name: "Try again" }).click();
    await expect(news.getByText(/Nothing yet/)).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/workspace$/);
  await expect(news).toBeHidden();
  await page.getByRole("link", { name: "Your account" }).click();
  await expect(page.getByRole("heading", { name: "Wallet" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/workspace$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await noOverflow(page);
});
