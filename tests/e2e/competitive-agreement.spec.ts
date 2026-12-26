import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";

test("commits and abandons a private task without changing its manifest bytes", async ({ page, baseURL }) => {
  test.skip(!process.env.VECTOR_M2_BROWSER_DATABASE_URL, "Requires the disposable M2 PostgreSQL browser fixture.");
  const origin = new URL(baseURL!).origin;
  await page.context().addCookies([{ name: "vector_pilot_session", value: Buffer.alloc(32, 7).toString("base64url"), url: origin }]);
  await page.goto("/workspace?view=compose");
  await page.getByRole("button", { name: /Structured JSON from a data file/ }).click();
  const title = `Private dataset agreement ${test.info().project.name}`;
  await page.getByLabel("Task title").fill(title);
  await page.getByRole("button", { name: /Next: Materials/ }).click();
  // Attaching an input saves the draft first; that must work before reviewers and the reward are chosen.
  await page.getByLabel("Attach input file").setInputFiles({ name: "records.json", mimeType: "application/json", buffer: Buffer.from('{ "rows": [1] }\n') });
  await expect(page.getByRole("button", { name: "Remove records.json" })).toBeVisible();
  await page.getByRole("button", { name: /Next: Deliverables & checks/ }).click();
  await page.getByRole("button", { name: /Next: Selection & schedule/ }).click();
  await page.getByLabel("Participants at once").fill("6");
  await page.getByLabel("Submission deadline").fill(new Date(Date.now() + 86_400_000).toISOString().slice(0, 16));
  await page.getByLabel("Sponsor review window (hours)").fill("24");
  await page.getByLabel("Challenge window (hours)").fill("48");
  // Participation terms are sealed at commitment (per-task-participation-terms@3).
  await page.getByLabel("Time to submit", { exact: true }).fill("90");
  await page.getByLabel("Reservations per account").fill("2");
  await page.getByLabel("Pause before trying again", { exact: true }).fill("15");
  await page.getByRole("button", { name: /Next: Reward and reviewers/ }).click();
  // The reward is entered in display units and stored exactly in base units (6 decimals: 1 = 1000000).
  await page.getByLabel(/Reward amount/).fill("1");
  await expect(page.getByText("Base units: 1000000")).toBeVisible();
  await page.getByLabel("First reviewer").selectOption({ label: "Test Primary (no wallet in use, so cannot accept)" });
  await page.getByLabel("Second reviewer, if the first does not act").selectOption({ label: "Test Backup (no wallet in use, so cannot accept)" });
  await page.getByRole("button", { name: "Commit the agreement" }).click();
  await expect(page.getByRole("heading", { name: "Open the task" })).toBeVisible();

  const { tasks } = await (await page.request.get("/api/marketplace/v2/tasks")).json() as { tasks: { id: string; title: string }[] };
  const id = tasks.find(item => item.title === title)!.id;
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
  await expect(page.getByRole("button", { name: /reserve/i })).toHaveCount(0);

  page.once("dialog", dialog => void dialog.accept());
  await page.getByRole("button", { name: "Cancel the task" }).click();
  await expect(page.getByText("The task was cancelled.")).toBeVisible();
  expect(await readManifest()).toEqual(initial);
  await page.reload();
  await expect(page.getByText("Cancelled", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel the task" })).toHaveCount(0);
});
