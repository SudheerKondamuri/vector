import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

test("commits and abandons a private task without changing export bytes", async ({ page, baseURL }) => {
  test.skip(!process.env.VECTOR_M2_BROWSER_DATABASE_URL, "Requires the disposable M2 PostgreSQL browser fixture.");
  const origin = new URL(baseURL!).origin;
  await page.context().addCookies([{ name: "vector_pilot_session", value: Buffer.alloc(32, 7).toString("base64url"), url: origin }]);
  await page.goto("/workspace?view=competitive");
  await page.getByRole("link", { name: "New competitive task" }).click();
  const title = `Private dataset agreement ${test.info().project.name}`;
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Objective", { exact: true }).fill("Deliver a structured data file.");
  await page.getByLabel("Scope", { exact: true }).fill("Use the attached data.");
  await page.getByLabel("Submission capacity").fill("6");
  await page.getByLabel("Submission deadline (UTC)").fill(new Date(Date.now() + 86400_000).toISOString().slice(0, 16));
  await page.getByLabel("Review window (hours)").fill("24");
  await page.getByLabel("Challenge window (hours)").fill("48");
  await page.getByLabel("Primary reviewer").selectOption({ label: "Test Primary" });
  await page.getByLabel("Backup reviewer").selectOption({ label: "Test Backup" });
  // The reward is entered in display units and stored exactly in base units (6 decimals: 1 = 1000000).
  await page.getByLabel(/^Reward \(/).fill("1");
  await expect(page.getByText("Stored exactly as 1000000 base units.")).toBeVisible();
  // Per-task participation limits (provisional policy per-task-reservation-limits@1), sealed at commitment.
  await page.getByLabel("Reservations per account (optional)").fill("2");
  await page.getByLabel("Cool-down after a release (minutes, optional)").fill("15");
  await page.getByLabel("Selection method").selectOption("sponsor-choice");
  await page.getByLabel("Selection rules").fill("Prefer complete and consistent records among eligible submissions.");
  await page.getByRole("button", { name: "Add deliverable" }).click();
  await page.getByLabel("Deliverable 1 name").fill("result.json");
  await page.getByRole("button", { name: "Add criterion" }).click();
  await page.getByLabel("Criterion 1 description").fill("Check that the exported records meet the brief.");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.getByLabel("Input attachment").setInputFiles({ name: "source.json", mimeType: "application/json", buffer: Buffer.from('{ "rows": [1] }\n') });
  await page.getByRole("button", { name: "Attach input" }).click();
  await expect(page.getByRole("link", { name: "source.json" })).toBeVisible();
  await page.getByRole("button", { name: "Commit agreement" }).click();
  await expect(page.getByRole("main").getByText("Committed, awaiting funding", { exact: true })).toBeVisible();
  await expect(page.getByText("At most 2 per account · 15 min cool-down after a release")).toBeVisible();
  await expect(page.getByRole("button", { name: /publish|fund task|reserve/i })).toHaveCount(0);

  const exportLink = page.getByRole("link", { name: "Download manifest" });
  const readExport = async () => {
    const download = page.waitForEvent("download");
    await exportLink.click();
    return readFile((await (await download).path())!);
  };
  const initial = await readExport();
  const manifestPath = await exportLink.getAttribute("href");
  const api = await page.request.get(manifestPath!);
  expect(api.ok()).toBe(true);
  expect(await api.body()).toEqual(initial);
  expect(api.headers()["x-vector-manifest-sha256"]).toBe(createHash("sha256").update(initial).digest("hex"));
  await page.getByRole("button", { name: "Abandon commitment" }).click();
  await page.getByRole("button", { name: "Confirm abandonment" }).click();
  await expect(page.getByText("Abandoned", { exact: true })).toBeVisible();
  expect(await readExport()).toEqual(initial);
  await page.reload();
  await expect(page.getByText("Abandoned", { exact: true })).toBeVisible();
});
