import assert from "node:assert/strict";
import { test } from "node:test";
import { format, parse } from "../src/index.js";

test("parses and formats amounts", () => {
  for (const text of ["0.00", "0.05", "12.34", "-3.20"]) assert.equal(format(parse(text)), text);
  assert.equal(parse("7"), 700);
  assert.throws(() => parse("1,50"), TypeError);
});
