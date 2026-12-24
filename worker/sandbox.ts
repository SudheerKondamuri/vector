/**
 * The sandbox service. It listens on a local socket and starts a sandbox for each check the verifier worker asks for.
 *
 *   VECTOR_SANDBOX_SOCKET       the socket to create, in a directory that only the worker and this service share
 *   VECTOR_SANDBOX_BOUNDARY     microvm: a virtual machine per check; needs /dev/kvm and converted images, and no Docker
 *                               container: a container per check; needs the Docker daemon
 *   VECTOR_SANDBOX_IMAGES_DIR   converted images (microvm)
 *   VECTOR_SANDBOX_CONCURRENCY  sandboxes at the same time, 2 by default
 *
 * With --health it asks the running service for its state, and exits with 0 if sandboxes can start or are turned off.
 */
import { chmod, rm } from "node:fs/promises";
import { dockerProblem, dockerSandbox } from "../lib/sandbox/docker.ts";
import { microvmProblem, microvmSandbox, preparedImages, type PreparedImage } from "../lib/sandbox/microvm.ts";
import { serviceState } from "../lib/sandbox/remote.ts";
import { sandboxService } from "../lib/sandbox/service.ts";

const socket = process.env.VECTOR_SANDBOX_SOCKET;
const boundary = process.env.VECTOR_SANDBOX_BOUNDARY;
const concurrency = Number(process.env.VECTOR_SANDBOX_CONCURRENCY || 2);
if (!socket) throw new Error("VECTOR_SANDBOX_SOCKET must name the socket to create.");
if (process.argv.includes("--health")) {
  const problem = process.env.VECTOR_VERIFICATION_SANDBOX === "none" ? null : await serviceState(socket).then(state => state.problem, (error: Error) => error.message);
  if (problem) console.log(problem);
  process.exit(problem ? 1 : 0);
}
if (boundary !== "microvm" && boundary !== "container") throw new Error("VECTOR_SANDBOX_BOUNDARY must be microvm or container.");
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) throw new Error("VECTOR_SANDBOX_CONCURRENCY must be 1 to 64.");
for (const name of ["DATABASE_URL", "SESSION_SECRET", "VECTOR_S3_SECRET_ACCESS_KEY"]) if (process.env[name]) throw new Error(`${name} must not be given to the sandbox service. It has no use for it.`);

const [machine, directory] = [process.env.VECTOR_SANDBOX_MACHINE_DIR || "/machine", process.env.VECTOR_SANDBOX_IMAGES_DIR || "/images"];
const images = boundary === "microvm" ? await preparedImages(directory) : new Map<string, PreparedImage>();
let problem: string | null = null;
const check = async () => { problem = boundary === "microvm" ? await microvmProblem(machine) ?? (images.size ? null : "No image is prepared for virtual machines.") : await dockerProblem(); };
await check();
setInterval(() => void check(), 30_000).unref();

const server = sandboxService({ open: boundary === "microvm" ? microvmSandbox({ machine, directory, images }) : dockerSandbox, concurrency,
  state: () => ({ boundary, images: boundary === "microvm" ? [...images.keys()] : null, problem }) });
await rm(socket, { force: true });
server.listen(socket, async () => {
  await chmod(socket, 0o660);
  console.log(JSON.stringify({ service: "sandbox", boundary, images: boundary === "microvm" ? images.size : undefined, problem }));
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { server.close(); setTimeout(() => process.exit(0), 200); });
