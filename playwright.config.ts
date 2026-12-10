import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createHash, scryptSync } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";

const port = Number(process.env.VECTOR_E2E_PORT || 3101);
const baseURL = `http://127.0.0.1:${port}`;
const m2Database = process.env.VECTOR_M2_BROWSER_DATABASE_URL;
if (m2Database) {
  const target = new URL(m2Database);
  if (!["postgres:", "postgresql:"].includes(target.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)
    || target.pathname !== "/vector_m2_browser_test" || target.search) throw new Error("Use a disposable loopback vector_m2_browser_test database.");
}
// Never use the person's app records or an unrelated listening preview for a test run.
const dataDirectory = mkdtempSync(join(tmpdir(), "vector-browser-tests-"));
const e2eAdminPassword = "E2E admin password 2026!";
const e2eAdminSalt = "0123456789abcdef0123456789abcdef";
const e2eAdminSessionToken = Buffer.alloc(32, 7).toString("base64url");
const e2eAdminHash = `scrypt$16384$8$1$${e2eAdminSalt}$${scryptSync(e2eAdminPassword, Buffer.from(e2eAdminSalt, "hex"), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex")}`;
const e2eNow = Date.now();
writeFileSync(join(dataDirectory, "state.json"), JSON.stringify({
  version: 1,
  users: [{ id: "e2e-admin-0001", name: "E2E Administrator", email: "e2e-admin@example.test", createdAt: new Date().toISOString(), passwordHash: e2eAdminHash, role: "admin", emailVerifiedAt: new Date().toISOString() }],
  sessions: [{ tokenHash: createHash("sha256").update(e2eAdminSessionToken).digest("hex"), userId: "e2e-admin-0001", createdAt: new Date(e2eNow).toISOString(), expiresAt: new Date(e2eNow + 7 * 24 * 60 * 60 * 1000).toISOString() }],
  attempts: [], invitations: [], outbox: [], profiles: [], jobs: [], submissions: [], events: [],
  // A pilot draft created before legacy intake closed (Phase 2, B7). New legacy writes are refused, so it is seeded.
  tasks: [{ id: "4f1c8d2e-9a3b-4c5d-8e7f-0a1b2c3d4e5f", ownerId: "e2e-admin-0001", ownerName: "E2E Administrator", status: "draft",
    createdAt: new Date(e2eNow).toISOString(), updatedAt: new Date(e2eNow).toISOString(),
    title: "Historical pilot record", description: "A historical reference draft retained for inspection.", fixture: "external",
    repoUrl: "https://example.test/fixture", baseCommit: "a".repeat(40), target: "Example.target", scopePaths: ["src/Example.sol"],
    constraints: "Preserve the brief.", minImprovementPct: 10, deadline: new Date(e2eNow + 30 * 86_400_000).toISOString(), maxSubmissions: 5,
    priceUsd: 100, operatorRewardUsd: 50, paymentTerms: "Recorded separately.", reviewTerms: "Historical review.", inviteEmails: [],
    ledger: { ...Object.fromEntries(["serviceRevenueUsd", "operatorPaidUsd", "computeUsd", "supportUsd", "paymentFeesUsd", "platformMinutes", "platformHourlyUsd", "operatorComputeUsd", "operatorMinutes", "operatorHourlyUsd", "baselineMinutes", "setupMinutes", "reviewMinutes", "reworkMinutes"].map(key => [key, 0])), paymentStatus: "unpaid", paymentReference: "" } }],
}));

export default defineConfig({
  testDir: "./tests/e2e",
  // The historical suite describes a retired landing/workspace route and designated-agent policy UI.
  testIgnore: process.env.VECTOR_HISTORICAL_E2E === "true" ? [] : ["**/vector.spec.ts"],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  timeout: 60000,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    timezoneId: "Asia/Kolkata"
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 1000 } } },
    { name: "mobile", use: { ...devices["iPhone 13"], defaultBrowserType: "chromium" } }
  ],
  webServer: {
    command: `npm run start -- --port ${port}`,
    url: baseURL,
    env: { VECTOR_DATA_DIR: dataDirectory, VECTOR_STORAGE: m2Database ? "postgres" : "json", ...(m2Database ? { DATABASE_URL: m2Database,
      // A fixture local profile so agreements can be committed; this suite never funds, so no chain is contacted.
      VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: JSON.stringify({ id: "local-competitive", version: 3, chainId: 31337,
        contractAddress: "0x00000000000000000000000000000000000c0de1", tokenAddress: "0x00000000000000000000000000000000000c0de2" }) } : {}), VECTOR_ALLOW_JSON_TEST_STORAGE: "true", VECTOR_E2E_MODE: "true",
      // Explicit, so a developer's .env.local (which `next start` loads) cannot change the origin the tests send.
      VECTOR_APP_ORIGIN: baseURL, SESSION_SECRET: "e2e-only-session-secret-please-do-not-use" },
    reuseExistingServer: false,
    timeout: 120000
  }
});
