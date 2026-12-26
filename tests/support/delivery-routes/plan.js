import { readFileSync } from "node:fs";
import { plan } from "./src/plan.js";

const { depot, stops } = JSON.parse(readFileSync(0, "utf8"));
console.log(JSON.stringify(plan(depot, stops)));
