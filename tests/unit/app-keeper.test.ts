import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { VectorApiError } from "../../lib/app-data/client";
import { Keeper, keeperFor, keeperOf, keepAll, newKeeper, type Store } from "../../lib/app-data/keeper";
import { forget } from "../../lib/app-data/live";
import type { AgreementDraft, SponsoredTaskDetail } from "../../lib/app-data/types";

/** A server that keeps one draft and refuses an old version, as the real one does. */
class Server implements Store {
  task: SponsoredTaskDetail | null = null; sent: string[] = []; made = 0; /** What the next requests come to. */ answers: (Error | null)[] = []; /** Holds the next answer back. */ hold: Promise<void> | null = null;
  private async answer() { const hold = this.hold; this.hold = null; if (hold) await hold; const failure = this.answers.shift(); if (failure) throw failure; }
  private put(draft: AgreementDraft, part: object = {}) { this.task = { ...(this.task ?? { id: `a${++this.made}`, state: "draft", revision: 0, inputs: [], materials: [] }), draft: structuredClone(draft), ...part } as SponsoredTaskDetail; this.task = { ...this.task, revision: this.task.revision + 1 }; return { task: this.task }; }
  private same(revision: number) { if (revision !== this.task?.revision) throw new VectorApiError(409, "Changed.", undefined, undefined, "revision-conflict"); }
  async createTaskDraft(draft: AgreementDraft) { await this.answer(); this.task = null; this.sent.push(`new ${draft.title ?? ""}`); return this.put(draft); }
  async updateTaskDraft(_: string, revision: number, draft: AgreementDraft) { await this.answer(); this.same(revision); this.sent.push(draft.title ?? ""); return this.put(draft); }
  async getSponsoredTask() { await this.answer(); return { task: this.task! }; }
  async commitTask(_: string, revision: number) { await this.answer(); this.same(revision); return this.put(this.task!.draft, { state: "committed" }); }
  async deleteDraft(_: string, revision: number) { await this.answer(); this.same(revision); this.task = null; }
  /** Somebody works on it in another window. */
  elsewhere(title: string) { this.put({ ...this.task!.draft, title }); }
}
const away = () => new VectorApiError(503, "Away."), saved = (keeper: Keeper) => [keeper.get().keeping, keeper.get().draft.title];

describe("a draft that keeps itself", () => {
  let server: Server;
  beforeEach(() => { forget(); vi.useFakeTimers(); server = new Server(); });
  afterEach(() => { vi.useRealTimers(); });
  const open = async (title = "One") => { await server.createTaskDraft({ title }); server.sent = []; return new Keeper(server, server.task); };

  it("is stored a moment after the last letter, not after each", async () => {
    const keeper = await open();
    for (const title of ["O", "On", "Only"]) { keeper.change({ title }); await vi.advanceTimersByTimeAsync(300); }
    assert.deepEqual([server.sent, keeper.get().keeping], [[], "changed"]);
    await vi.advanceTimersByTimeAsync(1_000);
    assert.deepEqual([server.sent, saved(keeper)], [["Only"], ["saved", "Only"]]);
    // The same text again is nothing to send.
    keeper.change({ title: "Other" }); keeper.change({ title: "Only" }); await vi.advanceTimersByTimeAsync(2_000);
    assert.deepEqual([server.sent, keeper.get().keeping, keeper.open], [["Only"], "saved", false]);
  });

  it("gets its number with the first word, once", async () => {
    const born: string[] = [], keeper = newKeeper(server, task => born.push(task.id));
    assert.equal(newKeeper(server, () => {}), keeper);
    let go!: () => void; server.hold = new Promise(done => { go = done; });
    keeper.change({ title: "A" }); await vi.advanceTimersByTimeAsync(1_000);
    // Still typing while the first answer is on its way.
    keeper.change({ title: "A word" }); go(); await vi.advanceTimersByTimeAsync(3_000);
    assert.deepEqual([server.sent, server.made, born, saved(keeper)], [["new A", "A word"], 1, ["a1"], ["saved", "A word"]]);
    assert.equal(keeperOf("a1"), keeper);
    assert.notEqual(newKeeper(server, () => {}), keeper);
  });

  it("goes on by itself when the server comes back", async () => {
    const keeper = await open(); server.answers = [away(), away()];
    keeper.change({ title: "Two" }); await vi.advanceTimersByTimeAsync(1_000);
    assert.deepEqual([saved(keeper), keeper.open], [["away", "Two"], true]);
    await vi.advanceTimersByTimeAsync(10_000);
    assert.deepEqual([server.sent, saved(keeper), keeper.open], [["Two"], ["saved", "Two"], false]);
  });

  it("says why something cannot be stored, and tries again with the next change", async () => {
    const keeper = await open(); server.answers = [new VectorApiError(400, "Too long.")];
    keeper.change({ title: "Two" }); await vi.advanceTimersByTimeAsync(5_000);
    assert.deepEqual([keeper.get().keeping, keeper.get().problem, server.sent], ["refused", "Too long.", []]);
    keeper.change({ title: "Three" }); await vi.advanceTimersByTimeAsync(1_000);
    assert.deepEqual([keeper.get().keeping, keeper.get().problem, server.sent], ["saved", null, ["Three"]]);
  });

  it("never overwrites what another window wrote without asking", async () => {
    const keeper = await open(); server.elsewhere("Theirs");
    keeper.change({ title: "Mine" }); await vi.advanceTimersByTimeAsync(1_000); keeper.change({ title: "Mine too" }); await vi.advanceTimersByTimeAsync(5_000);
    assert.deepEqual([saved(keeper), server.task!.draft.title, await keeper.keep()], [["conflict", "Mine too"], "Theirs", false]);
    assert.match(await keeper.fix() ?? "", /Another window/);
    await keeper.mine();
    assert.deepEqual([saved(keeper), server.task!.draft.title], [["saved", "Mine too"], "Mine too"]);
    server.elsewhere("Theirs again"); keeper.change({ title: "Lost" }); await vi.advanceTimersByTimeAsync(1_000); await keeper.theirs();
    assert.deepEqual([saved(keeper), keeper.open], [["saved", "Theirs again"], false]);
  });

  it("follows another window as long as nothing was changed here", async () => {
    const keeper = await open(); server.elsewhere("Theirs"); await keeper.look();
    assert.deepEqual(saved(keeper), ["saved", "Theirs"]);
    keeper.change({ title: "Mine" }); server.elsewhere("Theirs again"); await keeper.look();
    assert.equal(keeper.get().draft.title, "Mine");
  });

  it("adds a file to the version that is stored, and keeps the text meanwhile", async () => {
    const keeper = await open(), attach = vi.fn(async (task: SponsoredTaskDetail) => { assert.equal(task.revision, server.task!.revision); server.elsewhere(task.draft.title!); return server.task!; });
    let read!: () => void; const reading = new Promise<void>(done => { read = done; });
    const adding = keeper.add("a.csv", async tell => { tell("Sending it", .5); await reading; }, attach);
    assert.deepEqual(keeper.get().coming, [{ name: "a.csv", what: "Sending it", share: .5 }]);
    keeper.change({ title: "Two" }); await vi.advanceTimersByTimeAsync(1_000);
    assert.deepEqual(server.sent, ["Two"]);
    read();
    assert.deepEqual([await adding, keeper.get().coming, saved(keeper), keeper.get().task!.revision], [true, [], ["saved", "Two"], server.task!.revision]);
  });

  it("says why a file did not arrive, and knows the version afterwards", async () => {
    const keeper = await open();
    // The old file was removed, and then the new one was refused.
    assert.equal(await keeper.add("a.csv", async () => {}, async () => { server.elsewhere("One"); throw new Error("Too large."); }), false);
    assert.deepEqual([keeper.get().fault, keeper.get().coming, keeper.get().task!.revision], ["Too large.", [], server.task!.revision]);
    keeper.change({ title: "Two" }); await vi.advanceTimersByTimeAsync(1_000);
    assert.deepEqual(saved(keeper), ["saved", "Two"]);
  });

  it("stores a new text for the first file", async () => {
    const keeper = newKeeper(server, () => {});
    assert.equal(await keeper.add("a.csv", async () => "bytes", async (task, made) => { assert.deepEqual([task.id, made], ["a1", "bytes"]); return task; }), true);
    assert.equal(server.made, 1);
  });

  it("is fixed with exactly the text on the page", async () => {
    const keeper = await open(); keeper.change({ title: "Last word" });
    assert.equal(await keeper.fix(), null);
    assert.deepEqual([server.sent, server.task!.state, server.task!.draft.title, keeper.get().fixed], [["Last word"], "committed", "Last word", true]);
    keeper.change({ title: "Too late" }); await vi.advanceTimersByTimeAsync(5_000);
    assert.deepEqual([keeper.get().draft.title, server.sent.length], ["Last word", 1]);
  });

  it("does not take a lost answer for a refusal", async () => {
    const keeper = await open(); server.commitTask = async (_: string, revision: number) => { await Server.prototype.commitTask.call(server, _, revision); throw away(); };
    assert.deepEqual([await keeper.fix(), keeper.get().fixed], [null, true]);
  });
  it("says why a text cannot be fixed", async () => {
    const keeper = await open(); server.answers = [null, new VectorApiError(400, "Set a future submission deadline.")];
    assert.deepEqual([await keeper.fix(), keeper.get().fixed], ["Set a future submission deadline.", false]);
  });

  it("sends nothing after it was deleted or its author signed out", async () => {
    const gone = await open(); gone.change({ title: "Late" });
    assert.equal(await gone.remove(), null); await vi.advanceTimersByTimeAsync(5_000);
    assert.deepEqual([server.sent, server.task], [[], null]);
    await server.createTaskDraft({ title: "One" }); server.sent = [];
    const keeper = keeperFor(server, server.task!); keeper.change({ title: "Late" }); forget(); await vi.advanceTimersByTimeAsync(5_000);
    assert.deepEqual([server.sent, keeperOf(server.task!.id)], [[], null]);
  });
  it("is stored before its author signs out", async () => {
    await server.createTaskDraft({ title: "One" }); server.sent = [];
    keeperFor(server, server.task!).change({ title: "In time" }); await keepAll();
    assert.deepEqual(server.sent, ["In time"]);
  });
});
