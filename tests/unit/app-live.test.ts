import { strict as assert } from "node:assert";
import { beforeEach, describe, it } from "vitest";
import { forget, known, learn, problem, read, stale } from "../../lib/app-data/live";

/** An answer that comes when the test says so. */
function later<T>() { let give!: (value: T) => void; const answer = new Promise<T>(resolve => { give = resolve; }); return { load: () => answer, give }; }

describe("what the server said last", () => {
  beforeEach(forget);
  it("is asked for once, also when several parts of a page need it", async () => {
    let asked = 0;
    const slow = later<string>(), load = () => { asked++; return slow.load(); }, both = [read("a", load), read("a", load)];
    slow.give("one"); await Promise.all(both);
    assert.deepEqual([asked, known("a")], [1, "one"]);
  });
  it("is the answer to the latest question, not the one that came last", async () => {
    const [before, after] = [later<string>(), later<string>()], both = [read("a", before.load), read("a", after.load, true)];
    after.give("new"); before.give("old"); await Promise.all(both);
    assert.equal(known("a"), "new");
  });
  it("never shows one account what another account asked for", async () => {
    const [theirs, mine] = [later<string>(), later<string>()], first = read("lists", theirs.load);
    forget();
    // The next person signs in and asks the same question before the first answer is there.
    const second = read("lists", mine.load);
    theirs.give("of the one before"); await first;
    assert.equal(known("lists"), undefined);
    mine.give("mine"); await second;
    assert.equal(known("lists"), "mine");
  });
  it("keeps what is known while it asks again, and does not let a guess replace an answer", async () => {
    await read("a", async () => "answer"); learn("a", "guess"); stale("a");
    assert.equal(known("a"), "answer");
    learn("b", "guess");
    assert.equal(known("b"), "guess");
    await assert.doesNotReject(read("a", async () => { throw new Error("away"); }));
    assert.equal(known("a"), "answer");
  });
  it("clears an earlier failure when retrying or marked stale without prior data", async () => {
    const next = later<string>();
    await read("missing", async () => { throw new Error("not found"); });
    assert.ok(problem("missing") instanceof Error);
    stale("missing");
    assert.equal(problem("missing"), null);
    await read("missing", async () => { throw new Error("still away"); });
    assert.ok(problem("missing") instanceof Error);
    const retry = read("missing", next.load, true);
    assert.equal(problem("missing"), null);
    next.give("found");
    await retry;
    assert.deepEqual([problem("missing"), known("missing")], [null, "found"]);
  });
});
