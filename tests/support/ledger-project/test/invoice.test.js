import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/index.js";

test("adds tax to a single line", () => {
  assert.deepEqual(total({ country: "DE", lines: [{ quantity: 2, price: 5000 }] }), { net: 10000, tax: 1900, gross: 11900 });
});

test("applies the discount before tax", () => {
  assert.deepEqual(total({ country: "NL", discount: 1000, lines: [{ quantity: 1, price: 10000 }] }), { net: 9000, tax: 1890, gross: 10890 });
});
