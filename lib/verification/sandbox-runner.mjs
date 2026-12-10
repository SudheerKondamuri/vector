// Test entry point INSIDE the verification container, used when an agreement commits hidden test files.
// It runs under the Node permission model with filesystem reads limited to /work/src/* and this file.
//
// Hidden test sources never touch the disk: the harness pipes them to this process on stdin, and an in-thread
// module hook serves them from memory at virtual URLs under /work/src, so their relative imports of the
// participant's files resolve normally. Every test file is loaded through one root module whose static imports
// are all fetched before any module is evaluated, so all hidden sources are in V8 before submitted code runs and
// a hook the submission registers later sees nothing. Heap snapshots and object queries are disabled before any
// test loads (the inspector and process.binding are already denied by the permission model).
//
// Residual exposure, documented in docs/HIDDEN_EVALUATION.md: code in this process can still see what the tests
// pass to it (arguments, callbacks and their source via Function.prototype.toString) and can learn pass/fail.
import module from "node:module";
import v8 from "node:v8";

const denied = () => { throw Object.assign(new Error("Disabled in the verification sandbox."), { code: "ERR_ACCESS_DENIED" }); };
v8.getHeapSnapshot = denied;
v8.writeHeapSnapshot = denied;
v8.queryObjects = denied;
module.syncBuiltinESMExports();

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { hidden, tests } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
chunks.length = 0;

const base = "file:///work/src/";
const sources = new Map(Object.entries(hidden).map(([name, source]) => [`${base}${name}`, source]));
const root = `${base}.vector-root-${process.pid}.mjs`;
const rootSource = tests.map(name => `import ${JSON.stringify(`${base}${name}`)};`).join("\n");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = specifier.startsWith("file:") ? specifier : context.parentURL ? new URL(specifier, context.parentURL).href : null;
    if (url === root || (url && sources.has(url))) return { url, format: "module", shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === root) return { format: "module", source: rootSource, shortCircuit: true };
    const source = sources.get(url);
    if (source !== undefined) { sources.delete(url); return { format: "module", source, shortCircuit: true }; }
    return nextLoad(url, context);
  },
});

await import(root);
