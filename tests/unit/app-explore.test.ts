import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { Row } from "../../lib/app-data/board";
import { addressOf, ANY, askedIn, briefly, isExact, isNarrow, mineIn, paysFor, placesDrawn, placesText, queryOf, type Asked } from "../../lib/app-data/explore";
import type { DiscoveryTask } from "../../lib/app-data/types";
import { discoveryQuery } from "../../lib/competitive/marketplace";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const read = (address: string) => askedIn(new URL(address, "http://local").searchParams);
const full: Asked = { work: "code", pays: "50", first: "places", find: "rounding rules", checked: "automatic", part: "claim", winner: "first-valid", free: true };

describe("what somebody looks for", () => {
  it("stands in the address and comes back from it", () => {
    assert.equal(addressOf(ANY), "/explore");
    assert.equal(addressOf(full), "/explore?work=code&pays=50&first=places&checked=automatic&part=claim&winner=first-valid&q=rounding+rules&free=1");
    for (const asked of [ANY, full, { ...ANY, first: "deadline" as const }, { ...ANY, pays: "0.5" }, { ...ANY, find: "100% & more" }]) assert.deepEqual(read(addressOf(asked)), asked);
  });
  it("ignores what an address cannot ask for", () => {
    assert.deepEqual(read("/explore?work=toString&pays=-5&first=cheapest&checked=all&part=me&winner=&free=yes&page=3"), ANY);
    assert.deepEqual([read("/explore?pays=0").pays, read("/explore?pays=1e9").pays, read("/explore?pays=12.5").pays], ["0", "0", "12.5"]);
    assert.equal(read(`/explore?q=${"x".repeat(300)}`).find.length, 200);
  });
  it("asks the server only for what it understands", () => {
    const params = (asked: Asked, decimals: number | null = 6, cursor?: string) => new URLSearchParams(Object.entries(queryOf(asked, decimals, cursor)).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]));
    assert.deepEqual(discoveryQuery(params(full, 6, "o20")), { q: "rounding rules", mode: "automatic", selection: "first-valid", participation: "claim", openSlots: true, formats: ["change-set", "unified-diff"], minRewardAtomic: "50000000", sort: "places", limit: 20, offset: 20 });
    assert.deepEqual(discoveryQuery(params(ANY)), { q: null, mode: null, selection: null, participation: null, openSlots: false, formats: null, minRewardAtomic: null, sort: "reward", limit: 20, offset: 0 });
    for (const work of ["data", "text", "files"] as const) assert.ok(discoveryQuery(params({ ...ANY, work })).formats!.length);
    // Without the decimals an amount would be asked for wrongly, so it is not asked at all.
    assert.equal(queryOf(full, null).minRewardAtomic, undefined);
  });
  it("knows whether something is left out", () => {
    assert.deepEqual([ANY, { ...ANY, first: "newest" as const }, { ...ANY, pays: "10" }, { ...ANY, find: " " }, { ...ANY, free: true }].map(isNarrow), [false, false, true, false, true]);
    assert.deepEqual([ANY, { ...ANY, work: "code" as const }, { ...ANY, free: true }, { ...ANY, winner: "sponsor-choice" as const }].map(isExact), [false, false, true, true]);
  });
  it("offers the amount from the address next to the usual ones", () => {
    assert.deepEqual(Object.values(paysFor("0")), ["any amount", "10 or more", "50 or more", "100 or more", "500 or more"]);
    assert.deepEqual(Object.keys(paysFor("75")), ["0", "10", "50", "75", "100", "500"]);
    assert.equal(paysFor("2500")["2500"], "2,500 or more");
  });
});

describe("an open agreement in the list", () => {
  const policies = (mode: string) => ({ participation: { mode } }) as DiscoveryTask["policies"], item = (capacity: number, availableSlots: number, mode = "open") => ({ capacity, availableSlots, policies: policies(mode), submissionDeadline: "2027-01-13T10:00:00Z" });
  it("says how many places are free", () => {
    const says = (...given: Parameters<typeof item>) => placesText(item(...given), null, NOW).replace(/, until .*/, "");
    assert.deepEqual([says(3, 3), says(3, 1), says(3, 0), says(1, 1), says(1, 0), says(40, 12), says(1, 1, "assigned"), says(1, 0, "assigned"), says(1, 1, "claim")],
      ["three of three places free", "one of three places free", "all three places taken", "one place, free", "one place, taken", "12 of 40 places free", "the sponsor chooses one person", "the sponsor chose somebody", "one place, free"]);
    assert.equal(placesText(item(3, 1), "place", NOW), "you take part, until 13 January");
    assert.equal(placesText(item(3, 1), "sponsor", NOW), "your own agreement, until 13 January");
    assert.match(placesText({ ...item(3, 1), submissionDeadline: new Date(NOW + 3_600_000).toISOString() }, null, NOW), /free, until (today|tomorrow) at \d\d:\d\d$/);
  });
  it("draws a share of many places that is never wrong about none or all", () => {
    assert.deepEqual([placesDrawn({ capacity: 3, availableSlots: 1 }), placesDrawn({ capacity: 1000, availableSlots: 999 }), placesDrawn({ capacity: 1000, availableSlots: 1 }), placesDrawn({ capacity: 40, availableSlots: 0 }), placesDrawn({ capacity: 40, availableSlots: 40 }), placesDrawn({ capacity: 10, availableSlots: 4 })],
      [{ all: 3, free: 1 }, { all: 5, free: 4 }, { all: 5, free: 1 }, { all: 5, free: 0 }, { all: 5, free: 5 }, { all: 5, free: 2 }]);
  });
  it("knows what the viewer is in it", () => {
    const rows = [{ id: "a", role: "participant", group: "running", place: {} }, { id: "b", role: "participant", group: "running", place: null }, { id: "c", role: "participant", group: "over", place: {} }] as Row[];
    assert.deepEqual(["a", "b", "c", "d"].map(id => mineIn({ id, role: "participant" }, rows)), ["place", "offer", null, null]);
    assert.deepEqual([mineIn({ id: "x", role: "sponsor" }, null), mineIn({ id: "x", role: "reviewer" }, rows), mineIn({ id: "a", role: null }, null)], ["sponsor", "reviewer", null]);
  });
  it("shortens a long text at a word", () => {
    assert.deepEqual(briefly("One.\n\nTwo.\n \nThree."), ["One.", "Two.", "Three."]);
    const [only, ...more] = briefly("word ".repeat(300));
    assert.ok(only.endsWith("word …") && only.length < 525 && !more.length);
    assert.deepEqual(briefly(`${"a".repeat(500)}\n\nanother part`), [`${"a".repeat(500)}`, "another part"]);
    assert.deepEqual(briefly(`${"a".repeat(500)}\n\nanother part that is longer than what is left of it`), [`${"a".repeat(500)} …`]);
  });
});
