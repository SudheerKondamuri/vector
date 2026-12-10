#!/usr/bin/env node
// Prints, checks (--check) or rewrites (--write) lib/verification/evaluator-package.json from the evaluator files.
import { readFileSync, writeFileSync } from "node:fs";
import { liveEvaluator } from "../lib/verification/evaluator.ts";

const path = new URL("../lib/verification/evaluator-package.json", import.meta.url);
const live = liveEvaluator(new URL("..", import.meta.url).pathname);
const text = `${JSON.stringify(live, null, 2)}\n`;
if (process.argv.includes("--write")) { writeFileSync(path, text); console.log(`evaluator ${live.version} ${live.digest}`); }
else if (process.argv.includes("--check")) {
  if (readFileSync(path, "utf8") !== text) { console.error("lib/verification/evaluator-package.json is stale: run node scripts/evaluator-digest.mjs --write"); process.exit(1); }
  console.log(`evaluator package current: ${live.digest}`);
} else process.stdout.write(text);
