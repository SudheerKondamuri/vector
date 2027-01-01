import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";

test("commits and abandons a private task without changing its manifest bytes", async ({ page, baseURL }) => {
  test.skip(!process.env.VECTOR_M2_BROWSER_DATABASE_URL, "Requires the disposable M2 PostgreSQL browser fixture.");
  const origin = new URL(baseURL!).origin;
  await page.context().addCookies([{ name: "vector_pilot_session", value: Buffer.alloc(32, 7).toString("base64url"), url: origin }]);
  await page.goto("/workspace?view=compose");
  await page.getByRole("button", { name: "data from a file" }).click();
  const title = `Private dataset agreement ${test.info().project.name}`;
  await page.getByLabel("Title", { exact: true }).fill(title);
  // Upload before the agreement is complete. It must save the draft and keep the file.
  await page.getByLabel("Add the files that they start from").setInputFiles({ name: "records.json", mimeType: "application/json", buffer: Buffer.from('{ "rows": [1] }\n') });
  await expect(page.getByRole("button", { name: "Remove records.json" })).toBeVisible();
  await page.getByLabel("Who can open the files").selectOption("participants");
  await page.getByLabel("What the others may know about the files").fill("A JSON object with an array of numbers.");
  await page.getByLabel("Why you need it").fill("Count the rows in the private dataset for our report.");
  await page.getByLabel("Limits", { exact: true }).fill("Do not publish the source data.");
  const remove = page.getByRole("button", { name: "Remove requirement 2" });
  await remove.scrollIntoViewIfNeeded();
  await remove.click();
  await expect(remove).toHaveCount(0);
  await page.getByLabel("The fields that it needs").fill("total");
  await page.getByLabel("Places", { exact: true }).fill("6");
  await page.getByLabel("The last day", { exact: true }).fill(new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));
  await page.getByLabel("When the result is shown").selectOption("1440");
  await page.getByLabel("Time to object").selectOption("2880");
  await page.getByLabel("How long one has for it").selectOption("90");
  await page.getByText("More about time and places").click();
  await page.getByLabel("How often one account can take it").selectOption("2");
  await page.getByLabel("Pause between two tries").selectOption("15");
  await page.getByLabel(/The reward in /).fill("1");
  await page.getByText("What the sealed text will say about the money").click();
  await expect(page.getByText("Base units: 1000000")).toBeVisible();
  await page.getByLabel("First reviewer").selectOption({ label: "Test Primary" });
  await page.getByLabel("Second reviewer").selectOption({ label: "Test Backup" });
  await expect(page.getByText(/Test Primary and Test Backup have no wallet yet/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Nothing is missing" })).toBeVisible();
  await page.getByRole("button", { name: "Fix the text" }).click();
  await expect(page.getByRole("button", { name: "Withdraw it" })).toBeVisible();

  const { tasks } = await (await page.request.get("/api/marketplace/v2/tasks")).json() as { tasks: { id: string; title: string }[] };
  const id = new URL(page.url()).pathname.split("/")[2];
  expect(tasks).toContainEqual(expect.objectContaining({ id, title }));
  const readManifest = async () => {
    const response = await page.request.get(`/api/marketplace/v2/tasks/${id}/manifest`);
    expect(response.ok()).toBe(true);
    const body = await response.body();
    expect(response.headers()["x-vector-manifest-sha256"]).toBe(createHash("sha256").update(body).digest("hex"));
    return body;
  };
  const initial = await readManifest();
  expect(JSON.parse(initial.toString("utf8")).inputs.map((item: { name: string }) => item.name)).toEqual(["records.json"]);
  expect(JSON.parse(initial.toString("utf8")).policies.participation).toMatchObject({ id: "per-task-participation-terms@3", reservationSeconds: 5400,
    maxReservationsPerAccount: 2, cooldownSeconds: 900 });
  await expect(page.getByRole("button", { name: /reserve|take a place/i })).toHaveCount(0);

  await page.getByRole("button", { name: "Withdraw it" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Withdraw it" }).click();
  await expect(page.getByRole("heading", { name: "You withdrew it." })).toBeVisible();
  expect(await readManifest()).toEqual(initial);
  await page.reload();
  await expect(page.getByRole("heading", { name: "You withdrew it." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Withdraw it" })).toHaveCount(0);

  // Opening a copied draft directly by URL hits a 404 on /discovery before switching to the editor; fixing it must still open cleanly.
  const copied = await page.request.post(`/api/marketplace/v2/tasks/${id}/copy`, { headers: { origin }, data: {} });
  expect(copied.ok()).toBe(true);
  const { task: copy } = await copied.json() as { task: { id: string } };
  await page.goto(`/agreements/${copy.id}`);
  await page.getByRole("button", { name: "Fix the text" }).click();
  await expect(page.locator(".opening")).toBeVisible();
});
