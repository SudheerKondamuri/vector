import { expect, test } from "@playwright/test";

test("returning from the application preserves the landing page", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const heading = page.getByRole("heading", { level: 1, name: /Autonomous work/ });
  async function capture() {
    await expect(heading).toBeVisible();
    await page.mouse.move(0, 0);
    await page.evaluate(async () => {
      await document.fonts.ready;
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    return page.screenshot({ animations: "disabled" });
  }
  await page.goto("/");
  const before = await capture();
  await page.locator('a[href="/workspace"]:visible').first().click();
  await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await page.goBack();
  await page.waitForURL("/");
  // The browser may still be restoring scroll or loading the landing artwork.
  let after = await capture();
  try {
    await expect.poll(async () => {
      after = await capture();
      return after.equals(before);
    }, { timeout: 10_000 }).toBe(true);
  } catch (error) {
    await test.info().attach("landing-before", { body: before, contentType: "image/png" });
    await test.info().attach("landing-after", { body: after, contentType: "image/png" });
    throw error;
  }
  await expect(page.locator(".vector")).toHaveCount(0);
});
