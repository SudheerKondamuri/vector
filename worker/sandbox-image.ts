/**
 * Converts an image for virtual machines. Runs inside the sandbox image, as root in a container without a network, with the image's
 * file system on standard input:
 *   docker export CONTAINER | docker run -i --rm --network none -v DIR:/images vector-sandbox node worker/sandbox-image.ts IMAGE@sha256:… ENV_JSON
 * `scripts/sandbox-images.sh` does this for every configured image.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { imageFile, type PreparedImage } from "../lib/sandbox/microvm.ts";

const [image = "", environment = "[]"] = process.argv.slice(2);
if (!/^[a-z0-9][a-z0-9._\/-]{0,200}@sha256:[a-f0-9]{64}$/.test(image)) throw new Error("Give an image pinned by digest.");
const env = JSON.parse(environment) as string[];
if (!Array.isArray(env) || !env.every(item => typeof item === "string" && item.includes("="))) throw new Error("The environment must be a JSON list of NAME=value.");
const run = (command: string, args: string[], input = false) => new Promise<string>((done, fail) => {
  const child = spawn(command, args, { stdio: [input ? "pipe" : "ignore", "pipe", "inherit"] });
  let text = "";
  child.stdout!.on("data", chunk => { text += chunk; });
  child.on("error", fail);
  child.on("close", code => code === 0 ? done(text) : fail(new Error(`${command} exited with ${code}`)));
  if (input) pipeline(process.stdin, child.stdin!).catch(fail);
});

const root = "/tmp/image";
await mkdir(root, { recursive: true });
await run("tar", ["-xf", "-", "-C", root], true);
for (const path of ["proc", "dev", "sys", "tmp", "work", "vector"]) { await rm(`${root}/${path}`, { recursive: true, force: true }); await mkdir(`${root}/${path}`); }
const [kib, files] = [Number((await run("du", ["-sk", root])).split(/\s/)[0]), (await run("find", [root])).split("\n").length];
const target = imageFile("/images", image);
await rm(`${target}.part`, { force: true });
// Fixed identifiers and times, so the same image gives the same file.
process.env.E2FSPROGS_FAKE_TIME = "1";
await run("mke2fs", ["-q", "-t", "ext4", "-d", root, "-m", "0", "-b", "4096", "-N", String(files + 1024), "-O", "^has_journal,^resize_inode", "-U", "00000000-0000-0000-0000-000000000001",
  "-E", "root_owner=0:0,hash_seed=00000000-0000-0000-0000-000000000001,lazy_itable_init=0", `${target}.part`, `${Math.ceil(kib * 1.1 + files / 2) + 32 * 1024}k`]);
const hash = createHash("sha256");
for await (const chunk of createReadStream(`${target}.part`)) hash.update(chunk as Buffer);
const record: PreparedImage = { image, env, sha256: hash.digest("hex"), sizeBytes: (await stat(`${target}.part`)).size };
await chmod(`${target}.part`, 0o444);
await rename(`${target}.part`, `${target}.ext4`);
await writeFile(`${target}.json`, `${JSON.stringify(record, null, 2)}\n`);
console.log(`${image}: ${Math.round(record.sizeBytes / 1024 / 1024)} MiB`);
