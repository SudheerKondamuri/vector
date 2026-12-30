import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { NOTIFICATION_KINDS } from "../../lib/competitive/notifications";
import { newsOf } from "../../lib/app-data/news";
import type { NotificationItem } from "../../lib/app-data/types";
import { amount, article, count, day, left, list, lower, networkOf, noun, shortAddress, size, span, upper } from "../../lib/app-data/words";

const now = new Date(2026, 11, 30, 14, 0).getTime(), at = (days: number, hours = 14, minutes = 0) => new Date(2026, 11, 30 + days, hours, minutes).toISOString();

describe("how the application writes things", () => {
  it("counts in words up to nine", () => {
    assert.deepEqual([0, 1, 2, 9, 10, 1200].map(value => count(value, "design")), ["No designs", "One design", "Two designs", "Nine designs", "10 designs", "1,200 designs"]);
    assert.equal(count(1, "person wants", "people want"), "One person wants");
    assert.equal(lower("Two places"), "two places");
    assert.deepEqual([[], ["a"], ["a", "b"], ["a", "b", "c"]].map(list), ["", "a", "a and b", "a, b and c"]);
  });

  it("shortens an address to how it begins and ends, and names the network that holds the money", () => {
    assert.equal(shortAddress("0x1234567890abcdef1234567890abcdef12345678"), "0x1234…5678");
    assert.equal(networkOf(84532), "the test network Base Sepolia");
    assert.equal(upper(networkOf(31337)), "A local test network");
  });

  it("says days as people do, by the calendar and not by 24 hours", () => {
    assert.equal(day(at(0, 23, 59), now), "today at 23:59");
    assert.equal(day(at(1, 0, 5), now), "tomorrow at 00:05");
    assert.equal(day(at(-1, 23, 0), now), "yesterday at 23:00");
    assert.equal(day(at(2), now), "Friday 1 January");
    assert.equal(day(at(20), now), "19 January");
    assert.equal(day(at(-20), now), "10 December");
    assert.equal(day(at(400), now), "3 February 2028");
  });

  it("names a length of time in one unit", () => {
    assert.deepEqual([20, 60, 1800, 5400, 7200, 86_400, 129_600, 172_800, 604_800].map(span), ["1 minute", "1 minute", "30 minutes", "90 minutes", "2 hours", "24 hours", "36 hours", "2 days", "7 days"]);
    assert.equal(left(at(0, 15), now), "60 minutes");
    assert.equal(left(at(0, 13), now), null);
  });

  it("writes amounts and sizes without what says nothing", () => {
    assert.equal(amount({ display: "60.00 TEST", symbol: "TEST" }), "60");
    assert.equal(amount({ display: "1,250.50 USDC", symbol: "USDC" }), "1,250.50");
    assert.deepEqual([0, 1, 900, 1536, 1_048_576, 157_286_400].map(size), ["0 bytes", "1 byte", "900 bytes", "1.5 KB", "1 MB", "150 MB"]);
  });

  it("calls a delivery by its name where the agreement gives it one", () => {
    assert.deepEqual(noun([{ name: "design.png", format: "file" }]), ["design", "designs"]);
    assert.deepEqual(noun([{ name: "summary.json", format: "json" }]), ["summary", "summaries"]);
    assert.deepEqual(noun([{ name: "changes", format: "change-set" }]), ["change", "changes"]);
    // One design in two formats with a word about it is still a design, and a report with its sources a report.
    assert.deepEqual(noun([{ name: "design.png", format: "file" }, { name: "design.svg", format: "file" }, { name: "explanation.md", format: "markdown" }]), ["design", "designs"]);
    assert.deepEqual(noun([{ name: "report.md", format: "markdown" }, { name: "supporting-files.zip", format: "file" }]), ["report", "reports"]);
    assert.deepEqual(noun([{ name: "changes", format: "change-set" }, { name: "changes.md", format: "markdown" }]), ["delivery", "deliveries"]);
    for (const other of [undefined, [], [{ name: "x9.bin", format: "file" }], [{ name: "report.md", format: "markdown" }, { name: "data.csv", format: "csv" }]]) assert.deepEqual(noun(other), ["delivery", "deliveries"]);
    assert.deepEqual([article("answer"), article("design")], ["an answer", "a design"]);
  });
});

describe("what happened to an agreement", () => {
  const item = (id: string, taskId: string, kind: string, createdAt: string, readAt: string | null = null) => ({ id, taskId, taskTitle: `Task ${taskId}`, kind, message: `The message of ${kind}`, createdAt, readAt }) as unknown as NotificationItem;
  it("tells one story for each agreement, the newest first", () => {
    const news = newsOf([item("4", "b", "proposal-received", "2026-12-30T10:00:00Z"), item("3", "a", "dispute-opened", "2026-12-30T09:00:00Z"), item("2", "a", "dispute-opened", "2026-12-30T08:00:00Z", "2026-12-30T08:30:00Z"), item("1", "a", "verification-complete", "2026-12-29T08:00:00Z", "x")], id => id === "a" ? "participant" : null);
    assert.deepEqual(news.map(each => [each.id, each.fresh, each.text, each.unread]), [["b", true, "One person wants to do it.", ["4"]], ["a", true, "Two objections came in. Your work is checked.", ["3"]]]);
  });
  it("falls back to the server's own words for what it does not know", () => {
    assert.equal(newsOf([item("1", "a", "something-new", "2026-12-30T10:00:00Z")])[0].text, "The message of something-new");
  });
  it("has a sentence of its own for everything that the server tells", () => {
    // One sentence is so short that both use it.
    const shared = "resolution-finalized";
    for (const [kind, message] of Object.entries(NOTIFICATION_KINDS)) {
      const [{ text }] = newsOf([{ ...item("1", "a", kind, "2026-12-30T10:00:00Z"), message }]);
      if (kind !== shared) assert.notEqual(text, message, kind);
      assert.match(text, /^[A-Z].+\.$/, kind);
    }
  });
  it("does not repeat what later news made untrue", () => {
    assert.equal(newsOf(["settlement-recorded", "release-ready", "release-requested", "verification-complete"].map((kind, index) => item(String(index), "a", kind, "2026-12-30T10:00:00Z")))[0].text, "The money has moved. One delivery is checked.");
    assert.equal(newsOf(["outcome-announced", "outcome-signed"].map((kind, index) => item(String(index), "a", kind, "2026-12-30T10:00:00Z")))[0].text, "The outcome is announced on the chain. The money can move 48 hours later.");
  });
  it("says at most three things about one agreement", () => {
    const kinds = ["appointed", "appointment-accepted", "challenge-window-open", "dispute-opened", "settlement-recorded"];
    assert.equal(newsOf(kinds.map((kind, index) => item(String(index), "a", kind, "2026-12-30T10:00:00Z")))[0].text.match(/\./g)!.length, 3);
  });
});
