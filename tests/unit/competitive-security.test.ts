/**
 * Phase 2 security review regressions: optional re-entry limits, machine-readable errors, notifications and cursor recovery.
 * The PostgreSQL cases run only against a disposable loopback vector_*test database.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { reservationRefusal } from "../../lib/competitive/marketplace";
import { agreementPolicies, confirmationDepth, correctionsEnabled, participationLimits } from "../../lib/competitive/policies";
import { draftInput } from "../../lib/competitive/validation";

const draft = (participation: { maxReservationsPerAccount?: number; cooldownMinutes?: number; reservationMinutes?: number }) =>
  ({ submissionDeadline: "2030-01-01T00:00:00.000Z", reviewHours: 1, challengeHours: 1, participation });
import { errorCode, PilotError } from "../../lib/platform/errors";
import { listNotifications, markNotificationsRead, notify } from "../../lib/competitive/notifications";
import { disposableSchema, person, seedPeople, seedTask, testDatabaseUrl } from "../support/pg-fixture";

describe("per-task reservation terms (provisional policies per-task-reservation-limits@1, per-task-reservation-terms@2 and per-task-participation-terms@3)", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  it("applies no limit unless the committed agreement sets one, and none for agreements without policies", () => {
    expect(participationLimits(null)).toEqual({ mode: "open", maxReservationsPerAccount: null, cooldownSeconds: 0, reservationSeconds: 1800, maxHoldSeconds: null, maxRevisions: 1 });
    const open = participationLimits(agreementPolicies(draft({})));
    expect(open).toEqual({ mode: "open", maxReservationsPerAccount: null, cooldownSeconds: 0, reservationSeconds: 1800, maxHoldSeconds: null, maxRevisions: 1 });
    expect(reservationRefusal({ count: 50, last: new Date(now.getTime() - 1), now }, open)).toBeNull();
  });
  it("enforces a committed per-account cap", () => {
    const limits = participationLimits(agreementPolicies(draft({ maxReservationsPerAccount: 3 })));
    const refusal = reservationRefusal({ count: 3, last: null, now }, limits);
    expect(refusal?.status).toBe(409);
    expect(refusal && errorCode(refusal)).toBe("reservation-limit");
    expect(reservationRefusal({ count: 2, last: null, now }, limits)).toBeNull();
  });
  it("applies a committed cool-down from the latest release or expiry on the database clock", () => {
    const limits = participationLimits(agreementPolicies(draft({ cooldownMinutes: 15 })));
    const refusal = reservationRefusal({ count: 1, last: new Date(now.getTime() - 60_000), now }, limits);
    expect(refusal).toMatchObject({ status: 429, retryAfter: 840, code: "reservation-cooldown" });
    expect(reservationRefusal({ count: 1, last: new Date(now.getTime() - 900_001), now }, limits)).toBeNull();
  });
  it("commits the reservation duration under per-task-participation-terms@3, still reads it under per-task-reservation-terms@2, and keeps 30 minutes for agreements committed under set @1", () => {
    const committed = agreementPolicies(draft({ reservationMinutes: 240 }));
    expect(committed.participation).toMatchObject({ id: "per-task-participation-terms@3", reservationSeconds: 14_400, maxRevisions: 1 });
    // Agreements on escrow generation 2 keep the terms that they were committed with.
    const second = agreementPolicies(draft({ reservationMinutes: 240 }), { version: 2 });
    expect(second.participation).toMatchObject({ id: "per-task-reservation-terms@2", reservationSeconds: 14_400 });
    for (const later of ["mode", "maxHoldSeconds", "maxRevisions"]) expect(second.participation).not.toHaveProperty(later);
    expect(second.participation.summary).toBe("A reservation holds a slot for 240 minutes or until the submission deadline, whichever is earlier. No reservation limits. An account may release and reserve again while slots are open.");
    expect(participationLimits(second)).toMatchObject({ reservationSeconds: 14_400, maxRevisions: 1 });
    expect(committed.participation.summary).toMatch(/4 hours or until the submission deadline/);
    expect(participationLimits(committed).reservationSeconds).toBe(14_400);
    // A manifest sealed under set @1 has no duration field and keeps its committed fixed 30 minutes; a duration smuggled
    // into a legacy participation record is ignored rather than honoured.
    const legacy = { ...committed, set: "vector-mvp-provisional@1",
      participation: { id: "per-task-reservation-limits@1", maxReservationsPerAccount: 2, cooldownSeconds: 60, summary: "legacy" } } as unknown as ReturnType<typeof agreementPolicies>;
    expect(participationLimits(legacy)).toEqual({ mode: "open", maxReservationsPerAccount: 2, cooldownSeconds: 60, reservationSeconds: 1800, maxHoldSeconds: null, maxRevisions: 1 });
    expect(participationLimits({ ...legacy, participation: { ...legacy.participation, reservationSeconds: 99_999 } }).reservationSeconds).toBe(1800);
    expect(correctionsEnabled(legacy)).toBe(true);
  });
  it("bounds the committed reservation duration from 5 minutes to 7 days", () => {
    const base = { title: "T", objective: "O", scope: "S" };
    for (const minutes of [5, 10_080]) expect(draftInput({ ...base, participation: { reservationMinutes: minutes } }).participation).toEqual({ reservationMinutes: minutes });
    for (const minutes of [4, 10_081, 2.5, "60"]) expect(() => draftInput({ ...base, participation: { reservationMinutes: minutes } })).toThrow(PilotError);
  });
  it("fails closed on a policy set this build does not know", () => {
    const unknown = { ...agreementPolicies(draft({})), set: "vector-mvp-provisional@9" } as ReturnType<typeof agreementPolicies>;
    expect(() => participationLimits(unknown)).toThrow(/policy set this build does not support/);
    expect(() => correctionsEnabled(unknown)).toThrow(PilotError);
    expect(correctionsEnabled(null)).toBe(false);
    expect(correctionsEnabled(agreementPolicies(draft({})))).toBe(true);
  });
  it("discloses the committed fallback time and its limitations in the agreement", () => {
    // Policy set @4 (escrow generation 4): the refund opens five days after the challenge window, unless an outcome was announced.
    const checked = { ...draft({}), criteria: [{ id: "shape", description: "Valid.", deliverable: "answer.json", method: "artifact-format@1" }] } as Parameters<typeof agreementPolicies>[0];
    const reviewed = { ...checked, primaryReviewerId: "reviewer-a", backupReviewerId: "reviewer-b" };
    const attestor = `0x${"ef".repeat(20)}`;
    const standing = agreementPolicies(reviewed, { version: 4, attestor });
    expect(standing).toMatchObject({ set: "vector-mvp-provisional@4", provisional: true, fallback: { id: "sponsor-refund-after-timeout@1", availableAt: "2030-01-06T02:00:00.000Z" },
      settlement: { id: "standing-outcome@1", attestor, reviewed: true, proposalHours: 48 }, selection: { id: "outcome-impact@1", unresolvedRefund: true } });
    // The attestor's power and what remains when nobody acts are named in the agreement itself.
    expect(standing.fallback.limitations.join(" ")).toContain(attestor);
    expect(agreementPolicies(reviewed).fallback.limitations.join(" ")).toMatch(/names no attestor.*valid winner goes unpaid/);
    const alone = agreementPolicies(checked, { version: 4, attestor });
    expect(alone.fallback.limitations.join(" ")).toMatch(/Without reviewers, the reward then returns to the sponsor.*Nobody can overrule an automatic result/);
    // What happens to a check that cannot be completed, and who can correct one, follows the reviewers that the agreement has.
    for (const committed of [alone, standing]) expect(committed.fallback.limitations).toContain("If a check cannot be completed and its result could change the outcome, the reward goes back to the sponsor.");
    expect([alone.selection!.summary, alone.correction.summary].join(" ")).toMatch(/still not completed 48 hours after the challenge window.*has no reviewers/);
    expect([standing.selection!.summary, standing.correction.summary].join(" ")).toMatch(/a reviewer then declares it beyond repair.*the reviewer whose turn it is/);
    expect(standing.correction).toMatchObject({ id: "reviewer-evidence-correction@1", maxCorrectionsPerSubmission: 2 });
    // Policy set @3 (escrow generation 3) is unchanged: 48 hours of authorization and 72 of recovery.
    const policies = agreementPolicies(draft({}), { version: 3 });
    expect(policies).toMatchObject({ set: "vector-mvp-provisional@3", provisional: true, fallback: { id: "sponsor-refund-after-authorization-timeout@1", availableAt: "2030-01-06T02:00:00.000Z" },
      settlement: { id: "reviewer-authorization-lanes@1", recoveryHours: 72 }, selection: { id: "outcome-impact@1", unresolvedRefund: true } });
    expect(policies.fallback.limitations.length).toBeGreaterThanOrEqual(3);
    // The historical @2 terms are unchanged for agreements on escrow generation 2.
    const legacy = agreementPolicies(draft({}), { version: 2 });
    expect(legacy).toMatchObject({ set: "vector-mvp-provisional@2", provisional: true, fallback: { id: "sponsor-refund-after-reviewer-timeout@1", availableAt: "2030-01-03T02:00:00.000Z" } });
    expect(legacy).not.toHaveProperty("selection");
    expect(legacy.settlement).toEqual({ id: "reviewer-signature@1", summary: expect.any(String) });
    expect(legacy.fallback.limitations.length).toBeGreaterThanOrEqual(3);
  });
  it("reads the confirmation depth from the profile, or a bounded override", () => {
    expect(confirmationDepth({ id: "local-competitive", version: 2, chainId: 31337 }, {})).toBe(2);
    expect(confirmationDepth({ id: "base-sepolia-competitive", version: 2, chainId: 84532 }, {})).toBe(10);
    expect(confirmationDepth({ id: "base-sepolia-competitive", version: 2, chainId: 84532 }, { VECTOR_COMPETITIVE_CONFIRMATIONS: "20" })).toBe(20);
    for (const bad of ["1", "65", "2.5", "x"]) expect(() => confirmationDepth({ id: "local-competitive", version: 2, chainId: 31337 }, { VECTOR_COMPETITIVE_CONFIRMATIONS: bad })).toThrow(PilotError);
    // An override can only raise the profile's depth: Base Sepolia cannot be lowered below 10.
    expect(() => confirmationDepth({ id: "base-sepolia-competitive", version: 2, chainId: 84532 }, { VECTOR_COMPETITIVE_CONFIRMATIONS: "2" })).toThrow(/from 10 to 64/);
  });
  it("validates the draft terms", () => {
    for (const bad of [0, 1.5, 1001, "3"]) expect(() => draftInput({ participation: { maxReservationsPerAccount: bad } })).toThrow(PilotError);
    for (const bad of [-1, 1.5, 1441, "soon"]) expect(() => draftInput({ participation: { cooldownMinutes: bad } })).toThrow(PilotError);
    expect(() => draftInput({ participation: { perTask: 3 } })).toThrow(PilotError);
    expect(draftInput({ participation: { maxReservationsPerAccount: 2, cooldownMinutes: 0 } }).participation).toEqual({ maxReservationsPerAccount: 2, cooldownMinutes: 0 });
  });
  it("derives stable codes for errors without one", () => {
    expect(errorCode(new PilotError(404, "x"))).toBe("not-found");
    expect(errorCode(new PilotError(418, "x"))).toBe("http-418");
    expect(errorCode(new PilotError(409, "x", undefined, undefined, "manifest-changed"))).toBe("manifest-changed");
  });
});

describe.skipIf(!testDatabaseUrl)("notifications and reconciliation recovery on PostgreSQL", () => {
  let pool: pg.Pool;
  let database: string;
  const sponsor = person("security-sponsor");
  const stranger = person("security-stranger");
  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "p2sec"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    await seedPeople([sponsor, stranger]);
  });
  afterAll(async () => { vi.unstubAllEnvs(); await pool?.end(); });

  it("delivers each notification once, only to its recipient, and lets only the recipient mark it read", async () => {
    const task = await seedTask(pool, { owner: sponsor.id, deliverables: [{ name: "a.json", format: "json" }], criteria: [{ id: "c1", method: "manual", deliverable: "a.json" }] });
    const client = await pool.connect();
    try {
      for (let index = 0; index < 2; index++) {
        await notify(client, { taskId: task.id, kind: "sponsor-review-open", subject: "window-1", recipients: [sponsor.id, sponsor.id, null] });
      }
    } finally { client.release(); }
    const mine = await listNotifications(sponsor.session);
    expect(mine.notifications).toHaveLength(1);
    expect(mine.notifications[0]).toMatchObject({ taskId: task.id, kind: "sponsor-review-open", readAt: null, message: expect.stringMatching(/review window is open/) });
    expect((await listNotifications(stranger.session)).notifications).toEqual([]);
    const ids = [mine.notifications[0].id];
    expect(await markNotificationsRead(stranger.session, { ids })).toEqual({ marked: 0 });
    for (const bad of [[], ["0"], ["x"], ["9223372036854775808"], ["9999999999999999999"], Array.from({ length: 101 }, (_, index) => String(index + 1))]) {
      expect(() => markNotificationsRead(sponsor.session, { ids: bad })).toThrow(PilotError);
    }
    expect(await markNotificationsRead(sponsor.session, { ids })).toEqual({ marked: 1 });
    expect(await markNotificationsRead(sponsor.session, { ids })).toEqual({ marked: 0 });
    expect((await listNotifications(sponsor.session, true)).notifications).toEqual([]);
  });

  it("rewinds a stopped reconciliation cursor only when no receipt would be orphaned", async () => {
    const task = await seedTask(pool, { deliverables: [{ name: "a.json", format: "json" }], criteria: [{ id: "c1", method: "manual", deliverable: "a.json" }] });
    await pool.query(`INSERT INTO vector_competitive_chain_cursors (task_id, next_block, anchor_hash, last_error) VALUES ($1, 500, $2, 'reorg-detected')
      ON CONFLICT (task_id) DO UPDATE SET next_block = 500, anchor_hash = $2, last_error = 'reorg-detected'`, [task.id, `0x${"aa".repeat(32)}`]);
    await pool.query(`INSERT INTO vector_competitive_settlement_receipts (task_id, tx_hash, block_hash, block_number, event_index, event, content)
      VALUES ($1, $2, $3, 300, 0, 'funded', '{}')`, [task.id, `0x${"11".repeat(32)}`, `0x${"22".repeat(32)}`]);
    const run = (...args: string[]) => promisify(execFile)(process.execPath, ["scripts/competitive-cursor.mjs", ...args], { env: { ...process.env, DATABASE_URL: database } });
    const status = JSON.parse((await run("--status")).stdout);
    expect(status.cursors.find((item: { taskId: string }) => item.taskId === task.id)).toMatchObject({ nextBlock: "500", lastError: "reorg-detected" });
    await expect(run("--rewind", task.id, "200")).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/1 receipt\(s\) .*never deleted/) });
    expect(JSON.parse((await run("--rewind", task.id, "301")).stdout)).toMatchObject({ rewoundFrom: "500", nextBlock: "301", previousError: "reorg-detected" });
    const { rows: [cursor] } = await pool.query("SELECT next_block::text, anchor_hash, last_error, complete FROM vector_competitive_chain_cursors WHERE task_id = $1", [task.id]);
    expect(cursor).toEqual({ next_block: "301", anchor_hash: null, last_error: null, complete: false });
  });
});
