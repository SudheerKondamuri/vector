/**
 * The administrator's page on the disposable stack: a part of the server that is not running and then runs, who may be named as a
 * reviewer, and an invitation that somebody follows from their email. The checks start the attestor only when they need it, so it
 * really is stopped here; only the time since it was last seen is moved.
 */
import assert from "node:assert/strict";
import pg from "pg";
import { linkIn } from "../../scripts/local-mailbox.mjs";
import { stage } from "./competitive-work.mjs";

const SIZES = [[1440, 1000], [820, 1180], [390, 844]];

export async function verifyAdministration(context) {
  const { origin, database, accounts, attest, attestor, mailbox } = context;
  const [sponsor, , , , , candidate, admin] = accounts;
  return stage(context, "administration", async ({ output, open, shot }) => {
    const everySize = async (page, name) => {
      for (const [width, height] of SIZES) {
        await page.setViewportSize({ width, height });
        await shot(page, `${name}-${width}`);
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
    };
    const records = new pg.Client({ connectionString: database });
    await records.connect();
    try { await records.query("UPDATE vector_worker_heartbeats SET last_seen_at = last_seen_at - interval '10 minutes' WHERE capabilities->>'kind' = 'attestor'"); } finally { await records.end(); }

    // ── What is not running, and what to do ─────────────────────────────────────────────────────────────────────────
    const desk = await open(admin);
    await desk.goto("/workspace");
    await desk.getByRole("tab", { name: /^Administration \d+ need attention$/ }).click();
    await desk.getByRole("heading", { name: /needs? attention$/ }).waitFor();
    const problems = desk.locator(".va-problems > li");
    const stopped = problems.filter({ hasText: attestor.address.toLowerCase() });
    await stopped.getByText(/has (stopped|never run)/).waitFor();
    await stopped.getByText("docker compose up -d attestor").waitFor();
    const before = await problems.count();
    await everySize(desk, "administration-problem");
    await attest();
    await desk.reload();
    await desk.getByText(`It runs as ${attestor.address.toLowerCase()}.`).waitFor();
    assert.equal(await problems.count(), before - 1, "nothing else changed");
    for (const text of ["Vector test chain answers.", "Emails are sent.", "PostgreSQL answers.", "All settings are valid."]) await desk.getByText(text).first().waitFor();
    await everySize(desk, "administration");

    // ── Who may be a reviewer ───────────────────────────────────────────────────────────────────────────────────────
    const reviewers = desk.locator("section").filter({ has: desk.getByRole("heading", { name: "Independent reviewers" }) }).last();
    await reviewers.getByLabel("Email of the account to allow").fill("nobody@example.test");
    await reviewers.getByRole("button", { name: "Allow" }).click();
    await reviewers.getByRole("alert").waitFor();
    await reviewers.getByLabel("Email of the account to allow").fill(candidate.email);
    await reviewers.getByRole("button", { name: "Allow" }).click();
    await reviewers.getByRole("button", { name: `Remove ${candidate.email} as a reviewer` }).click();
    await reviewers.getByText(/They can no longer decide anything/).waitFor();
    await everySize(desk, "administration-reviewer");
    await reviewers.getByRole("button", { name: "Remove this reviewer" }).click();
    await reviewers.getByText(candidate.email).waitFor({ state: "detached" });

    // ── An invitation ───────────────────────────────────────────────────────────────────────────────────────────────
    const invited = { name: "Robin Achterberg", email: "robin@example.test", password: "Robin has a long password 7!" };
    await desk.getByLabel("Email address").fill(invited.email);
    await desk.getByRole("button", { name: "Invite", exact: true }).click();
    await desk.getByText(`${invited.email} is invited`, { exact: true }).waitFor();
    await everySize(desk, "administration-invited");
    const guest = await open(null, undefined, false, { extraHTTPHeaders: { "x-forwarded-for": "192.0.2.77" } });
    await guest.goto(linkIn(await mailbox.next(invited.email, /Vector invitation/)));
    await guest.getByRole("heading", { name: "Create account" }).waitFor();
    await guest.getByLabel("Full name").fill(invited.name);
    await guest.getByLabel("Email").fill(invited.email);
    await guest.getByLabel("Password", { exact: true }).fill(invited.password);
    await guest.getByRole("button", { name: "Create account", exact: true }).click();
    await guest.getByRole("heading", { name: "Confirm your email address" }).waitFor();
    await guest.goto(linkIn(await mailbox.next(invited.email, /Verify your Vector email/)));
    await guest.getByRole("heading", { name: "Workspace", exact: true, level: 1 }).waitFor();

    // ── Nobody else ─────────────────────────────────────────────────────────────────────────────────────────────────
    const other = await open(sponsor);
    await other.goto("/workspace?view=administration");
    await other.getByRole("tab", { name: "Account & wallet" }).waitFor();
    assert.equal(await other.getByRole("tab", { name: /Administration/ }).count(), 0, "only an administrator has this tab");
    assert.equal((await other.request.get(`${origin}/api/marketplace/v2/operations`)).status(), 403);
    process.stdout.write(`Administration verified: a stopped process with what to do, the page without it, reviewers, and an invitation. Screenshots ${output}\n`);
  });
}
