import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { isOpen, nextChange } from "../src/hours.js";
import { readBranches } from "../src/load.js";
import { sentence } from "../src/sentence.js";

const { central, harbour } = readBranches(fileURLToPath(new URL("../data/branches.yaml", import.meta.url)));

test("a period includes its start and not its end", () => {
  assert.equal(isOpen(central, "2027-03-03T08:59"), false);
  assert.equal(isOpen(central, "2027-03-03T09:00"), true);
  assert.equal(isOpen(central, "2027-03-03T19:59"), true);
  assert.equal(isOpen(central, "2027-03-03T20:00"), false);
});

test("an exception replaces the hours of its date", () => {
  assert.equal(isOpen(central, "2027-03-26T10:00"), false);
  assert.equal(isOpen(central, "2027-03-27T12:59"), true);
  assert.equal(isOpen(central, "2027-03-27T13:00"), false);
});

test("finds the next change, also days later", () => {
  assert.deepEqual(nextChange(central, "2027-03-03T10:15"), { at: "2027-03-03T20:00", opens: false });
  assert.deepEqual(nextChange(harbour, "2027-03-02T13:30"), { at: "2027-03-02T14:00", opens: true });
  assert.deepEqual(nextChange(central, "2027-03-06T17:00"), { at: "2027-03-08T09:00", opens: true });
  assert.equal(nextChange({ name: "Closed Branch", hours: { sun: [], mon: [], tue: [], wed: [], thu: [], fri: [], sat: [] }, exceptions: {} }, "2027-03-03T10:15"), null);
});

test("the sentence names another day", () => {
  assert.equal(sentence(central, "2027-03-03T10:15"), "Central Library is open until 20:00.");
  assert.equal(sentence(central, "2027-03-06T17:00"), "Central Library is closed until 09:00 on Monday.");
});
