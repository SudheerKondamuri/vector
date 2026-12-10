// Trusted harness that runs INSIDE the verification container (read-only root, no network, no capabilities,
// unprivileged user, tmpfs work directory). It writes the committed files and the patched files to /work,
// then runs the committed node:test files in a child Node process under the Node permission model
// (filesystem reads limited to /work, no writes, no child processes, no workers, no network) with an
// in-process test runner, a wall-clock limit and an output cap. It prints one JSON line on stdout.
import { spawn } from "node:child_process";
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
const args = hiddenNames.length
  ? ["--max-old-space-size=192", "--permission", "--allow-fs-read=/work/src/*", "--allow-fs-read=/vector/runner.mjs", ...net, "--test-reporter=tap", "/vector/runner.mjs"]
  : ["--max-old-space-size=192", "--permission", "--allow-fs-read=/work/src/*", ...net, "--test", "--test-isolation=none", "--test-concurrency=1", "--test-reporter=tap", ...request.tests];
const child = spawn(process.execPath, args, { cwd: "/work/src", env: { PATH: "/usr/local/bin:/usr/bin:/bin", TZ: "UTC", LANG: "C", NODE_ENV: "test" },
  stdio: [hiddenNames.length ? "pipe" : "ignore", "pipe", "pipe"] });
if (hiddenNames.length) {
  child.stdin.on("error", () => undefined);
  child.stdin.end(JSON.stringify({ hidden, tests: request.tests }));
}
let output = "";
let truncated = false;
const append = chunk => {
  if (output.length < OUTPUT_LIMIT) output += chunk.toString("utf8").slice(0, OUTPUT_LIMIT - output.length);
  else truncated = true;
};
child.stdout.on("data", append);
child.stderr.on("data", append);
let timedOut = false;
const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, request.timeoutMs);
child.on("close", (code, signal) => {
  clearTimeout(timer);
  const count = name => { const match = new RegExp(`^# ${name} (\\d+)$`, "m").exec(output); return match ? Number(match[1]) : null; };
  const failures = [...output.matchAll(/^\s*not ok \d+ - (.+)$/gm)].map(match => match[1].slice(0, 200)).slice(0, 20);
  process.stdout.write(JSON.stringify({
    outcome: timedOut ? "time-limit" : "completed", code, signal, truncated,
    tests: count("tests"), pass: count("pass"), fail: count("fail"), cancelled: count("cancelled"), skipped: count("skipped"), todo: count("todo"),
    failures, tail: output.slice(-4000),
  }));
});
