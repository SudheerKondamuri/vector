/**
 * Keeps an agreement while it is written. The page changes the text, and this sends it: a moment after the last letter, one thing at a time,
 * always with the version that the server has. It lives outside the page, so nothing is lost when somebody leaves the page too early.
 */
import { isServiceUnavailableError, VectorApiError } from "./client.ts";
import { onForget } from "./live.ts";
import type { AgreementDraft, SponsoredTaskDetail } from "./types";
import { asText, BLANK, continued, isUnwritten, linked, toKeep } from "./writing.ts";

/** `refused`: the server says why it cannot be kept. `away`: it does not answer, and this tries again. `conflict`: another window changed it. */
export type Keeping = "saved" | "changed" | "saving" | "refused" | "away" | "conflict";
export interface Coming { name: string; what: string; share?: number }
export interface Sheet {
  /** As the server has it. Null before the first word. */ task: SponsoredTaskDetail | null;
  /** As the page shows it. */ draft: AgreementDraft;
  keeping: Keeping; /** What the server said, for `refused`. */ problem: string | null;
  /** Files on their way, and why the last one did not arrive. */ coming: Coming[]; fault: string | null;
  /** The text was fixed here, so it is not a draft any more. */ fixed: boolean;
}
/** What a keeper needs from the server. */
export interface Store {
  createTaskDraft(draft: AgreementDraft): Promise<{ task: SponsoredTaskDetail }>;
  updateTaskDraft(id: string, revision: number, draft: AgreementDraft): Promise<{ task: SponsoredTaskDetail }>;
  getSponsoredTask(id: string): Promise<{ task: SponsoredTaskDetail }>;
  commitTask(id: string, revision: number): Promise<{ task: SponsoredTaskDetail }>;
  deleteDraft(id: string, revision: number): Promise<unknown>;
}
export type Tell = (what: string, share?: number) => void;

const PAUSE = 900, WAITS = [3_000, 6_000, 12_000, 30_000, 60_000];
const say = (failure: unknown, other: string) => failure instanceof Error && failure.message ? failure.message : other;

export class Keeper {
  private state: Sheet;
  private listeners = new Set<() => void>();
  /** The text that the server has, to see what is different. */ private stored = "";
  private touched = false; private timer: ReturnType<typeof setTimeout> | undefined; private tries = 0;
  private last: Promise<unknown> = Promise.resolve(); /** Deleted, or its author signed out. */ private over = false;
  private readonly server: Store; private readonly born: (task: SponsoredTaskDetail) => void;

  /** `born`: called once, when something new gets its number. */
  constructor(server: Store, task: SponsoredTaskDetail | null, born: (task: SponsoredTaskDetail) => void = () => {}) {
    this.server = server; this.born = born;
    this.state = { task: null, draft: BLANK, keeping: "saved", problem: null, coming: [], fault: null, fixed: false };
    if (task) this.take(task);
  }

  get = () => this.state;
  watch = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(part: Partial<Sheet>) { this.state = { ...this.state, ...part }; this.listeners.forEach(each => each()); }
  /** What the server has becomes what the page shows. */
  private take(task: SponsoredTaskDetail) {
    this.stored = asText(toKeep(task.draft)); this.touched = false; this.tries = 0; clearTimeout(this.timer);
    this.set({ task, draft: isUnwritten(task) ? continued(task) : { ...BLANK, ...task.draft }, keeping: "saved", problem: null, fixed: task.state !== "draft" });
  }

  /** One after the other, because each of them needs the version that the one before made. */
  private queue<Result>(work: () => Promise<Result>): Promise<Result> {
    const next = this.last.then(work, work);
    this.last = next.catch(() => undefined);
    return next;
  }
  private later(wait: number) { clearTimeout(this.timer); this.timer = setTimeout(() => void this.keep(), wait); }

  change(part: Partial<AgreementDraft> | ((draft: AgreementDraft) => AgreementDraft)) {
    if (this.state.fixed || this.over) return;
    const draft = linked(typeof part === "function" ? part(this.state.draft) : { ...this.state.draft, ...part });
    if (draft === this.state.draft) return;
    this.touched = true;
    this.set({ draft, ...(this.state.keeping === "conflict" ? {} : { keeping: "changed" as const, problem: null }) });
    if (this.state.keeping !== "conflict") this.later(PAUSE);
  }

  /** Sends what is not stored yet. Whether everything is stored now. `all`: also what nobody has changed here, before others rely on it. */
  keep(all = false): Promise<boolean> { clearTimeout(this.timer); return this.queue(() => this.send(all)); }
  private async send(all: boolean): Promise<boolean> {
    if (this.over) return true;
    if (this.state.keeping === "conflict") return false;
    if (this.state.fixed || (!all && !this.touched)) return true;
    const { task, draft } = this.state, kept = toKeep(draft), text = asText(kept);
    if (task && text === this.stored) { this.touched = false; this.set({ keeping: "saved", problem: null }); return true; }
    this.set({ keeping: "saving", problem: null });
    try {
      const { task: next } = task ? await this.server.updateTaskDraft(task.id, task.revision, kept) : await this.server.createTaskDraft(kept);
      this.stored = text; this.tries = 0;
      const more = this.state.draft !== draft;
      if (!more) this.touched = false;
      this.set({ task: next, keeping: more ? "changed" : "saved" });
      if (!task) this.born(next);
      if (more) this.later(PAUSE);
      return !more;
    } catch (failure) { this.missed(failure); return false; }
  }
  private missed(failure: unknown) {
    const slow = failure instanceof VectorApiError && failure.status === 429;
    if (failure instanceof VectorApiError && failure.code === "revision-conflict") { this.set({ keeping: "conflict" }); return; }
    if (!slow && !isServiceUnavailableError(failure)) { this.set({ keeping: "refused", problem: failure instanceof VectorApiError && failure.status === 404 ? "This draft was deleted in another window. Your text is only on this page now." : say(failure, "The text could not be kept.") }); return; }
    this.set({ keeping: "away" });
    this.later(Math.max((failure as VectorApiError).retryAfter ?? 0, 0) * 1_000 || WAITS[Math.min(this.tries, WAITS.length - 1)]);
    this.tries++;
  }

  /** Changes files of the draft on the server. `make` needs no version, so the text can be kept while it works. */
  async add<Made>(name: string, make: (tell: Tell) => Promise<Made>, attach: (task: SponsoredTaskDetail, made: Made) => Promise<SponsoredTaskDetail>): Promise<boolean> {
    const tell: Tell = (what, share) => this.set({ coming: [...this.state.coming.filter(item => item.name !== name), { name, what, share }] });
    this.set({ fault: null }); tell("Reading it");
    try {
      const made = await make(tell);
      tell("Adding it");
      await this.queue(async () => {
        if (!this.state.task) await this.send(true);
        const { task } = this.state;
        if (!task) throw new Error(this.state.problem ?? "Vector does not answer right now, so the file could not be added. Please try again.");
        try { this.set({ task: await attach(task, made) }); }
        // A part of it may have worked, and then the server has another version than this one.
        catch (failure) { if (failure instanceof VectorApiError && failure.code === "revision-conflict") this.set({ keeping: "conflict" }); else await this.again().catch(() => undefined); throw failure; }
      });
      return true;
    } catch (failure) { this.set({ fault: say(failure, `${name} could not be added.`) }); return false; }
    finally { this.set({ coming: this.state.coming.filter(item => item.name !== name) }); }
  }
  forgive = () => this.set({ fault: null });
  /** Only the version and the files. The text on the page stays. */
  private async again() { const { task } = this.state; if (task) { const { task: next } = await this.server.getSponsoredTask(task.id); if (next.state === "draft") this.set({ task: next }); else this.take(next); } }

  /** Somebody comes back to the page: another window may have gone on with it. */
  async look() {
    if (this.touched || !this.state.task) return;
    await this.queue(async () => { const { task } = this.state; if (this.touched || !task) return; const { task: next } = await this.server.getSponsoredTask(task.id); if (!this.touched && next.revision !== this.state.task?.revision) this.take(next); }).catch(() => undefined);
  }
  /** After a conflict: the version of the other window. */
  theirs = () => this.queue(async () => { const { task } = this.state; if (task) this.take((await this.server.getSponsoredTask(task.id)).task); }).catch(failure => this.set({ problem: say(failure, "It could not be loaded.") }));
  /** After a conflict: this text replaces the other one. The files are those that the server has. */
  mine = () => this.queue(async () => { await this.again(); if (this.state.fixed) return; this.touched = true; this.set({ keeping: "changed" }); await this.send(true); }).catch(failure => this.set({ problem: say(failure, "It could not be kept.") }));

  /** Makes the text an agreement. From then on nobody can change it. Null when it worked, otherwise why not. */
  fix(): Promise<string | null> {
    clearTimeout(this.timer);
    return this.queue(async () => {
      if (!await this.send(true) || !this.state.task) return this.state.keeping === "conflict" ? "Another window changed this text. First choose which one counts." : this.state.problem ?? (this.state.keeping === "away" ? "Vector does not answer right now. Your text is still here." : "The text was still changing. Please try again.");
      const { id, revision } = this.state.task;
      try { const { task } = await this.server.commitTask(id, revision); this.touched = false; this.set({ task, fixed: true, keeping: "saved" }); return null; }
      catch (failure) {
        if (failure instanceof VectorApiError && failure.code === "revision-conflict") { this.set({ keeping: "conflict" }); return "Another window changed this text. First choose which one counts."; }
        // The answer can get lost after the text was fixed. The server knows.
        if (isServiceUnavailableError(failure)) { await this.again().catch(() => undefined); if (this.get().fixed) return null; }
        return say(failure, "The text could not be fixed. Please try again.");
      }
    });
  }
  /** Deletes the draft with its files. */
  remove(): Promise<string | null> {
    clearTimeout(this.timer);
    return this.queue(async () => { const { task } = this.state; try { if (task) await this.server.deleteDraft(task.id, task.revision); this.stop(); return null; } catch (failure) { return say(failure, "The draft could not be deleted."); } });
  }
  /** Nothing more is sent. */
  stop() { clearTimeout(this.timer); this.touched = false; this.over = true; }
  /** Whether something would be lost with this page. */
  get open() { return this.touched || this.state.coming.length > 0; }
}

/** The drafts that were opened in this visit, by their numbers. */
const keepers = new Map<string, Keeper>();
let blank: Keeper | null = null;
onForget(() => { for (const each of [...keepers.values(), ...(blank ? [blank] : [])]) each.stop(); keepers.clear(); blank = null; });

export const keeperOf = (id: string) => keepers.get(id) ?? null;
/** The keeper for a draft that the server has. */
export function keeperFor(server: Store, task: SponsoredTaskDetail): Keeper {
  const found = keepers.get(task.id) ?? new Keeper(server, task);
  keepers.set(task.id, found);
  return found;
}
/** The empty page. It stays the same one until something is written on it. */
export function newKeeper(server: Store, born: (task: SponsoredTaskDetail) => void): Keeper {
  if (blank) return blank;
  const made: Keeper = new Keeper(server, null, task => { keepers.set(task.id, made); if (blank === made) blank = null; born(task); });
  return blank = made;
}
/** Its text is fixed or deleted, so there is nothing left to keep. */
export function dropKeeper(keeper: Keeper) { for (const [id, each] of keepers) if (each === keeper) keepers.delete(id); if (blank === keeper) blank = null; }
/** Before somebody signs out: everything that is written gets a last chance to be stored. */
export const keepAll = () => Promise.race([Promise.allSettled([...keepers.values(), ...(blank ? [blank] : [])].map(each => each.keep())), new Promise(done => setTimeout(done, 4_000))]);
