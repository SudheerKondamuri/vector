import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

test("manages scoped credentials and reviewer grants from an administrator's profile", async ({ page, request, baseURL }) => {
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
  await page.goto("/workspace?view=profile");
  const credentials = page.getByRole("region", { name: "API credentials" });
  const label = `Browser access ${test.info().project.name}`;
  await credentials.getByLabel("Credential label").fill(label);
  await credentials.getByLabel("reservations:write").uncheck();
  await credentials.getByRole("button", { name: "Create credential" }).click();
  const secret = await credentials.locator(".vp-token-secret code").innerText();
  expect(secret.startsWith("vec_ext_")).toBe(true);
  const headers = { authorization: `Bearer ${secret}` };
  expect((await request.get("/api/pilot/auth/credential", { headers })).status()).toBe(200);
  await credentials.getByRole("button", { name: "Hide credential" }).click();
  await expect(credentials.locator(".vp-token-secret")).toHaveCount(0);
  await credentials.getByText("Connect the Vector CLI").click();
  await expect(credentials.getByText("node cli/vector.ts auth login", { exact: false })).toBeVisible();
  await credentials.getByRole("button", { name: `Revoke ${label}`, exact: true }).click();
  await credentials.getByRole("button", { name: `Confirm revoke ${label}`, exact: true }).click();
  await expect(credentials.getByText("Revoked", { exact: true }).first()).toBeVisible();
  expect((await request.get("/api/pilot/auth/credential", { headers })).status()).toBe(401);

  const reviewers = page.getByRole("region", { name: "Reviewer permissions" });
  await reviewers.getByLabel("Reviewer account email").fill(email);
  await reviewers.getByRole("button", { name: "Grant reviewer permission" }).click();
  await expect(reviewers.getByText("Reviewer permission granted.", { exact: true })).toBeVisible();
  await reviewers.getByRole("button", { name: `Revoke reviewer permission for ${email}` }).click();
  await expect(reviewers.getByText("Reviewer permission revoked.", { exact: true })).toBeVisible();
  await expect(reviewers.getByText(email, { exact: true })).toBeVisible();
});
