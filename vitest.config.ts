import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts"],
    // Many of these tests use a real database, archives or sandboxes, next to each other: five seconds is too short on a busy machine.
    testTimeout: 30_000,
    coverage: {
      provider: "v8",
      include: ["lib/escrow.ts", "lib/pilot-ledger.ts", "lib/pilot-eligibility.ts", "lib/pilot-server/**/*.ts", "lib/pilot-verifier/**/*.ts"],
      exclude: ["**/index.ts"],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 }
    }
  }
});
