#!/usr/bin/env node
// Prints, checks (--check) or rewrites (--write) lib/verification/evaluator-package.json from the evaluator files.
// A release never reuses a digest already in the lineage, and --write requires a raised version with the previous
// digest recorded in lib/verification/evaluator-lineage.ts (docs/EVALUATOR_COMPATIBILITY.md).
import { readFileSync, writeFileSync } from "node:fs";
import { liveEvaluator } from "../lib/verification/evaluator.ts";
import { EVALUATOR_LINEAGE } from "../lib/verification/evaluator-lineage.ts";

const path = new URL("../lib/verification/evaluator-package.json", import.meta.url);
const live = liveEvaluator(new URL("..", import.meta.url).pathname);
const text = `${JSON.stringify(live, null, 2)}\n`;
const fail = message => { console.error(message); process.exit(1); };
const semver = version => version.split(".").map(Number);
const newer = (a, b) => { const [x, y] = [semver(a), semver(b)]; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

if (EVALUATOR_LINEAGE.some(release => release.digest === live.digest)) fail(`evaluator digest ${live.digest} is an earlier release in the lineage; the current code must differ from every earlier release`);
if (process.argv.includes("--write")) {
  let previous = null;
  try { previous = JSON.parse(readFileSync(path, "utf8")); } catch { /* first release */ }
  if (previous && previous.digest !== live.digest) {
    if (!newer(live.version, previous.version)) fail(`evaluator code changed: raise EVALUATOR_VERSION above ${previous.version} in lib/verification/evaluator.ts`);
    if (!EVALUATOR_LINEAGE.some(release => release.digest === previous.digest)) fail(`record the previous release (${previous.version}, ${previous.digest}) in lib/verification/evaluator-lineage.ts first`);
  }
  writeFileSync(path, text);
  console.log(`evaluator ${live.version} ${live.digest}`);
} else if (process.argv.includes("--check")) {
  if (readFileSync(path, "utf8") !== text) fail("lib/verification/evaluator-package.json is stale: run node scripts/evaluator-digest.mjs --write");
  console.log(`evaluator package current: ${live.digest}`);
} else process.stdout.write(text);
