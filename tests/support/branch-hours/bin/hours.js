#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { readBranches } from "../src/load.js";
import { sentence } from "../src/sentence.js";

const [name, at] = process.argv.slice(2);
const branches = readBranches(fileURLToPath(new URL("../data/branches.yaml", import.meta.url)));
if (!Object.hasOwn(branches, name ?? "") || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at ?? "")) {
  console.error(`Usage: node bin/hours.js ${Object.keys(branches).join("|")} 2027-03-03T10:15`);
  process.exit(2);
}
console.log(sentence(branches[name], at));
