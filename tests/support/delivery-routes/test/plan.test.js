import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { plan } from "../src/plan.js";

const { depot, stops } = JSON.parse(readFileSync(new URL("../data/example.json", import.meta.url), "utf8"));

test("every stop is visited exactly once", () => {
  assert.deepEqual([...plan(depot, stops)].sort((a, b) => a - b), stops.map((_, index) => index));
});

test("a round without stops is empty", () => assert.deepEqual(plan(depot, []), []));
