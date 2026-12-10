// Trusted node:test reporter INSIDE the verification container (loaded with --test-reporter by the test process).
//
// The test summary used to be parsed from TAP text on the same stdout the submitted code writes to, so a submission
// could print a fake "# pass" summary and exit. This reporter counts results from the test runner's own events and
// ends with one line authenticated by an HMAC under a per-run key that the harness passes to the runner on stdin. The
// runner arms this module with the key and waits until node:test has invoked the reporter before any test file (and
// so any submitted code) is loaded. Submitted code never sees the key, cannot become the first invocation, and cannot
// rewrite the line without invalidating the tag. Functions it relies on are captured at load, before submitted code
// can patch them. What remains possible is documented in docs/HIDDEN_EVALUATION.md ("Result integrity").
import { createHmac } from "node:crypto";

const apply = Reflect.apply;
const stringify = JSON.stringify;
const hmacPrototype = Object.getPrototypeOf(createHmac("sha256", "probe"));
const { update, digest } = hmacPrototype;

let key = null;
let invoked = false;
let markReady;
/** Resolves once node:test has invoked the reporter (the runner waits for it before loading any test file). */
export const ready = new Promise(resolve => { markReady = resolve; });
/** Accepts the per-run key once; later calls are ignored. */
export function arm(value) {
  if (key === null && typeof value === "string" && value.length >= 32) key = value;
}
/** Signs a fixed setup-failure marker so the harness can tell a broken sandbox from a failing submission. */
export function signSetupFailure() {
  return key === null ? null : tag(key, "setup-failed");
}

function tag(secret, body) {
  const hmac = createHmac("sha256", secret);
  apply(update, hmac, [body]);
  return apply(digest, hmac, ["hex"]);
}

export default async function* reporter(source) {
  // Only the first invocation (by node:test, before submitted code exists) may sign.
  if (invoked) return;
  invoked = true;
  const secret = key;
  markReady();
  let tests = 0, pass = 0, fail = 0, cancelled = 0, skipped = 0, todo = 0;
  const failures = [];
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const data = event.data;
    if (data.details?.type === "suite") continue;
    tests++;
    if (data.skip !== undefined && data.skip !== false) { skipped++; yield `ok - ${data.name} # skip\n`; continue; }
    if (data.todo !== undefined && data.todo !== false) { todo++; yield `${event.type === "test:pass" ? "ok" : "not ok"} - ${data.name} # todo\n`; continue; }
    if (event.type === "test:pass") { pass++; yield `ok - ${data.name}\n`; continue; }
    if (data.details?.error?.failureType === "cancelledByParent") { cancelled++; yield `not ok - ${data.name} # cancelled\n`; continue; }
    fail++;
    if (failures.length < 20) failures.push(`${data.name}`.slice(0, 200));
    const reason = data.details?.error?.cause?.message ?? data.details?.error?.message;
    yield `not ok - ${data.name}${reason ? `\n  ${`${reason}`.slice(0, 300)}` : ""}\n`;
  }
  if (secret === null) return;
  const body = stringify({ tests, pass, fail, cancelled, skipped, todo, failures });
  yield `VECTOR-RESULT ${body} ${tag(secret, body)}\n`;
}
