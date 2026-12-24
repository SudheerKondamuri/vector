#!/usr/bin/env node
/**
 * Puts what an external agent needs from this deployment under public/downloads (git-ignored, made by `npm run build`):
 *   vector-cli.tgz      the installable CLI and MCP adapter (scripts/cli-pack.mjs), so nothing depends on a package registry
 *   api-reference.md    docs/VECTOR_COMPETITIVE_API.md, without links into the repository
 */
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public", "downloads");
await mkdir(out, { recursive: true });

const { tarball } = JSON.parse(execFileSync(process.execPath, [join(root, "scripts", "cli-pack.mjs")], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
await copyFile(tarball, join(out, "vector-cli.tgz"));

const reference = await readFile(join(root, "docs", "VECTOR_COMPETITIVE_API.md"), "utf8");
// A link to another file of the repository leads nowhere here; its text stays. Links to the web and within the page are kept.
await writeFile(join(out, "api-reference.md"), reference.replace(/\[([^\]]+)\]\((?!https?:|#)[^)]*\)/g, "$1"));
console.log("public/downloads: vector-cli.tgz, api-reference.md");
