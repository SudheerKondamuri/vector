// Trusted harness that runs INSIDE the verification container (read-only root, no network, no capabilities,
// unprivileged user, tmpfs work directory). It writes the committed files and the patched files to /work,
// then runs the committed node:test files in a child Node process under the Node permission model
// (filesystem reads limited to /work, no writes, no child processes, no workers, no network) with an
// in-process test runner, a wall-clock limit and an output cap. It prints one JSON line on stdout.
// Test counts come only from the trusted reporter's HMAC-authenticated result line (sandbox-reporter.mjs), keyed
// per run; text the submission prints, including a fake TAP summary, is never counted.
import { spawn } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const OUTPUT_LIMIT = 64 * 1024;
const chunks = [];
let size = 0;
for await (const chunk of process.stdin) {
  size += chunk.length;
  if (size > 8 * 1024 * 1024) { process.stdout.write(JSON.stringify({ outcome: "harness-error", message: "Payload too large." })); process.exit(0); }
  chunks.push(chunk);
}
const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
mkdirSync("/work/src", { recursive: true });
for (const [name, content] of Object.entries(request.files)) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)) { process.stdout.write(JSON.stringify({ outcome: "harness-error", message: "Unsafe file name." })); process.exit(0); }
  writeFileSync(`/work/src/${name}`, content, { mode: 0o444 });
}

// Hidden committed tests (manifest schema 3) are never written to disk: they go to the in-memory entry point on stdin.
const hidden = request.hidden && typeof request.hidden === "object" ? request.hidden : {};
const hiddenNames = Object.keys(hidden);
if (hiddenNames.some(name => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.mjs$/.test(name) || Object.hasOwn(request.files, name))) {
  process.stdout.write(JSON.stringify({ outcome: "harness-error", message: "Unsafe hidden test name." })); process.exit(0);
}
// A committed `loopback` grants socket permission; the container itself still has no network (--network=none).
const net = request.loopback === true ? ["--allow-net"] : [];
const key = randomBytes(32).toString("hex");
const args = ["--max-old-space-size=192", "--permission", "--allow-fs-read=/work/src/*", "--allow-fs-read=/vector/runner.mjs", "--allow-fs-read=/vector/reporter.mjs",
  ...net, "--test-reporter=/vector/reporter.mjs", "/vector/runner.mjs"];
const child = spawn(process.execPath, args, { cwd: "/work/src", env: { PATH: "/usr/local/bin:/usr/bin:/bin", TZ: "UTC", LANG: "C", NODE_ENV: "test" },
  stdio: ["pipe", "pipe", "pipe"] });
child.stdin.on("error", () => undefined);
child.stdin.end(JSON.stringify({ key, hidden, tests: request.tests }));
let output = "";
let recent = "";
let truncated = false;
const append = chunk => {
  const text = chunk.toString("utf8");
  if (output.length < OUTPUT_LIMIT) output += text.slice(0, OUTPUT_LIMIT - output.length);
  else truncated = true;
  // The authenticated result is the reporter's last line; keep a rolling window so it survives a flooded log.
  recent = (recent + text).slice(-16 * 1024);
};
const sign = body => createHmac("sha256", key).update(body).digest();
const verified = (body, tag) => { const expected = sign(body); const given = Buffer.from(tag, "hex"); return given.length === expected.length && timingSafeEqual(given, expected); };
function authenticated() {
  let result = null;
  for (const [, body, tag] of recent.matchAll(/^VECTOR-RESULT (\{.*\}) ([0-9a-f]{64})$/gm)) {
    if (!verified(body, tag)) continue;
    try { result = JSON.parse(body); } catch { /* a verified body is the reporter's own JSON */ }
  }
  return result;
}
const setupFailed = () => [...recent.matchAll(/^VECTOR-SETUP-FAILED ([0-9a-f]{64})$/gm)].some(([, tag]) => verified("setup-failed", tag));
child.stdout.on("data", append);
child.stderr.on("data", append);
let timedOut = false;
const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, request.timeoutMs);
child.on("close", (code, signal) => {
  clearTimeout(timer);
  if (!timedOut && setupFailed()) {
    process.stdout.write(JSON.stringify({ outcome: "harness-error", message: "The test runner could not start its trusted reporter." }));
    return;
  }
  const result = authenticated();
  const count = name => result && Number.isSafeInteger(result[name]) ? result[name] : null;
  process.stdout.write(JSON.stringify({
    outcome: timedOut ? "time-limit" : "completed", code, signal, truncated,
    tests: count("tests"), pass: count("pass"), fail: count("fail"), cancelled: count("cancelled"), skipped: count("skipped"), todo: count("todo"),
    failures: Array.isArray(result?.failures) ? result.failures.slice(0, 20).map(String) : [], tail: (truncated ? recent : output).slice(-4000),
    loaded: result?.loaded === true, missing: Array.isArray(result?.missing) ? result.missing.slice(0, 20).map(name => String(name).replace(/^\/work\/src\//, "")) : [], foreign: count("foreign"),
  }));
});
