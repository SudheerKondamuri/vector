#!/usr/bin/env node
/**
 * Prepares the configured check environments for virtual machines: every image of VECTOR_SANDBOX_IMAGE and VECTOR_CHECK_ENVIRONMENTS, or
 * the images given as arguments, becomes a read-only disk in a directory or Docker volume. Needs Docker and the sandbox image; the sandbox
 * service itself needs neither afterwards.
 *
 *   node scripts/sandbox-images.mjs [--to DIR_OR_VOLUME] [--with SANDBOX_IMAGE] [IMAGE@sha256:…]...
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const option = (name, fallback) => { const at = args.indexOf(name); return at < 0 ? fallback : args.splice(at, 2)[1]; };
const target = option("--to", "vector-sandbox-images");
const converter = option("--with", "vector-sandbox:local");
const env = { ...(existsSync(".env") ? Object.fromEntries(readFileSync(".env", "utf8").split("\n").map(line => /^(VECTOR_SANDBOX_IMAGE|VECTOR_CHECK_ENVIRONMENTS)=(.*)$/.exec(line.trim())).filter(Boolean).map(([, name, value]) => [name, value])) : {}), ...process.env };
const images = [...new Set(args.length ? args : [env.VECTOR_SANDBOX_IMAGE, ...(env.VECTOR_CHECK_ENVIRONMENTS ?? "").split(",").map(item => item.trim().replace(/^[^=]*=/, ""))])].filter(Boolean);
if (!images.length || !images.every(image => /^[a-z0-9][a-z0-9._/-]{0,200}@sha256:[a-f0-9]{64}$/.test(image))) {
  console.error("Name images pinned by digest, or set VECTOR_SANDBOX_IMAGE and VECTOR_CHECK_ENVIRONMENTS.");
  process.exit(2);
}
const docker = (list, stdio = ["ignore", "pipe", "inherit"]) => {
  const child = spawn("docker", list, { stdio });
  const done = new Promise((resolve, reject) => {
    let text = "";
    if (stdio[1] === "pipe") child.stdout.on("data", chunk => { text += chunk; });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(text.trim()) : reject(new Error(`docker ${list[0]} exited with ${code}`)));
  });
  return { child, done };
};
for (const image of images) {
  const environment = await docker(["image", "inspect", "--format", "{{json .Config.Env}}", image]).done.catch(() => { throw new Error(`Pull it first: docker pull ${image}`); });
  const container = await docker(["create", "--network", "none", "--entrypoint", "true", image]).done;
  try {
    const exported = spawn("docker", ["export", container], { stdio: ["ignore", "pipe", "inherit"] });
    // Root only inside this container, so that files keep the owners they have in the image.
    await docker(["run", "-i", "--rm", "--network", "none", "--user", "0:0", "--cap-drop", "ALL", "--cap-add", "CHOWN", "--cap-add", "DAC_OVERRIDE", "--cap-add", "FOWNER", "--cap-add", "FSETID", "--cap-add", "SETFCAP", "--cap-add", "MKNOD",
      "-v", `${target}:/images`, converter, "node", "worker/sandbox-image.ts", image, environment], [exported.stdout, "inherit", "inherit"]).done;
  } finally { await docker(["rm", "-f", container]).done; }
}
