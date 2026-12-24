// Trusted step INSIDE the sandbox of node-test@1, before any submitted code runs. It writes the committed files and the patched files
// to /work/src as the user that owns /vector, so submitted code, which runs as another user, can read but never change them.
//
// It is over when the tests start. What runs then is sandbox-runner.mjs, started by the verifier worker itself: the worker measures the
// time, holds the key of the result line and reads the exit code from outside the sandbox. Nothing that decides about a result runs
// where submitted code could stop it.
import { mkdirSync, writeFileSync } from "node:fs";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const files = JSON.parse(Buffer.concat(chunks).toString("utf8"));
mkdirSync("/work/src", { mode: 0o755 });
for (const [name, content] of Object.entries(files)) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)) throw new Error("Unsafe file name.");
  writeFileSync(`/work/src/${name}`, content, { mode: 0o444, flag: "wx" });
}
