// Trusted node:test reporter INSIDE the verification container (loaded with --test-reporter by the test process).
//
// The test summary used to be parsed from TAP text on the same stdout the submitted code writes to, so a submission
// could print a fake "# pass" summary and exit. This reporter counts results from the test runner's own events and
// ends with one line authenticated by an HMAC under a per-run key that the harness passes to the runner on stdin. The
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
const hmacPrototype = Object.getPrototypeOf(makeHmac("sha256", "probe"));
const { update, digest } = hmacPrototype;
const SafeSet = Set;
const { has: setHas, add: setAdd } = Set.prototype;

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
  let tests = 0, pass = 0, fail = 0, cancelled = 0, skipped = 0, todo = 0, foreign = 0;
  const failures = [];
  const seen = new SafeSet();
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const data = event.data;
    // Tests declared outside the committed test files (for example by submitted code) never count.
    if (files === null || !apply(setHas, files, [data.file])) { foreign++; continue; }
    apply(setAdd, seen, [data.file]);
    if (data.details?.type === "suite") continue;
    tests++;
    if (data.skip !== undefined && data.skip !== false) { skipped++; yield `ok - ${data.name} # skip\n`; continue; }
    if (data.todo !== undefined && data.todo !== false) { todo++; yield `${event.type === "test:pass" ? "ok" : "not ok"} - ${data.name} # todo\n`; continue; }
    if (event.type === "test:pass") { pass++; yield `ok - ${data.name}\n`; continue; }
    if (data.details?.error?.failureType === "cancelledByParent") { cancelled++; yield `not ok - ${data.name} # cancelled\n`; continue; }
    fail++;
    if (failures.length < 20) failures[failures.length] = `${data.name}`.slice(0, 200);
    const reason = data.details?.error?.cause?.message ?? data.details?.error?.message;
    yield `not ok - ${data.name}${reason ? `\n  ${`${reason}`.slice(0, 300)}` : ""}\n`;
  }
  if (secret === null) return;
  const missing = [];
  // Index loops and length writes only: no iterator or Array method submitted code could have patched.
  for (let index = 0; index < list.length; index++) if (!apply(setHas, seen, [list[index]])) missing[missing.length] = list[index];
  const body = stringify({ tests, pass, fail, cancelled, skipped, todo, failures, foreign, loaded, missing });
  yield `VECTOR-RESULT ${body} ${tag(secret, body)}\n`;
}
