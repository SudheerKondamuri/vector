import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { isOpen } from "../src/hours.js";
import { readBranches } from "../src/load.js";
import { sentence } from "../src/sentence.js";

const { harbour } = readBranches(fileURLToPath(new URL("../data/branches.yaml", import.meta.url)));

test("a night belongs to the day on which it starts", () => {
  assert.equal(isOpen(harbour, "2027-03-05T23:30"), true);
  assert.equal(isOpen(harbour, "2027-03-06T00:59"), true);
  assert.equal(isOpen(harbour, "2027-03-06T01:00"), false);
  assert.equal(isOpen(harbour, "2027-03-05T00:30"), false);
});

test("the screen says until when", () => {
  assert.equal(sentence(harbour, "2027-03-05T23:30"), "Harbour Branch is open until 01:00 on Saturday.");
  assert.equal(sentence(harbour, "2027-03-06T00:30"), "Harbour Branch is open until 01:00.");
});
