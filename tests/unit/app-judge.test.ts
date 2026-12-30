import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { dutiesOf, exactly, finding, how, moments, numbers, outputOf, placeName, receiptOf, recordText, sponsorText, turnsOf, wins } from "../../lib/app-data/judge";
import type { DiscoveryCriterion, DiscoveryTask, EvidenceReceipt, SubmissionEvidenceView } from "../../lib/app-data/types";
import { sealedResult } from "../../lib/competitive/commitment";
import { sha256 } from "../../lib/platform/canonical";
import { evaluatePure } from "../../lib/verification/engine";
import { ADAPTER_IDS } from "../../lib/verification/methods";

type Result = EvidenceReceipt["results"][number];
const criterion = (method: string, config?: unknown, deliverable = "work"): DiscoveryCriterion => ({ id: "one", description: "One requirement", deliverable, method, ...(config === undefined ? {} : { config }) } as DiscoveryCriterion);
/** What the real check records about this text. */
async function checked(method: string, config: unknown, format: string, text: string, inputs: { name: string; format: string; text: string }[] = []): Promise<Result> {
  const item = criterion(method, config), file = (name: string, kind: string, content: string) => ({ name, format: kind, sha256: sha256(content), base64: Buffer.from(content).toString("base64") });
  const [result] = await evaluatePure({ criteria: [item], artifacts: [file("work", format, text)], inputs: inputs.map(each => file(each.name, each.format, each.text)) } as unknown as Parameters<typeof evaluatePure>[0]);
  return result as Result;
}
const said = async (method: string, config: unknown, format: string, text: string) => { const result = await checked(method, config, format, text); return finding(criterion(method, config), result, result.status); };

describe("what an agreement asks for and what the checks found", () => {
  it("says for every method how it is checked", () => {
    for (const method of ADAPTER_IDS) assert.match(how(criterion(method, {})), /^(Vector|The sponsor) .+\.$/, method);
    assert.equal(how(criterion("document-structure@1", { minWords: 3 })), "Vector counts the words.");
    assert.equal(how(criterion("document-structure@1", { requiredHeadings: ["Result"] })), "Vector looks for the headings.");
    assert.equal(how(criterion("repository-tests@1", { commands: ["npm ci", "npm test"] })), "Vector runs 2 commands on the project in a sealed sandbox.");
  });

  it("explains a text from what the check really recorded", async () => {
    const config = { requiredHeadings: ["What happened", "Next steps"], minWords: 5, maxWords: 12 };
    const good = await said("document-structure@1", config, "markdown", "# What happened\n\nIt broke twice.\n\n# Next steps\n\nRepair it.");
    assert.deepEqual(good, { text: "All 2 headings are there.", places: ["what-happened", "next-steps"], more: [], range: { value: 9, min: 5, max: 12, unit: "words" } });
    const bad = await said("document-structure@1", config, "markdown", "# What happened\n\nIt broke.");
    assert.equal(bad.text, "Missing: Next steps.");
    assert.equal(bad.range?.value, 4);
    // Too long, but nothing is missing.
    assert.equal((await said("document-structure@1", { requiredHeadings: ["A"], maxWords: 2 }, "markdown", "# A\n\none two three")).text, "The heading is there.");
    assert.deepEqual((await said("document-structure@1", { minWords: 2 }, "text", "one two three")).range, { value: 3, min: 2, max: undefined, unit: "words" });
  });

  it("names the places where data is not as agreed", async () => {
    const schema = { schema: { type: "object", required: ["total"], properties: { total: { type: "number" } } } };
    assert.equal((await said("json-schema@1", schema, "json", "{\"total\": 3}")).text, "The data has the agreed form.");
    const wrong = await said("json-schema@1", schema, "json", "{\"total\": \"three\"}");
    assert.equal(wrong.text, "One place does not have the agreed form.");
    assert.equal(wrong.more.length, 1);
    assert.match(wrong.more[0], /total/);
    const table = { columns: [{ name: "id", type: "integer" }, { name: "name", type: "string" }] };
    assert.equal((await said("csv-schema@1", table, "csv", "id,name\n1,Ann\n2,Bo\n")).text, "All 2 rows have the agreed form.");
    const row = await said("csv-schema@1", table, "csv", "id,name\n1,Ann\nx,Bo\n");
    assert.equal(row.text, "One place does not have the agreed form.");
    assert.match(row.more[0], /^Row \d+, id: /);
    assert.equal((await said("json-array-length@1", undefined, "json", "[1, 2, 3]")).text, "3 entries.");
    assert.equal((await said("artifact-format@1", undefined, "json", "{}")).text, "The file can be read.");
    assert.notEqual((await said("artifact-format@1", undefined, "json", "{")).text, "The file can be read.");
  });

  it("shows a measured value against what is allowed", async () => {
    const config = { aggregate: "sum", field: "price", minimum: 10, maximum: 40 };
    assert.deepEqual((await said("numeric-metric@1", config, "csv", "price\n10\n20\n")).range, { value: 30, min: 10, max: 40, unit: "" });
    const score: Result = { criterion: "one", status: "passed", metric: 1234.5 };
    assert.equal(finding(criterion("score@1", {}), score, "passed", "min").text, "1,234.5. Lower is better.");
    assert.deepEqual(finding(criterion("score@1", { maximum: 2000 }), score, "passed", "min").range, { value: 1234.5, min: undefined, max: 2000, unit: "" });
  });

  it("tells a participant how a hidden check went, and nothing about what is hidden", async () => {
    const config = { expected: "answer.json" }, inputs = [{ name: "answer.json", format: "json", text: "{\"secret\": 42, \"a\": 1}" }];
    const result = await checked("output-match@1", config, "json", "{\"secret\": 41, \"a\": 1}", inputs), sealed = sealedResult(result as never) as Result;
    const open = finding(criterion("output-match@1", config), result, result.status), hidden = finding(criterion("output-match@1", config), sealed, sealed.status);
    assert.equal(open.text, "One difference from the expected answer.");
    assert.deepEqual(open.more, ["secret: number outside the committed tolerance"]);
    assert.equal(hidden.text, "One difference from the hidden answer.");
    assert.deepEqual(hidden.more, []);
    assert.doesNotMatch(JSON.stringify(hidden), /secret|42/);
    const tests: Result = { criterion: "one", status: "failed", summary: "Did not pass the hidden evaluation material (1 of 4 test(s) failed).", details: { tests: 4, failed: 1 } };
    assert.equal(finding(criterion("repository-tests@1", { commands: ["npm test"] }), tests, "failed").text, "One hidden test fails.");
    assert.equal(finding(criterion("program-output@1"), tests, "failed").text, "1 of 4 hidden cases comes out wrong.");
  });

  it("does not take a technical problem for a fault of the work", () => {
    for (const status of ["execution-error", "unresolved"]) assert.match(finding(criterion("repository-tests@1", {}), undefined, status).text, /does not count against the work/);
    assert.equal(finding(criterion("json-schema@1", {}), undefined, "not-evaluated").text, "Not checked yet.");
    assert.equal(finding(criterion("json-schema@1", {}), undefined, "re-executing").text, "It is being checked again.");
    assert.equal(finding(criterion("sponsor-review@1"), undefined, "pending-human-review").text, "Waits for a decision.");
  });

  it("lists what a check runs and does not allow", () => {
    const terms = exactly(criterion("repository-tests@1", { environment: "node-24@1", timeoutSeconds: 120, commands: ["npm ci", "npm test"], tests: [{ path: "test/more.test.mjs" }], protected: ["package.json"], dependencies: ["node_modules.tar"] }), "change-set", { criterion: "one", status: "failed" });
    assert.deepEqual(terms.commands, ["npm ci", "npm test"]);
    assert.deepEqual(terms.lines, ["It runs in the environment node-24@1, without a network, for at most 2 minutes.", "These files are added before the commands run: test/more.test.mjs.", "Do not change package.json. A delivery that does fails.", "The original project fails this.", "Unpacked into the project first: node_modules.tar."]);
    assert.deepEqual(exactly(criterion("program-output@1", { environment: "python-3.13@1", build: "make", cases: [{ command: "./run" }, { command: "./run" }], absoluteTolerance: .5, ignoreOrder: true }), "change-set").commands, ["make", "./run"]);
    assert.match(exactly(criterion("score@1", { scorer: { environment: "node-24@1", command: "node score.mjs" }, maximum: 9 }), "csv").lines.join(" "), /Your file is scored by the sponsor’s scorer, which runs apart from it\. It must score at most 9\./);
    assert.deepEqual(exactly(criterion("json-schema@1", { schema: { type: "array" } }), "json").schema, { type: "array" });
  });

  it("takes the receipt that counts, and shows hidden output only as such", () => {
    const receipt = (attempt: number, logs: string[]) => ({ attempt, evidenceHash: `hash-${attempt}`, status: "evaluated", results: [], logs });
    const submission = { receipts: [receipt(2, ["one: later"]), receipt(1, ["one: first", "one: sandbox: started", "two: other"])], verification: { currentEvidence: "hash-1" }, restricted: [{ attempt: 1, logs: ["one: hidden line"] }] } as unknown as SubmissionEvidenceView;
    assert.equal(receiptOf(submission).attempt, 1);
    assert.deepEqual(outputOf("one", submission), { lines: ["hidden line", "first"], hidden: true });
    assert.deepEqual(outputOf("two", submission), { lines: ["other"], hidden: false });
    assert.equal(receiptOf({ ...submission, verification: null }).attempt, 2);
  });
});

const schedule = [["submission", 1], ["sponsor-review", 2], ["challenge", 3], ["primary", 4], ["backup", 5], ["recovery-primary", 6], ["recovery-backup", 7]].map(([stage, day]) => ({ stage, endsAt: `2027-01-0${day}T12:00:00.000Z` })) as DiscoveryTask["schedule"];
const fallback = { availableAt: "2027-01-08T12:00:00.000Z", summary: "", limitations: [] };
const task = (settlement: object, part: object = {}) => ({ schedule, mode: "hybrid", selection: { method: "sponsor-choice" }, criteria: [criterion("sponsor-review@1"), criterion("json-schema@1", {})], policies: { settlement, fallback, participation: { mode: "open" } }, ...part }) as unknown as DiscoveryTask;

describe("dates and duties of an agreement", () => {
  it("lets older agreements wait for a reviewer", () => {
    const rows = moments(task({ id: "lane-settlement@2" }));
    assert.deepEqual(rows.map(row => row.label), ["Deliver by", "The sponsor decides by", "Object by", "The first reviewer acts by", "The second reviewer acts by", "Extra time until", "Nobody settled it"]);
    assert.equal(rows.at(-1)!.at, fallback.availableAt);
  });

  it("pays newer agreements without anybody responding", () => {
    const rows = moments(task({ id: "standing-outcome@1", attestor: "0x1", reviewed: true, silenceAccepts: true, release: true, proposalHours: 24 }, { selection: { method: "first-valid" } }));
    assert.deepEqual(rows.map(row => row.label), ["Deliver by", "The sponsor decides by", "Object by", "The winner is paid", "Nobody settled it"]);
    assert.match(rows[1].more!, /counts as met, if every automatic check passed/);
    assert.equal(rows[3].at, "2027-01-04T12:00:00.000Z");
    assert.match(rows[3].more!, /24 hours.*A reviewer can settle it sooner.*The sponsor can pay accepted work earlier/);
    assert.equal(moments(task({ id: "standing-outcome@1", attestor: null, reviewed: true })).find(row => row.label === "The winner is paid")!.at, null);
  });

  it("tells a reviewer when it is their turn and what they may have to do", () => {
    assert.deepEqual(turnsOf(task({}), "primary").map(turn => turn.to), [schedule[3].endsAt, schedule[5].endsAt]);
    assert.equal(turnsOf(task({}, { schedule: schedule.slice(0, 5) }), "backup").length, 1);
    const duties = dutiesOf(task({ id: "lane-settlement@2" }));
    assert.equal(duties.length, 4);
    assert.match(duties[3], /a winner can go unpaid/);
    assert.match(dutiesOf(task({ attestor: "0x1", silenceAccepts: true }, { selection: { method: "first-valid" } })).at(-1)!, /48 hours later without you/);
  });

  it("says who wins and what is known about people", () => {
    assert.match(wins(task({})), /The sponsor chooses/);
    assert.match(wins(task({}, { selection: { method: "best-measured", direction: "max" } })), /the highest measured result wins/);
    assert.match(wins(task({}, { policies: { participation: { mode: "claim" } } })), /One person works on it at a time/);
    assert.equal(sponsorText({ funded: 4, paid: 2, returned: 1, unsettled: 0 }), "Four other agreements with a reward in escrow: two paid a winner, one returned the reward because nothing met the requirements and one is still open.");
    assert.equal(recordText({ submitted: 0, won: 0, lapsed: 0 }), "New here. This would be their first agreement.");
    assert.equal(recordText({ submitted: 3, won: 1, lapsed: 1 }), "Won 1 of 3 agreements here. Let one place go unused.");
    assert.deepEqual([...numbers("Row 8 has 12.5, not 8")], ["8", "12.5"]);
    assert.equal(placeName("What happened?"), "what-happened");
    assert.equal(placeName("Що сталося?"), "що-сталося");
  });
});
