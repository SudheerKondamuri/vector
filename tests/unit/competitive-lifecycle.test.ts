import { describe, expect, it } from "vitest";
import { deriveLifecycle, formatAmount, formatInstant, parseAmount, stageSchedule } from "../../lib/competitive/lifecycle";
import { sponsorActions, tokenDisplay } from "../../lib/competitive/status";
// Static: the module graph behind config (reconciler, chain views) is slow to load under coverage instrumentation, and a
// dynamic import inside a test counted that load against the 5 s test timeout (CI run 23).
import { configurationReport } from "../../lib/competitive/config";

const draft = { submissionDeadline: "2030-01-01T00:00:00.000Z", reviewHours: 2, challengeHours: 3 };
const end = BigInt(Date.parse(draft.submissionDeadline) / 1000);
const base = { state: "committed" as const, draft, escrowStatus: null, fundingPlanned: false, resolution: null, now: end - BigInt(10), clock: "server" as const };

describe("server-derived task lifecycle", () => {
  it("never labels a funded task as awaiting funding and reports terminal settlement exactly", () => {
    expect(deriveLifecycle(base)).toMatchObject({ phase: "awaiting-funding", funded: false, nextDeadline: draft.submissionDeadline });
    expect(deriveLifecycle({ ...base, fundingPlanned: true })).toMatchObject({ phase: "funding-unconfirmed" });
    expect(deriveLifecycle({ ...base, fundingPlanned: true, escrowStatus: 1 })).toMatchObject({ phase: "open", funded: true });
    expect(deriveLifecycle({ ...base, fundingPlanned: true, escrowStatus: 0 })).toMatchObject({ phase: "funding-unconfirmed", funded: false });
    expect(deriveLifecycle({ ...base, escrowStatus: 2 })).toMatchObject({ phase: "paid", terminal: true, label: "Paid to winner" });
    expect(deriveLifecycle({ ...base, escrowStatus: 3 })).toMatchObject({ phase: "refunded", terminal: true });
    expect(deriveLifecycle({ ...base, escrowStatus: 4 })).toMatchObject({ phase: "timeout-refunded", terminal: true });
    expect(deriveLifecycle({ ...base, escrowStatus: 1, resolution: "pay", now: end + BigInt(99999) })).toMatchObject({ phase: "resolved", terminal: false });
    // A frozen but unexecuted resolution cannot be settled after the backup window: only the timeout refund remains.
    const backupEnd = end + BigInt(18000 + 2 * 86400);
    expect(deriveLifecycle({ ...base, escrowStatus: 1, resolution: "pay", now: backupEnd - BigInt(1) })).toMatchObject({ phase: "resolved" });
    expect(deriveLifecycle({ ...base, escrowStatus: 1, resolution: "pay", now: backupEnd })).toMatchObject({ phase: "resolution-overdue", terminal: false });
    expect(deriveLifecycle({ ...base, now: end })).toMatchObject({ phase: "funding-lapsed", nextDeadline: null });
    expect(deriveLifecycle({ ...base, state: "abandoned" })).toMatchObject({ phase: "abandoned", terminal: true });
  });

  it("follows the committed stage boundaries and reports the clock used", () => {
    const at = (offset: number) => deriveLifecycle({ ...base, escrowStatus: 1, now: end + BigInt(offset), clock: "chain" });
    expect(at(-1)).toMatchObject({ phase: "open", clock: "chain" });
    expect(at(0)).toMatchObject({ phase: "sponsor-review", nextDeadline: "2030-01-01T02:00:00.000Z" });
    expect(at(7200)).toMatchObject({ phase: "challenge", nextDeadline: "2030-01-01T05:00:00.000Z" });
    expect(at(18000).phase).toBe("primary-review");
    expect(at(18000 + 86400).phase).toBe("backup-review");
    expect(at(18000 + 2 * 86400).phase).toBe("resolution-overdue");
    expect(stageSchedule(draft).map(item => item.stage)).toEqual(["submission", "sponsor-review", "challenge", "primary", "backup"]);
  });

  it("offers abandonment only before any confirmed deposit", () => {
    expect(sponsorActions("awaiting-funding").abandon).toBe(true);
    expect(sponsorActions("funding-lapsed").abandon).toBe(true);
    for (const phase of ["funding-unconfirmed", "open", "sponsor-review", "resolved", "paid", "refunded"]) expect(sponsorActions(phase).abandon).toBe(false);
  });
});

describe("token amounts", () => {
  it("formats instants with an explicit zone without throwing", () => {
    // Regression: dateStyle/timeStyle with timeZoneName throws in Intl and crashed the committed-task view.
    expect(formatInstant("2026-12-05T14:07:00.000Z", "UTC")).toBe("5 Dec 2026, 14:07 UTC");
    expect(formatInstant("2026-12-05T14:07:00.000Z", "Asia/Kolkata")).toBe("5 Dec 2026, 19:37 GMT+5:30");
    expect(() => formatInstant("2026-12-05T14:07:00.000Z")).not.toThrow();
    expect(formatInstant("not a date")).toBe("not a date");
  });

  it("formats and parses base units exactly", () => {
    expect(formatAmount("1000000", 6, "TEST")).toBe("1.00 TEST");
    expect(formatAmount("1234567890", 6, "TEST")).toBe("1,234.56789 TEST");
    expect(formatAmount("5", 6, "TEST")).toBe("0.000005 TEST");
    expect(formatAmount("340282366920938463463374607431768211455", 18, "T")).toBe("340,282,366,920,938,463,463.374607431768211455 T");
    expect(parseAmount("1.5", 6)).toBe("1500000");
    expect(parseAmount("1,000", 6)).toBe("1000000000");
    expect(parseAmount("0.0000001", 6)).toBeNull();
    expect(parseAmount("0", 6)).toBeNull();
    expect(parseAmount("-1", 6)).toBeNull();
  });
  it("validates the display configuration", () => {
    expect(tokenDisplay()).toEqual({ symbol: "TEST", decimals: 6 });
    expect(tokenDisplay('{"symbol":"tUSDC","decimals":6}')).toEqual({ symbol: "tUSDC", decimals: 6 });
    expect(() => tokenDisplay('{"symbol":"x","decimals":99}')).toThrow();
  });
});

describe("competitive configuration report", () => {
  it("names every invalid setting without echoing its value and passes a minimal local setup", async () => {
    const secret = "postgresql://user:hunter2@db.internal/vector";
    const bad = configurationReport({ DATABASE_URL: secret, VECTOR_COMPETITIVE_RPC_URL: "http://rpc.example.com", VECTOR_COMPETITIVE_TOKEN_DISPLAY: "{}",
      VECTOR_VERIFICATION_SANDBOX: "docker", VECTOR_SANDBOX_IMAGE: "node:latest", VECTOR_COMPETITIVE_SCAN_RANGE: "0" });
    expect(bad.ok).toBe(false);
    expect(bad.problems.map(line => line.split(":")[0])).toEqual(expect.arrayContaining(["VECTOR_COMPETITIVE_RPC_URL", "VECTOR_COMPETITIVE_TOKEN_DISPLAY",
      "VECTOR_COMPETITIVE_SCAN_RANGE / SCAN_LOOKBACK", "VECTOR_VERIFICATION_SANDBOX / VECTOR_SANDBOX_IMAGE / VECTOR_CHECK_ENVIRONMENTS"]));
    expect(JSON.stringify(bad)).not.toContain("hunter2");
    expect(JSON.stringify(bad)).not.toContain("rpc.example.com");
    expect(configurationReport({ DATABASE_URL: secret, VECTOR_COMPETITIVE_RPC_URL: "http://127.0.0.1:8545" })).toMatchObject({ ok: true, problems: [] });
  });

  it("asks a deployment for a secret of its own and for the address that people open", () => {
    const base = { DATABASE_URL: "postgresql://localhost/vector", NODE_ENV: "production" };
    const problems = (env: Record<string, string>) => configurationReport({ ...base, ...env }).problems.map(line => line.split(":")[0]);
    expect(problems({})).toEqual(["SESSION_SECRET"]);
    expect(problems({ SESSION_SECRET: "short" })).toEqual(["SESSION_SECRET"]);
    const SESSION_SECRET = "a-secret-that-is-long-enough-1234567890";
    for (const VECTOR_APP_ORIGIN of ["https://vector.example.com", "http://127.0.0.1:3000"]) expect(problems({ SESSION_SECRET, VECTOR_APP_ORIGIN })).toEqual([]);
    for (const VECTOR_APP_ORIGIN of ["vector.example.com", "https://vector.example.com/", "http://vector.example.com"]) expect(problems({ SESSION_SECRET, VECTOR_APP_ORIGIN })).toEqual(["VECTOR_APP_ORIGIN"]);
    expect(configurationReport({ DATABASE_URL: "postgresql://localhost/vector" })).toMatchObject({ ok: true });
  });

  it("checks the RPC against the registered profile's chain and refuses retired deployment-wide reservation limits", async () => {
    const profile = (id: string, chainId: number) => JSON.stringify({ id, version: 4, chainId, contractAddress: `0x${"1".repeat(40)}`, tokenAddress: `0x${"2".repeat(40)}` });
    const base = { DATABASE_URL: "postgresql://localhost/vector" };
    const sepolia = { ...base, VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: profile("base-sepolia-competitive", 84532), VECTOR_COMPETITIVE_RPC_URL: "https://sepolia.base.example/key-abc" };
    expect(configurationReport(sepolia)).toMatchObject({ ok: true });
    expect(JSON.stringify(configurationReport({ ...sepolia, VECTOR_COMPETITIVE_CONFIRMATIONS: "1" }))).toContain("VECTOR_COMPETITIVE_CONFIRMATIONS");
    expect(configurationReport({ ...sepolia, VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: profile("local-competitive", 31337) }).problems.join()).toMatch(/RPC_URL: must be a loopback/);
    expect(configurationReport({ ...sepolia, VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: profile("base-sepolia-competitive", 31337) }).problems.join()).toMatch(/SETTLEMENT_PROFILE/);
    expect(configurationReport({ ...sepolia, VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: profile("local-competitive", 1) }).problems.join()).toMatch(/SETTLEMENT_PROFILE/);
    expect(JSON.stringify(configurationReport({ ...sepolia, VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: profile("base-sepolia-competitive", 84532) }))).not.toContain("key-abc");
    // A deployment hosting its own disposable chain names the private container; nothing else changes.
    const hosted = { ...base, VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: profile("local-competitive", 31337), VECTOR_COMPETITIVE_RPC_URL: "http://anvil:8545" };
    expect(configurationReport(hosted).problems.join()).toMatch(/RPC_URL: must be an https URL/);
    expect(configurationReport({ ...hosted, VECTOR_LOCAL_CHAIN_HOST: "anvil" })).toMatchObject({ ok: true });
    expect(configurationReport({ ...hosted, VECTOR_LOCAL_CHAIN_HOST: "other" }).problems.join()).toMatch(/RPC_URL/);
    expect(configurationReport({ ...hosted, VECTOR_LOCAL_CHAIN_HOST: "anvil.example.com" }).problems.join()).toMatch(/VECTOR_LOCAL_CHAIN_HOST/);
    // Never for Base Sepolia: the hosted name does not make plain HTTP acceptable there.
    expect(configurationReport({ ...sepolia, VECTOR_LOCAL_CHAIN_HOST: "anvil", VECTOR_COMPETITIVE_RPC_URL: "http://anvil:8545" }).problems.join()).toMatch(/RPC_URL/);
    const retired = configurationReport({ ...base, VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK: "3" });
    expect(retired.problems.join()).toMatch(/RESERVATIONS_PER_TASK: no longer supported/);
  });
});
