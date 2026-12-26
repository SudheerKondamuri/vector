import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { loadBranches, readBranches } from "../src/load.js";

test("reads the file that is in use", () => {
  const branches = readBranches(fileURLToPath(new URL("../data/branches.yaml", import.meta.url)));
  assert.deepEqual(Object.keys(branches), ["central", "harbour", "university"]);
  assert.deepEqual(branches.central.hours.fri, [{ start: "09:00", end: "18:00" }]);
  assert.deepEqual(branches.central.hours.sun, []);
  assert.deepEqual(branches.central.exceptions["2027-03-26"], []);
});

test("puts the periods of a day in order", () => {
  const { small } = loadBranches('small:\n  name: Small Branch\n  hours:\n    mon: ["14:00-18:00", "09:00-12:00"]\n');
  assert.deepEqual(small.hours.mon.map(period => period.start), ["09:00", "14:00"]);
});

test("says what is wrong, and where", () => {
  const hours = text => () => loadBranches(`small:\n  name: Small Branch\n  hours:\n    ${text}\n`);
  assert.throws(hours('mon: ["9-18"]'), /small, mon: "9-18" is not a period/);
  assert.throws(hours('mon: "09:00-18:00"'), /small, mon: write the hours as a list/);
  assert.throws(hours('monday: ["09:00-18:00"]'), /small: "monday" is not a day/);
  assert.throws(hours('mon: ["09:00-13:00", "12:00-18:00"]'), /small, mon: 09:00-13:00 and 12:00-18:00 overlap/);
  assert.throws(() => loadBranches("small:\n  hours: {}\n"), /small: the name is missing/);
  assert.throws(() => loadBranches(""), /no branches/);
});
