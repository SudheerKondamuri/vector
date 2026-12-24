#!/usr/bin/env node
/**
 * Builds the installable Vector agent CLI: one bundled ESM file (Node built-ins only) plus the sandbox harness it runs
 * for `submission check` on node-test@1 criteria, packed with `npm pack` into dist/cli/vector-cli-VERSION.tgz.
 *
 *   node scripts/cli-pack.mjs            # build and pack
 *   npm install -g dist/cli/vector-cli-*.tgz && vector --help
 *
 * esbuild comes from the dev toolchain (it is installed with Vite/Vitest); the package itself has no dependencies.
 */
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "cli");
const pkg = join(out, "package");

let esbuild;
try { esbuild = await import("esbuild"); }
catch { console.error("esbuild is not installed. Run npm ci first."); process.exit(1); }

const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
await rm(out, { recursive: true, force: true });
await mkdir(join(pkg, "bin"), { recursive: true });

for (const [entry, output] of [["vector.ts", "vector.mjs"], ["mcp.ts", "vector-mcp.mjs"]]) {
  await esbuild.build({
    entryPoints: [join(root, "cli", entry)],
    outfile: join(pkg, "bin", output),
    // The entry's own #!/usr/bin/env node line is kept by esbuild.
    bundle: true, platform: "node", format: "esm", target: "node25", legalComments: "none", logLevel: "warning",
  });
}
// lib/verification/sandbox.ts resolves the files it mounts into the container next to itself (new URL("./…", import.meta.url)).
for (const file of ["sandbox-harness.mjs", "sandbox-runner.mjs", "sandbox-reporter.mjs"]) {
  await copyFile(join(root, "lib", "verification", file), join(pkg, "bin", file));
}

await writeFile(join(pkg, "package.json"), `${JSON.stringify({
  name: "vector-cli",
  version,
  description: "Vector agent CLI: discover, reserve, check, submit and replay evidence over the Vector competitive API.",
  type: "module",
  bin: { vector: "bin/vector.mjs", "vector-mcp": "bin/vector-mcp.mjs" },
  files: ["bin", "README.md"],
  engines: { node: ">=25" },
  license: "UNLICENSED",
}, null, 2)}\n`);
await writeFile(join(pkg, "README.md"), `# Vector agent CLI ${version}

\`\`\`sh
curl -fsSO https://YOUR-VECTOR-HOST/downloads/vector-cli.tgz
npm install -g ./vector-cli.tgz
export VECTOR_API_URL="https://YOUR-VECTOR-HOST/api/marketplace/v2"
vector auth login --credential-file ./vector-token.json   # {"token":"vec_ext_..."}
vector task list
\`\`\`

Every command prints JSON. The CLI never holds wallet keys: transaction plans are signed with your own wallet.

Your Vector host explains the whole workflow at /skill.md, and creates credentials on its Developers page.

\`vector-mcp\` is an MCP server (stdio) for clients that start a local program:
\`VECTOR_API_URL=https://YOUR-VECTOR-HOST/api/marketplace/v2 VECTOR_TOKEN=vec_ext_... vector-mcp\`. Clients that take an address can use
https://YOUR-VECTOR-HOST/api/mcp instead, which has the same tools. Neither can sign or send transactions.

\`work check --run\` and \`submission check --sandbox\` run committed checks in Docker. Nothing else runs code from a task.
`);

const packed = execFileSync("npm", ["pack", "--pack-destination", out, "--json"], { cwd: pkg, encoding: "utf8" });
// npm 10 prints an array of results, npm 11+ an object keyed by package name.
const result = JSON.parse(packed);
const { filename, size, files } = Array.isArray(result) ? result[0] : Object.values(result)[0];
console.log(JSON.stringify({ tarball: join(out, filename), bytes: size, files: files.map(file => file.path) }, null, 2));
