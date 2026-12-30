import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { latest, usedWhen, working } from "../../lib/app-data/keys";

const now = Date.parse("2026-12-30T12:00:00Z"), days = (count: number) => new Date(now + count * 86_400_000).toISOString();
const key = (name: string, made: number, more: { until?: number; ended?: number; used?: string } = {}) => ({ name, createdAt: days(made), expiresAt: days(more.until ?? 30), revokedAt: more.ended === undefined ? null : days(more.ended), lastUsedAt: more.used ?? null });

describe("the keys of an account", () => {
  it("shows those that work, the newest first", () => {
    const keys = [key("old", -20), key("over", -40, { until: -10 }), key("ended", -3, { ended: -1 }), key("new", -1), key("at its last moment", -2, { until: 0 })];
    assert.deepEqual(working(keys, now).map(item => item.name), ["new", "old"]);
    assert.deepEqual(keys.map(item => item.name), ["old", "over", "ended", "new", "at its last moment"], "the list itself stays as it is");
    assert.deepEqual(working([], now), []);
  });
  it("finds the one that was used last", () => {
    assert.equal(latest([key("a", -5, { used: days(-2) }), key("b", -4), key("c", -9, { used: days(-1) })])?.name, "c");
    assert.equal(latest([key("a", -5), key("b", -4)]), null);
    assert.equal(latest([]), null);
  });
  it("says when, and nothing at all when it is not known", () => {
    assert.match(usedWhen(key("a", -5, { used: days(0) }), now)!, /^today at \d\d:\d\d$/);
    assert.match(usedWhen(key("a", -5, { used: days(-1) }), now)!, /^yesterday at \d\d:\d\d$/);
    assert.equal(usedWhen(key("a", -50, { used: days(-40) }), now), "on 20 November");
    assert.equal(usedWhen(key("a", -5), now), null);
  });
});
