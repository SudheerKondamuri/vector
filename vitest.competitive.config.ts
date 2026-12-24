import { defineConfig } from "vitest/config";

/**
 * Coverage gate for the competitive marketplace, verification and platform modules (`npm run test:competitive`).
 * It needs the disposable PostgreSQL database and the pinned sandbox image (see the owner testing guide); without them
 * the database suites skip and the gate would measure only the pure modules, so it refuses to run.
 *
 * Marketplace (discovery, reservations and re-entry limits, appointments, funding plans and status), submissions
 * (bundle validation, immutability, evidence and artifact access), wallet linking, settlement (signing, status,
 * reconciliation) and the HTTP router are covered by PostgreSQL integration suites (competitive-marketplace,
 * -submissions, -wallet, -settlement, -http) that replace only the RPC boundary with the loopback JSON-RPC stub in
 * tests/support/stub-chain.ts. Real escrow contract behaviour (token transfers, signature checks in Solidity, actual
 * reorganizations) is exercised by `forge test` and `scripts/competitive-local.mjs --check` against Anvil, which this
 * gate does not measure.
 *
 * Thresholds are the floor of the measured baseline after those suites (Phase 2, B9/B13): totals, plus per-file floors
 * for the five modules above so their coverage cannot silently regress behind the totals.
 */
const missing = ["VECTOR_COMPETITIVE_TEST_DATABASE_URL", "VECTOR_M2_TEST_DATABASE_URL", "VECTOR_SANDBOX_TEST_IMAGE"].filter(name => !process.env[name]);
if (missing.length) throw new Error(`The competitive coverage gate needs ${missing.join(", ")}. See docs/VECTOR_OWNER_TESTING_GUIDE.md.`);

export default defineConfig({
  test: {
    include: ["tests/unit/competitive-*.test.ts", "tests/unit/work-*.test.ts", "tests/unit/mcp-*.test.ts", "tests/unit/repository-checks.test.ts", "tests/unit/setup-check.test.ts", "tests/unit/sandbox-service.test.ts", "tests/unit/verification*.test.ts", "tests/unit/auth-throttle.test.ts"],
    // As in vitest.config.ts: databases, archives and sandboxes next to each other, measured, on a busy machine.
    testTimeout: 30_000,
    coverage: {
      provider: "v8",
      reporter: ["text", "json"],
      include: ["lib/agents/**/*.ts", "lib/competitive/**/*.ts", "lib/verification/**/*.ts", "lib/platform/**/*.ts", "lib/work/**/*.ts", "lib/storage/**/*.ts"],
      thresholds: {
        lines: 95, functions: 91, branches: 84, statements: 88,
        "lib/competitive/marketplace.ts": { lines: 99, functions: 100, branches: 95, statements: 98 },
        "lib/competitive/submissions.ts": { lines: 100, functions: 100, branches: 98, statements: 100 },
        "lib/competitive/wallet.ts": { lines: 100, functions: 88, branches: 100, statements: 96 },
        "lib/competitive/settlement.ts": { lines: 98, functions: 93, branches: 97, statements: 98 },
        "lib/competitive/http.ts": { lines: 100, functions: 100, branches: 95, statements: 98 },
      },
    },
  },
});
