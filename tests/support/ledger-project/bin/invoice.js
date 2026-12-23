#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { format, total } from "../src/index.js";

const { net, tax, gross } = total(JSON.parse(readFileSync(process.argv[2] ?? 0, "utf8")));
console.log(`Net   ${format(net)}\nTax   ${format(tax)}\nGross ${format(gross)}`);
