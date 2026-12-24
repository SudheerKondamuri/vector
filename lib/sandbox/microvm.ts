/**
 * A virtual machine per sandbox, started with QEMU and KVM. Submitted code runs under a kernel of its own, so it would have to break
 * out of the processor's virtualization, or of QEMU, to reach this host. The machine has no network, one read-only disk (the committed
 * image) and one port, over which sandbox/guest receives commands. Nothing it holds outlives it.
 *
 * QEMU itself runs without privileges and forbids itself to start programs or gain any (-sandbox).
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, readdir, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { openOver, SandboxError, type OpenSandbox } from "./protocol.ts";

/** Memory for the guest's kernel and first process, beside what the commands may use. */
const OVERHEAD_MIB = 192;
const BOOT_MS = 30_000;

/** An image converted for virtual machines by worker/sandbox-image.ts. */
export interface PreparedImage { image: string; env: string[]; sha256: string; sizeBytes: number }
export const imageFile = (directory: string, image: string) => join(directory, `${image.slice(image.lastIndexOf(":") + 1)}`);

/** Reads and checks every converted image. Called once at start: the files are read-only afterwards. */
export async function preparedImages(directory: string): Promise<Map<string, PreparedImage>> {
  const found = new Map<string, PreparedImage>();
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const entry = JSON.parse(await readFile(join(directory, name), "utf8")) as PreparedImage;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(`${imageFile(directory, entry.image)}.ext4`)) hash.update(chunk as Buffer);
    if (hash.digest("hex") !== entry.sha256 || !entry.image.endsWith(name.slice(0, 64))) throw new Error(`The converted image ${name.slice(0, 12)} does not match its record. Convert ${entry.image} again.`);
    found.set(entry.image, entry);
  }
  return found;
}

/** What is missing to run virtual machines here, or null. */
export async function microvmProblem(machine: string): Promise<string | null> {
  try { await access("/dev/kvm", constants.R_OK | constants.W_OK); } catch { return "/dev/kvm is missing or not accessible. The host must support virtualization (KVM) and pass the device to this service."; }
  for (const file of ["kernel", "initramfs"]) try { await access(join(machine, file), constants.R_OK); } catch { return `${join(machine, file)} is missing.`; }
  return null;
}

export function microvmSandbox({ machine, directory, images, qemu = "qemu-system-x86_64" }: { machine: string; directory: string; images: Map<string, PreparedImage>; qemu?: string }): OpenSandbox {
  return async ({ image, limits, seconds }, signal) => {
    const prepared = images.get(image);
    if (!prepared) throw new SandboxError("sandbox-unavailable", `The pinned image ${image} is not prepared for virtual machines. An operator must convert it, then retry verification.`);
    // pcie=on matters: without a PCI bus this machine type loses disk interrupts, and a read then hangs until the next one.
    const child = spawn(qemu, ["-M", "microvm,accel=kvm,pcie=on,pit=off,pic=off,isa-serial=off,rtc=on", "-cpu", "host", "-smp", String(limits.cpus), "-m", `${limits.memoryMiB + OVERHEAD_MIB}M`,
      "-nodefaults", "-no-user-config", "-display", "none", "-no-reboot", "-nic", "none", "-sandbox", "on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny",
      "-kernel", join(machine, "kernel"), "-initrd", join(machine, "initramfs"), "-append", "quiet panic=-1 reboot=t",
      "-drive", `file=${imageFile(directory, image)}.ext4,if=none,id=image,format=raw,readonly=on`, "-device", "virtio-blk-pci,drive=image",
      "-chardev", "stdio,id=link,signal=off", "-device", "virtio-serial-pci", "-device", "virtserialport,chardev=link,name=vector"],
    { stdio: ["pipe", "pipe", "pipe"], env: { NODE_ENV: "production", PATH: process.env.PATH ?? "" } });
    let said = "";
    child.stderr.on("data", (chunk: Buffer) => { said = (said + chunk.toString("utf8")).slice(-2000); });
    const ended = new Promise<void>(done => { child.once("close", () => done()); child.once("error", error => { said ||= error.message; done(); }); });
    const destroy = () => { child.kill("SIGKILL"); };
    const life = setTimeout(destroy, seconds * 1000);
    void ended.then(() => clearTimeout(life));
    try {
      const sandbox = await openOver({ readable: child.stdout, writable: child.stdin, destroy }, { limits, env: prepared.env, now: Date.now() }, { signal, timeoutMs: BOOT_MS });
      return { exec: sandbox.exec, close: async () => { await sandbox.close(); await ended; } };
    } catch (error) {
      destroy();
      await ended;
      const detail = said.trim().split("\n").at(-1);
      throw error instanceof SandboxError && detail ? new SandboxError(error.code, `${error.message} ${detail}`.slice(0, 500)) : error;
    }
  };
}
