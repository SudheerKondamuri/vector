import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import type { AgreementDraft, SponsoredTaskDetail } from "../../lib/app-data/types";
import { AGAIN, amountOf, amountText, begun, beginningOf, BEGINNINGS, beginningsFor, BLANK, canBegin, canGoWithout, canHide, changed, checksFor, continued, decides, fieldsOf, filesOf, fits, gapsOf, HOLDS, isUnwritten, kindOf, lasting, lengths, linked, measures, MORE_TIME, named, nameOf, newNeed, notesFor, PAUSES, plainNumber, renamed, schemaOf, settingsFor, textOf, toKeep, TRIES, whoReads, WINDOWS, withMode, type Around } from "../../lib/app-data/writing";
import { TERM_LIMITS } from "../../lib/competitive/policies";
import { checkCriterionInputs, completeDraft, draftInput } from "../../lib/competitive/validation";
import { capabilityList } from "../../lib/verification/adapters";

const checks = capabilityList(true).map(({ id, capabilities }) => ({ id, capabilities, available: true }));
const text = (name: string, hidden = true) => ({ id: name, name, format: "text" as const, sizeBytes: 1, sha256: "", visibility: hidden ? "hidden" as const : "public" as const });
const project = { id: "p", kind: "repository" as const, name: "tools", sizeBytes: 1, sha256: "", repository: { treeDigest: "", fileCount: 1, contentBytes: 1, source: { kind: "upload" as const } } } as unknown as SponsoredTaskDetail["materials"][number];
const FILES = ["answer.json", "score.py", "example.txt", "a.js", "a.test.js"];
const task = (draft: AgreementDraft = {}, part: Partial<SponsoredTaskDetail> = {}) => ({ inputs: FILES.map(name => text(name)), materials: [project], draft, ...part }) as SponsoredTaskDetail;
const around = (part: Partial<Around> = {}): Around => ({ task: task(), checks, attested: false, trial: { state: "done", problems: [] }, ...part });
/** Everything that only the sponsor can know, filled in. */
const SETTINGS: Record<string, object> = {
  "json-schema@1": { schema: schemaOf({ many: true, names: ["customer"] }) }, "output-match@1": { expected: "answer.json" }, "node-test@1": { files: ["a.js", "a.test.js"], tests: ["a.test.js"] },
  "score@1": { run: { command: "python main.py" }, scorer: { command: "python score.py output", files: ["score.py"], example: "example.txt" } },
};
const filled = (draft: AgreementDraft): AgreementDraft => ({ ...BLANK, title: "Title", objective: "Why", scope: "Limits", submissionDeadline: new Date(Date.now() + 86_400_000).toISOString(), rewardAtomic: "1000000", primaryReviewerId: "one", backupReviewerId: "two", ...draft,
  criteria: draft.criteria!.map(item => SETTINGS[item.method] ? { ...item, config: { ...item.config as object, ...SETTINGS[item.method] } } : item) });
/** What the server says to a text, as when it is fixed. Null when it takes it. */
const server = (draft: AgreementDraft, attested = false) => { try { const all = completeDraft(draftInput(toKeep(draft)), attested); checkCriterionInputs(all.criteria, FILES.map(name => ({ name, format: "text" }))); return null; } catch (error) { return (error as Error).message; } };
const texts = (draft: AgreementDraft, part?: Partial<Around>) => gapsOf(draft, around(part)).map(item => item.text);

describe("writing an agreement", () => {
  beforeEach(() => { vi.stubEnv("VECTOR_VERIFICATION_SANDBOX", "docker"); vi.stubEnv("VECTOR_SANDBOX_IMAGE", `node@sha256:${"a".repeat(64)}`); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each(BEGINNINGS.map(item => [item.name, item] as const))("begins with %s, and only what the sponsor knows is missing", (_, beginning) => {
    const start = begun(BLANK, beginning, ["node", "python"]);
    // A draft can be stored at any time, whatever is still missing in it.
    assert.doesNotThrow(() => draftInput(toKeep(start)));
    assert.equal(beginningOf(start)?.id, beginning.id);
    const missing = gapsOf(start, around({ trial: null }));
    for (const id of ["w-title", "w-why", "w-limits", "w-until", "w-reviewer-1", "w-pays"]) assert.ok(missing.some(item => item.id === id), id);
    const whole = filled(start);
    assert.deepEqual([texts(whole), server(whole)], [[], null]);
  });

  it("names what is missing on an empty page, in the order of the page", () => {
    assert.deepEqual(texts(BLANK), ["A title", "Why you need it", "The limits: what may change, and what may not", "What to deliver", "The last day", "How you recognise good work", "How you choose between good works", "Two reviewers", "What it pays"]);
    assert.doesNotThrow(() => draftInput(toKeep(BLANK)));
  });

  it("offers the beginnings until one of them would replace what somebody wrote", () => {
    const sentence = { ...BLANK, title: "Compare three parcel lockers for our shop front" };
    // The first sentence of a new account is a draft that the server keeps, and any kind of work can still begin with it.
    assert.doesNotThrow(() => draftInput(toKeep(sentence)));
    for (const beginning of BEGINNINGS) assert.equal(begun(sentence, beginning, []).title, sentence.title);
    for (const draft of [BLANK, sentence, begun(sentence, BEGINNINGS[0], [])]) assert.equal(canBegin(draft), true);
    for (const part of [{ objective: "Because" }, { scope: "Not the door" }, { deliverables: [{ name: "report.md", format: "markdown" as const }] }, { criteria: [{ id: "a", method: "sponsor-review@1" as const, deliverable: "report.md", description: "It is short." }] }]) assert.equal(canBegin({ ...sentence, ...part }), false, Object.keys(part)[0]);
  });

  const good = filled(begun(BLANK, BEGINNINGS.find(item => item.id === "text")!, []));
  const [length, clear] = good.criteria!, day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  it.each<[string, Partial<AgreementDraft>, string, RegExp]>([
    ["no title", { title: " " }, "w-title", /Complete the brief/],
    ["no reason", { objective: "" }, "w-why", /Complete the brief/],
    ["no limits", { scope: "" }, "w-limits", /Complete the brief/],
    ["nothing to deliver", { deliverables: [] }, "w-deliver", /Complete the brief/],
    ["two files of one name", { deliverables: [good.deliverables![0], good.deliverables![0]] }, "w-deliver", /unique/],
    ["a file that nobody judges", { deliverables: [...good.deliverables!, { name: "b.md", format: "markdown" }] }, "w-need-new", /cover every deliverable/],
    ["no last day", { submissionDeadline: undefined }, "w-until", /Complete the brief/],
    ["a last day that is over", { submissionDeadline: day(-1) }, "w-until", /future/],
    ["no places", { capacity: undefined }, "w-places", /Complete the brief/],
    ["no requirement", { criteria: [] }, "w-need-new", /Complete the brief/],
    ["a requirement without words", { criteria: [length, { ...clear, description: " " }] }, "w-need-clear", /say what/],
    ["a check without settings", { criteria: [{ ...length, config: {} }, clear] }, "w-need-length-set", /word bounds/],
    ["a check that cannot read the file", { criteria: [{ ...length, method: "json-array-length@1", config: undefined }, clear] }, "w-need-length-by", /accepts json/],
    ["a file for a check that is not there", { deliverables: [{ name: "text.md", format: "json" }], criteria: [{ ...length, method: "output-match@1", config: { expected: "gone.json" } }, clear] }, "w-need-length-set", /gone\.json/],
    ["no rule for the choice", { selection: { method: "sponsor-choice", rules: " " } }, "w-rule", /how you will choose/],
    ["a result that decides, but none is chosen", { selection: { method: "best-measured" } }, "w-measure", /whose result decides/],
    ["a result that decides, but a person judges it", { selection: { method: "best-measured", metric: "clear" } }, "w-measure", /whose result decides/],
    ["no time to decide", { reviewHours: undefined }, "w-decide", /Complete the brief/],
    ["no time to object", { challengeHours: undefined }, "w-object", /Complete the brief/],
    ["no reviewers", { primaryReviewerId: undefined, backupReviewerId: undefined }, "w-reviewer-1", /Appoint two reviewers/],
    ["one reviewer", { backupReviewerId: undefined }, "w-reviewer-2", /Appoint two reviewers/],
    ["the same reviewer twice", { backupReviewerId: "one" }, "w-reviewer-2", /two different/],
    ["no reward", { rewardAtomic: undefined }, "w-pays", /Complete the brief/],
    ["files that only some can read, without a word about them", { work: { access: "participants" } }, "w-about", /Describe the materials/],
    ["more time that is shorter than the first", { participation: { ...good.participation, maxHoldMinutes: 60 } }, "w-more-time", /cannot be shorter/],
    ["one at a time without a time", { ...withMode(good, "claim"), participation: { mode: "claim", maxReservationsPerAccount: 1 } }, "w-hold", /how long/],
    ["one at a time without a limit", { ...withMode(good, "claim"), participation: { mode: "claim", reservationMinutes: 60 } }, "w-tries", /how often/],
  ])("sees %s, as the server does", (_, change, field, refusal) => {
    const draft = { ...good, ...change };
    assert.deepEqual([gapsOf(draft, around()).map(item => item.id), refusal.test(server(draft) ?? "")], [[field], true], server(draft) ?? "The server takes it.");
  });
  it("has nothing to add to a complete text, as the server", () => {
    for (const change of [{}, { selection: { method: "best-measured", metric: "length" } }, withMode(good, "claim"), withMode(good, "assigned"), withMode(withMode(good, "claim"), "open"), { selection: { method: "first-valid" }, criteria: [clear] }] as Partial<AgreementDraft>[]) assert.deepEqual([texts({ ...good, ...change }), server({ ...good, ...change })], [[], null]);
  });
  /** The complete text with one number changed. The longest time for more time keeps its own rule out of the way. */
  const LIMITS = Object.entries(TERM_LIMITS) as [keyof typeof TERM_LIMITS, readonly [number, number]][];
  const numbered = (key: keyof typeof TERM_LIMITS, value: number): AgreementDraft => ["capacity", "reviewHours", "challengeHours"].includes(key) ? { ...good, [key]: value } : { ...good, participation: { ...good.participation, maxHoldMinutes: TERM_LIMITS.maxHoldMinutes[1], [key]: value } };
  it("refuses the same numbers as the server, before somebody fixes the text", () => {
    const FIELD = { capacity: "w-places", reviewHours: "w-decide", challengeHours: "w-object", maxReservationsPerAccount: "w-tries", cooldownMinutes: "w-pause", reservationMinutes: "w-hold", maxHoldMinutes: "w-more-time", maxRevisions: "w-again" };
    for (const [key, [least, most]] of LIMITS) for (const value of [least - 1, least, most, most + 1, least + 0.5]) {
      const draft = numbered(key, value), fields = gapsOf(draft, around()).map(item => item.id);
      assert.deepEqual(fields, server(draft) === null ? [] : [FIELD[key]], `${key} = ${value}: ${server(draft)}`);
      if (value < least || value > most || !Number.isInteger(value)) assert.notEqual(server(draft), null, `${key} = ${value}`);
    }
  });
  it("offers only what the server takes", () => {
    const hours = WINDOWS.map(minutes => minutes / 60), of = (choices: Record<number, string>) => Object.keys(choices).map(Number).filter(Boolean);
    for (const [key, choices] of [["reservationMinutes", HOLDS], ["maxHoldMinutes", MORE_TIME], ["cooldownMinutes", PAUSES], ["reviewHours", hours], ["challengeHours", hours], ["maxRevisions", of(AGAIN)], ["maxReservationsPerAccount", of(TRIES)]] as [keyof typeof TERM_LIMITS, number[]][])
      for (const value of choices) assert.equal(server(numbered(key, value)), null, `${key} = ${value}`);
  });
  it("leaves nothing behind that the server would refuse when somebody changes who wins", () => {
    const selection = { rules: "The clearest one.", metric: "length", direction: undefined };
    assert.deepEqual((["first-valid", "sponsor-choice", "best-measured"] as const).map(method => draftInput(toKeep({ ...good, selection: { ...selection, method } })).selection),
      [{ method: "first-valid" }, { method: "sponsor-choice", rules: "The clearest one." }, { method: "best-measured", metric: "length", direction: "min" }]);
  });
  it("waits for the project, and for the checks that were tried on it", () => {
    const draft = filled(begun(BLANK, BEGINNINGS.find(item => item.id === "tests")!, ["node"])), first = (part: Partial<Around>) => gapsOf(draft, around(part)).map(item => item.id);
    assert.deepEqual([first({ task: task({}, { materials: [] }) }), first({ trial: null }), first({ trial: { state: "needed", problems: [] } }), first({ trial: { state: "running", problems: [] } }), first({ trial: { state: "done", problems: ["It passes already."] } }), first({})], [["w-project"], ["w-try"], ["w-try"], ["w-try"], ["w-try"], []]);
  });
  it("repeats what the server says about settings, but only for the settings that it saw", () => {
    const config = { minWords: 1, requiredHeadings: ["# One"] }, draft = { ...good, criteria: [{ ...length, config }, clear] }, stored = { ...draft, criteria: [{ ...length, config: { requiredHeadings: ["# One"], minWords: 1 }, unfinished: "Headings are written without #." }, clear] };
    assert.deepEqual(texts(draft, { task: task(stored) }), ["The check for “It is neither too long nor too short”: headings are written without #."]);
    assert.deepEqual(texts({ ...draft, criteria: [{ ...length, config: { requiredHeadings: ["One"] } }, clear] }, { task: task(stored) }), []);
  });
  it("can do without reviewers only where the checks decide and something else signs", () => {
    const automatic = { ...good, criteria: [length], selection: { method: "first-valid" as const }, primaryReviewerId: undefined, backupReviewerId: undefined };
    assert.deepEqual([canGoWithout(automatic, true), texts(automatic, { attested: true }), server(automatic, true)], [true, [], null]);
    assert.deepEqual([canGoWithout(automatic, false), texts(automatic), canGoWithout(good, true)], [false, ["Two reviewers"], false]);
  });
  it("offers a check only where this Vector can do it", () => {
    const some = checks.map(item => ({ ...item, available: item.id !== "score@1" }));
    assert.deepEqual(Object.keys(checksFor("markdown", some)), ["sponsor-review@1", "document-structure@1", "artifact-format@1"]);
    assert.ok(!Object.keys(checksFor("json", some)).includes("score@1") && Object.keys(checksFor("json", checks)).includes("score@1"));
    // What was chosen before stays visible, with the reason why it does not work.
    assert.match(checksFor("markdown", some, "json-schema@1")["json-schema@1"], /not possible for this file/);
    assert.match(checksFor("json", some, "score@1")["score@1"], /not possible here/);
    // While nobody knows what this Vector can do, nothing is called impossible, and nothing is asked for because of it.
    assert.deepEqual(Object.entries(checksFor("json", [], "score@1")).filter(([, text]) => /not possible/.test(text)), []);
    assert.deepEqual(Object.keys(checksFor("json", [], "score@1")).sort(), ["score@1", "sponsor-review@1"]);
    assert.deepEqual([fits(checks, "sponsor-review@1", "file"), fits(checks, "json-schema@1", "csv")], [true, false]);
    assert.deepEqual(beginningsFor(some).filter(item => item.id === "score"), []);
    assert.deepEqual([measures(checks, "document-structure@1"), measures(checks, "sponsor-review@1")], ["the number of words", null]);
    for (const { id, capabilities } of checks) if (capabilities.metric) assert.notEqual(measures(checks, id), "its result", id);
  });
});

describe("the parts of the text", () => {
  it("are said in the largest unit that is exact", () => {
    assert.deepEqual([lasting(30), lasting(60), lasting(90), lasting(1440), lasting(10080)], ["30 minutes", "1 hour", "90 minutes", "1 day", "7 days"]);
    assert.deepEqual(lengths([60, 1440], 90), { 60: "1 hour", 90: "90 minutes", 1440: "1 day" });
    assert.deepEqual([AGAIN[1], AGAIN[2], AGAIN[3], AGAIN[10]], ["cannot replace their delivery", "can replace it once", "can replace it twice", "can replace it 9 times"]);
  });
  it("read a number as people type it, and never as a larger one", () => {
    assert.deepEqual(["40", "1,000", "1,234,567.5", "2,5", "0,125", "40.", ".5", "-3", "1 000"].map(plainNumber), ["40", "1000", "1234567.5", "2.5", "0.125", "40", "0.5", "-3", "1000"]);
    assert.deepEqual(["", "-", "abc", "1.2.3", "1,00,000", "1e5", "0x10"].map(plainNumber), [null, null, null, null, null, null, null]);
    assert.deepEqual(["40", "40.5", "40,5", "1,000", "0", "0.0000001", ""].map(text => amountOf(text, 6)), ["40000000", "40500000", "40500000", "1000000000", null, null, null]);
    assert.deepEqual([amountText("40000000", 6), amountText("40500000", 6), amountText("1000000000", 6), amountText("1", 6), amountText(undefined, 6), amountText("7", 0)], ["40", "40.50", "1000", "0.000001", "", "7"]);
  });
  it("know a file by its ending", () => {
    assert.deepEqual(["a.md", "A.MD", "a.json", "a.csv", "a.txt", "a.patch", "a.png", "README"].map(kindOf), ["markdown", "markdown", "json", "csv", "text", "unified-diff", "file", "file"]);
    assert.deepEqual(["my report.md", " .hidden", "a/b?c.md", "é"].map(nameOf), ["my-report.md", "hidden", "abc.md", ""]);
    assert.deepEqual(["a.py", "a.json", "a.zip", "a.png"].map(textOf), ["text", "json", null, null]);
    assert.deepEqual([canHide("a.json", 5), canHide("a.json", 2 ** 21), canHide("a.zip", 5)], [true, false, false]);
  });
  it("take along what refers to a file with another name", () => {
    const draft: AgreementDraft = { deliverables: [{ name: "a.md", format: "markdown" }, { name: "b.md", format: "text" }], criteria: [newNeed({ deliverables: [{ name: "a.md", format: "markdown" }] }, "One"), { ...newNeed({}, "Two"), id: "two", deliverable: "b.md" }] };
    const next = renamed(draft, 0, "c.json");
    assert.deepEqual([next.deliverables, next.criteria!.map(item => item.deliverable)], [[{ name: "c.json", format: "json" }, { name: "b.md", format: "text" }], ["c.json", "b.md"]]);
    // Somebody said that b.md is a plain text, so its ending does not decide any more.
    assert.equal(renamed(draft, 1, "b.csv").deliverables![1].format, "text");
    assert.deepEqual(linked({ ...draft, deliverables: [draft.deliverables![1]] }).criteria!.map(item => item.deliverable), ["b.md", "b.md"]);
    assert.equal(linked(draft), draft);
  });
  it("give every requirement a name that programs can use", () => {
    const need = (id: string, description: string) => ({ id, description, deliverable: "a", method: "sponsor-review@1" as const });
    const draft: AgreementDraft = { criteria: [need("requirement-1", "Every number is right, always."), need("form", "It fits."), need("requirement-2", "Every number is right, really."), need("requirement-3", "数字は正しい"), need("requirement-4", "Form")], selection: { method: "best-measured", metric: "requirement-2" } };
    const next = named(draft);
    assert.deepEqual([next.criteria!.map(item => item.id), next.selection!.metric], [["every-number-is-right-always", "form", "every-number-is-right-really", "requirement-1", "form-2"], "every-number-is-right-really"]);
    // A name that a result has already stays, because the result would not count any more.
    assert.deepEqual(named(draft, ["requirement-1", "requirement-2"]).criteria!.map(item => item.id), ["requirement-1", "form", "requirement-2", "requirement-3", "form-2"]);
    assert.equal(named(next), next);
    assert.equal(newNeed({ criteria: [need("requirement-1", ""), need("requirement-3", "")] }).id, "requirement-2");
  });
  it("change with who does the work", () => {
    const claim = withMode(BLANK, "claim"), assigned = withMode(claim, "assigned"), open = withMode(claim, "open");
    assert.deepEqual([claim.capacity, claim.selection, claim.participation], [1, { method: "first-valid" }, { maxRevisions: 2, mode: "claim", reservationMinutes: 4320, maxReservationsPerAccount: 1 }]);
    assert.deepEqual([assigned.participation, open.capacity, open.participation], [{ maxRevisions: 2, mode: "assigned", reservationMinutes: 4320 }, 3, { maxRevisions: 2, reservationMinutes: 4320, mode: "open" }]);
    assert.deepEqual([decides(claim), decides(BLANK), decides({ ...claim, criteria: [newNeed({})] })], [false, true, true]);
  });
  it("say the form of data in one sentence, as long as it is one", () => {
    for (const fields of [{ many: false, names: ["a", "b"] }, { many: true, names: ["a"] }, { many: false, names: [] }]) assert.deepEqual(fieldsOf(schemaOf(fields)), fields);
    for (const schema of [{ type: "array" }, { type: "object", required: ["a"], properties: { a: { type: "string" } } }, { type: "object", required: ["a"], additionalProperties: false }, null, "x"]) assert.equal(fieldsOf(schema), null);
  });
  it("know which files a check reads", () => {
    const of = (method: string, config: unknown) => filesOf({ method: method as never, config });
    assert.deepEqual(of("output-match@1", { expected: "a.json" }), ["a.json"]);
    assert.deepEqual(of("program-output@1", { cases: [{ command: "x", stdin: "in.txt", expected: "out.txt" }, { command: "x", expected: "out.txt" }] }), ["in.txt", "out.txt"]);
    assert.deepEqual(of("score@1", { run: { command: "x", stdin: "in.txt" }, scorer: { command: "y", files: ["s.py"], example: "e.txt" } }), ["in.txt", "s.py", "e.txt"]);
    assert.deepEqual([of("repository-tests@1", { tests: [{ input: "t.js", path: "test/t.js" }] }), of("sponsor-review@1", undefined), of("output-match@1", "{")], [["t.js"], [], []]);
  });
  it("carry no empty settings", () => {
    assert.deepEqual(changed({ minWords: 3, requiredHeadings: ["a"] }, { minWords: undefined, requiredHeadings: [] }), {});
    assert.deepEqual(changed({ commands: ["a"] }, { commands: [] }), { commands: [] });
    for (const { id } of checks) { const settings = settingsFor(id, ["node"], true); assert.doesNotThrow(() => draftInput({ criteria: [{ id: "a", description: "", deliverable: "a", method: id, ...(settings ? { config: settings } : {}), unfinished: "yes" }] }), id); }
  });
  it("stand under the stages while they are written", () => {
    assert.deepEqual(notesFor(BLANK, null), ["being written", "no last day yet", "none automatic", "within 7 days", "3 days", "no reward yet"]);
    assert.deepEqual(notesFor({ ...withMode(BLANK, "claim"), criteria: [{ ...newNeed({}, "It fits.", "json-schema@1") }], rewardAtomic: "5" }, "9 Jan"), ["being written", "until 9 Jan", "1 automatic", "by the checks", "3 days", "not paid in yet"]);
  });
  it("start with the accepted work in a follow-up", () => {
    const follow = task({ title: "Next step" }, { state: "draft", continues: { taskId: "a", title: "First", manifestHash: "", submissionId: "", materials: [] } });
    assert.deepEqual([isUnwritten(follow), continued(follow).title, continued(follow).deliverables?.[0].format, isUnwritten({ ...follow, draft: { deliverables: [] } })], [true, "Next step", "change-set", false]);
    assert.deepEqual(continued({ ...follow, materials: [] }).deliverables, []);
  });
});

describe("who can read what", () => {
  it("never sounds more private than it is", () => {
    assert.match(whoReads("open", true, true), /^Anybody on the internet can read this text while it is open, and anybody with an account can open the files too\./);
    assert.match(whoReads("open", true, false), /^Anybody with an account can read this text while it is open, and open the files too\./);
    assert.match(whoReads("participants", true, true), /The files are only for people who take part\.$/);
    // Without files, and without an answer from the server, it names the larger circle.
    for (const access of ["open", "participants", undefined] as const) for (const files of [true, false]) assert.match(whoReads(access, files, undefined), /^Anybody on the internet/);
    assert.match(whoReads("open", false, false), /does not belong here/);
    // Nothing was said about who can open the files, so everybody can.
    assert.equal(whoReads(undefined, true, true), whoReads("open", true, true));
  });
});
