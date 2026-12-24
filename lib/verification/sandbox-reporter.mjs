// Trusted node:test reporter INSIDE the verification container (loaded with --test-reporter by the test process).
//
// The test summary used to be parsed from TAP text on the same stdout the submitted code writes to, so a submission
// could print a fake "# pass" summary and exit. This reporter counts results from the test runner's own events and
// ends with one line authenticated by an HMAC under a per-run key that the verifier worker passes to the runner on stdin. The
// runner arms this module with the key and waits until node:test has invoked the reporter before any test file (and
// so any submitted code) is loaded. Submitted code never sees the key, cannot become the first invocation, and cannot
// rewrite the line without invalidating the tag. Only tests declared in the committed test files count, and the signed
// line says whether every committed test file loaded. Functions it relies on are captured as values at load (not as
// live module bindings), before submitted code can patch them or swap builtin exports. What remains possible is
// documented in docs/HIDDEN_EVALUATION.md ("Result integrity").
import { createHmac } from "node:crypto";

const makeHmac = createHmac;
const apply = Reflect.apply;
const stringify = JSON.stringify;
const slice = String.prototype.slice;
const hmacPrototype = Object.getPrototypeOf(makeHmac("sha256", "probe"));
const { update, digest } = hmacPrototype;
const SafeSet = Set;
const { has: setHas, add: setAdd } = Set.prototype;
const ownDescriptor = Object.getOwnPropertyDescriptor;
/** An own data property only: never an inherited value or a getter submitted code could define on a prototype. */
function own(object, name) {
  if (object === null || (typeof object !== "object" && typeof object !== "function")) return undefined;
  const descriptor = ownDescriptor(object, name);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}
/** JSON for a primitive string (primitives never consult toJSON); anything else becomes "". */
const quote = value => stringify(typeof value === "string" ? value : "");

let key = null;
let committed = null;
let committedList = null;
let loaded = false;
let invoked = false;
let markReady;
/** Resolves once node:test has invoked the reporter (the runner waits for it before loading any test file). */
export const ready = new Promise(resolve => { markReady = resolve; });

/**
 * Arms the reporter once with the per-run key and the committed test file paths. Returns the runner's capabilities
 * (sign a setup failure; record that every committed test file loaded) to the first caller only, which is the runner,
 * before any submitted code exists. Later calls return null.
 */
export function arm(value, files) {
  if (key !== null || typeof value !== "string" || value.length < 32 || !Array.isArray(files)) return null;
  key = value;
  committedList = files.map(String);
  committed = new SafeSet(committedList);
  return { signSetupFailure: () => tag(value, "setup-failed"), markLoaded: () => { loaded = true; } };
}

function tag(secret, body) {
  const hmac = makeHmac("sha256", secret);
  apply(update, hmac, [body]);
  return apply(digest, hmac, ["hex"]);
}

export default async function* reporter(source) {
  // Only the first invocation (by node:test, before submitted code exists) may sign.
  if (invoked) return;
  invoked = true;
  const secret = key;
  const files = committed;
  const list = committedList;
  markReady();
  // Counters and strings built by concatenation only: no object, array or prototype method submitted code could reach.
  let tests = 0, pass = 0, fail = 0, cancelled = 0, skipped = 0, todo = 0, foreign = 0, failureCount = 0;
  let failures = "";
  const seen = new SafeSet();
  for await (const event of source) {
    const type = own(event, "type");
    if (type !== "test:pass" && type !== "test:fail") continue;
    const data = own(event, "data");
    const file = own(data, "file");
    const name = own(data, "name");
    const label = typeof name === "string" ? name : "";
    // Tests declared outside the committed test files (for example by submitted code) never count. The declaring file
    // is best-effort attribution; the pass decision also needs every committed file loaded and no committed failure.
    if (files === null || typeof file !== "string" || !apply(setHas, files, [file])) { foreign++; continue; }
    apply(setAdd, seen, [file]);
    const details = own(data, "details");
    if (own(details, "type") === "suite") continue;
    tests++;
    const skip = own(data, "skip");
    const isTodo = own(data, "todo");
    if (skip !== undefined && skip !== false) { skipped++; yield `ok - ${label} # skip\n`; continue; }
    if (isTodo !== undefined && isTodo !== false) { todo++; yield `${type === "test:pass" ? "ok" : "not ok"} - ${label} # todo\n`; continue; }
    if (type === "test:pass") { pass++; yield `ok - ${label}\n`; continue; }
    const error = own(details, "error");
    if (own(error, "failureType") === "cancelledByParent") { cancelled++; yield `not ok - ${label} # cancelled\n`; continue; }
    fail++;
    if (failureCount < 20) { failures += `${failureCount ? "," : ""}${quote(apply(slice, label, [0, 200]))}`; failureCount++; }
    yield `not ok - ${label}\n`;
  }
  if (secret === null) return;
  let missing = "";
  let missingCount = 0;
  for (let index = 0; index < list.length; index++) {
    if (!apply(setHas, seen, [list[index]])) { missing += `${missingCount ? "," : ""}${quote(list[index])}`; missingCount++; }
  }
  const body = `{"tests":${tests},"pass":${pass},"fail":${fail},"cancelled":${cancelled},"skipped":${skipped},"todo":${todo},`
    + `"failures":[${failures}],"foreign":${foreign},"loaded":${loaded ? "true" : "false"},"missing":[${missing}],"missingCount":${missingCount}}`;
  yield `VECTOR-RESULT ${body} ${tag(secret, body)}\n`;
}
