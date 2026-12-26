import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { isOpen, nextChange } from "../src/hours.js";
import { loadBranches, readBranches } from "../src/load.js";
import { sentence } from "../src/sentence.js";

const { harbour, university } = readBranches(fileURLToPath(new URL("../data/branches.yaml", import.meta.url)));
const branch = (hours, exceptions = "") => loadBranches(`night:\n  name: Night Branch\n  hours:\n${Object.entries(hours).map(([day, list]) => `    ${day}: ${JSON.stringify(list)}\n`).join("")}${exceptions}`).night;
const closes = at => ({ at, opens: false });
const opens = at => ({ at, opens: true });

test("an exception leaves the night before alone, and replaces the night after", () => {
  assert.equal(isOpen(harbour, "2027-03-27T00:30"), true);
  assert.deepEqual(nextChange(harbour, "2027-03-27T00:30"), closes("2027-03-27T01:00"));
  assert.deepEqual(nextChange(harbour, "2027-03-27T01:00"), opens("2027-03-27T12:00"));
  assert.equal(isOpen(harbour, "2027-03-27T20:00"), false);
  assert.equal(isOpen(harbour, "2027-03-28T00:30"), false);
  const early = branch({ fri: ["20:00-02:00"] }, '  exceptions:\n    2027-03-06: ["00:30-03:00"]\n');
  assert.deepEqual(nextChange(early, "2027-03-05T21:00"), closes("2027-03-06T03:00"));
});

test("periods that touch are one", () => {
  assert.equal(sentence(university, "2027-03-01T22:00"), "University Reading Room is open until 02:00 on Tuesday.");
  assert.deepEqual(nextChange(university, "2027-03-02T23:00"), closes("2027-03-03T02:00"));
  assert.deepEqual(nextChange(branch({ mon: ["09:00-13:00", "13:00-18:00"] }), "2027-03-01T10:00"), closes("2027-03-01T18:00"));
});

test("a period can last for 24 hours, and a branch can be open always", () => {
  const long = branch({ mon: ["08:00-08:00"] });
  assert.equal(isOpen(long, "2027-03-02T07:59"), true);
  assert.equal(isOpen(long, "2027-03-02T08:00"), false);
  assert.deepEqual(nextChange(long, "2027-03-01T09:00"), closes("2027-03-02T08:00"));
  const always = branch(Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map(day => [day, ["00:00-00:00"]])));
  assert.equal(isOpen(always, "2027-03-03T00:00"), true);
  assert.equal(nextChange(always, "2027-03-03T10:15"), null);
});

test("a night can end in the next week and in the next year", () => {
  const weekend = branch({ fri: ["20:00-04:00"], sun: ["18:00-02:00"] });
  assert.deepEqual(nextChange(weekend, "2027-03-07T19:00"), closes("2027-03-08T02:00"));
  assert.deepEqual(nextChange(weekend, "2027-12-31T23:00"), closes("2028-01-01T04:00"));
});

test("overlapping periods are refused, and both are named", () => {
  for (const [first, second, hours] of [
    ["16:00-01:00", "20:00-22:00", { fri: ["16:00-01:00", "20:00-22:00"] }],
    ["22:00-03:00", "02:00-05:00", { sat: ["22:00-03:00"], sun: ["02:00-05:00"] }],
    ["20:00-03:00", "02:00-09:00", { sun: ["20:00-03:00"], mon: ["02:00-09:00"] }],
    ["08:00-08:00", "07:00-09:00", { mon: ["08:00-08:00"], tue: ["07:00-09:00"] }],
  ]) {
    assert.throws(() => branch(hours), error => ["night", first, second].every(part => error.message.includes(part)), `${first} and ${second}`);
  }
  assert.throws(() => branch({}, '  exceptions:\n    2027-03-06: ["16:00-01:00", "20:00-22:00"]\n'), /16:00-01:00.*20:00-22:00|20:00-22:00.*16:00-01:00/);
  assert.doesNotThrow(() => branch({ fri: ["20:00-00:00"], sat: ["00:00-03:00"] }));
});
