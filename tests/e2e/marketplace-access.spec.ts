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
  await page.getByLabel("Credential label").fill(label);
  // Least privilege: drop the reservation scope from the defaults.
  await page.locator("label").filter({ hasText: "reservations:write" }).getByRole("checkbox").uncheck();
  await page.getByRole("button", { name: "Create API credential" }).click();
  const secret = (await page.locator("code").filter({ hasText: /^vec_ext_/ }).innerText()).trim();
  expect(secret.startsWith("vec_ext_")).toBe(true);
  const headers = { authorization: `Bearer ${secret}` };
  const issued = await request.get("/api/pilot/auth/credential", { headers });
  expect(issued.status()).toBe(200);
  const issuedScopes = JSON.stringify(await issued.json());
  expect(issuedScopes).not.toContain("reservations:write");
  // Agents can read their own verification results by default (the external agent demo found this missing).
  expect(issuedScopes).toContain("submissions:read");
  await page.getByRole("button", { name: "I have stored this secret" }).click();
  await expect(page.locator("code").filter({ hasText: /^vec_ext_/ })).toHaveCount(0);
  // The CLI instructions name real commands (checked against vector --help in tests/unit/app-cli-commands.test.ts).
  await page.getByRole("button", { name: "Connect an agent" }).click();
  await expect(page.getByText("vector auth login --credential-file", { exact: false }).first()).toBeVisible();
  await page.getByRole("navigation", { name: "Developer sections" }).getByRole("button", { name: "API credentials" }).click();
  // Revocation asks for confirmation; dismissing keeps the credential.
  page.once("dialog", dialog => void dialog.dismiss());
  await page.getByRole("button", { name: `Revoke ${label}`, exact: true }).click();
  expect((await request.get("/api/pilot/auth/credential", { headers })).status()).toBe(200);
  page.once("dialog", dialog => void dialog.accept());
  await page.getByRole("button", { name: `Revoke ${label}`, exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: label }).getByText("Revoked", { exact: true })).toBeVisible();
  expect((await request.get("/api/pilot/auth/credential", { headers })).status()).toBe(401);

  await page.goto("/workspace?view=administration");
  await page.getByLabel("Email of the account to allow").fill(email);
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  const grant = page.getByRole("listitem").filter({ hasText: email });
  await grant.getByRole("button", { name: `Remove ${email} as a reviewer` }).click();
  // It asks first, because tasks that already name this person lose a reviewer.
  await grant.getByRole("button", { name: "Keep" }).click();
  await grant.getByRole("button", { name: `Remove ${email} as a reviewer` }).click();
  await grant.getByRole("button", { name: "Remove this reviewer" }).click();
  await expect(grant).toHaveCount(0);
});
