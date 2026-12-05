/**
 * Phase 2 security review regressions: optional re-entry limits, machine-readable errors, notifications and cursor recovery.
 * The PostgreSQL cases run only against a disposable loopback vector_*test database.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { reservationLimits, reservationRefusal } from "../../lib/competitive/marketplace";
import { errorCode, PilotError } from "../../lib/platform/errors";
import { listNotifications, markNotificationsRead, notify } from "../../lib/competitive/notifications";
import { disposableSchema, person, seedPeople, seedTask, testDatabaseUrl } from "../support/pg-fixture";

describe("optional re-entry limits (U-8 unresolved: off by default)", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const off = reservationLimits({});
  it("applies no limit unless a deployment configures one", () => {
    expect(off).toEqual({ perTask: null, cooldownSeconds: 0 });
    expect(reservationRefusal({ count: 50, last: new Date(now.getTime() - 1), now }, off)).toBeNull();
  });
  it("enforces a configured per-task cap", () => {
    const limits = reservationLimits({ VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK: "3" });
    const refusal = reservationRefusal({ count: 3, last: null, now }, limits);
    expect(refusal?.status).toBe(409);
    expect(refusal && errorCode(refusal)).toBe("reservation-limit");
    expect(reservationRefusal({ count: 2, last: null, now }, limits)).toBeNull();
  });
  it("applies a configured cool-down from the latest release or expiry on the database clock", () => {
    const limits = reservationLimits({ VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS: "900" });
    const refusal = reservationRefusal({ count: 1, last: new Date(now.getTime() - 60_000), now }, limits);
    expect(refusal).toMatchObject({ status: 429, retryAfter: 840, code: "reservation-cooldown" });
    expect(reservationRefusal({ count: 1, last: new Date(now.getTime() - 900_001), now }, limits)).toBeNull();
  });
  it("validates the settings", () => {
    for (const bad of ["0", "1.5", "1001", "many"]) expect(() => reservationLimits({ VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK: bad })).toThrow(PilotError);
    for (const bad of ["-1", "1.5", "86401", "soon"]) expect(() => reservationLimits({ VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS: bad })).toThrow(PilotError);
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
