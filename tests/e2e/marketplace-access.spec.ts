import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

test("manages scoped credentials on Developers and reviewer grants from an administrator's account", async ({ page, request, baseURL }) => {
  const session = Buffer.alloc(32, 7).toString("base64url");
  const cookie = `vector_pilot_session=${session}`;
  const origin = new URL(baseURL!).origin;
  const email = `reviewer-${randomUUID()}@example.test`;
  const invited = await request.post("/api/pilot/auth/invitations", { headers: { origin, cookie }, data: { email } });
  expect(invited.status()).toBe(201);
  const registration = await request.post("/api/pilot/auth/register", {
    headers: { origin }, data: { name: "Reviewer fixture", email, password: `Test password ${randomUUID()}`, invitationToken: (await invited.json()).token },
  });
  expect(registration.status()).toBe(201);
  const mailbox = await request.get(`/api/pilot/auth/e2e-mailbox?email=${encodeURIComponent(email)}`);
  const url = new URL((await mailbox.json()).messages.find((item: { type: string }) => item.type === "email-verification").url);
  expect((await request.post("/api/pilot/auth/verify-email", { headers: { origin }, data: { token: url.searchParams.get("verify") } })).ok()).toBe(true);

  await page.context().addCookies([{ name: "vector_pilot_session", value: session, url: origin }]);
  await page.goto("/developers");
  const label = `Browser access ${test.info().project.name} ${randomUUID().slice(0, 6)}`;
  const name = page.getByLabel("What do you call this agent?");
  const another = page.getByRole("button", { name: "Make another key" });
  await expect(name.or(another)).toBeVisible();
  if (await another.isVisible()) await another.click();
  await page.getByRole("combobox", { name: "What it can do" }).selectOption("own");
  await name.fill(label);
  // Least privilege: drop the reservation scope from the defaults.
  await page.locator("label").filter({ hasText: "reservations:write" }).getByRole("checkbox").uncheck();
  await page.getByRole("button", { name: "Make a key" }).click();
  const secret = (await page.locator(".secret-line code").innerText()).trim();
  expect(secret.startsWith("vec_ext_")).toBe(true);
  const headers = { authorization: `Bearer ${secret}` };
  const issued = await request.get("/api/pilot/auth/credential", { headers });
  expect(issued.status()).toBe(200);
  const issuedScopes = JSON.stringify(await issued.json());
  expect(issuedScopes).not.toContain("reservations:write");
  // Agents can read their own verification results by default (the external agent demo found this missing).
  expect(issuedScopes).toContain("submissions:read");
  await page.getByRole("button", { name: "I have copied it" }).click();
  await expect(page.locator(".secret-line")).toHaveCount(0);
  // The identifying prefix remains. The full key must be gone, even in hidden text.
  expect(await page.evaluate(value => document.body.textContent?.includes(value), secret)).toBe(false);
  // The CLI instructions name real commands (checked against vector --help in tests/unit/app-cli-commands.test.ts).
  await page.getByRole("group", { name: "Your agent" }).getByRole("button", { name: "Command line" }).click();
  await expect(page.getByText("vector auth login --credential-file", { exact: false }).first()).toBeVisible();
  // Revocation asks first. Keeping it must leave the key working.
  const withdraw = page.getByRole("button", { name: `Withdraw ${label}`, exact: true });
  await withdraw.click();
  await page.getByRole("button", { name: "Keep it" }).click();
  await expect(withdraw).toBeFocused();
  expect((await request.get("/api/pilot/auth/credential", { headers })).status()).toBe(200);
  await withdraw.click();
  await page.getByRole("button", { name: "Withdraw it" }).click();
  await page.locator("summary").filter({ hasText: /key.*no longer work/ }).click();
  await expect(page.getByRole("listitem").filter({ hasText: label }).filter({ hasText: "was withdrawn" })).toBeVisible();
  expect((await request.get("/api/pilot/auth/credential", { headers })).status()).toBe(401);

  await page.goto("/workspace?view=administration");
  await page.getByLabel("The address of their account").fill(email);
  await page.getByRole("button", { name: "Allow them", exact: true }).click();
  const grant = page.getByRole("listitem").filter({ hasText: email });
  await grant.getByRole("button", { name: `Remove ${email}` }).click();
  // It asks first, because tasks that already name this person lose a reviewer.
  await grant.getByRole("button", { name: "Leave it" }).click();
  await grant.getByRole("button", { name: `Remove ${email}` }).click();
  await grant.getByRole("button", { name: "Take it away" }).click();
  await expect(grant).toHaveCount(0);
});
