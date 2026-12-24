/** Where this process gets sandboxes: from the sandbox service when VECTOR_SANDBOX_SOCKET names its socket, else from Docker directly. */
import { dockerProblem, dockerSandbox } from "./docker.ts";
import type { Boundary, OpenSandbox } from "./protocol.ts";
import { remoteSandbox, serviceState } from "./remote.ts";

export interface SandboxSource { open: OpenSandbox;
  /** What separates submitted code from the host, asked for once per attempt. Null when no sandbox can start. */
  boundary: () => Promise<Boundary | null> }

export function sandboxSource(env: Record<string, string | undefined> = process.env): SandboxSource {
  const socket = env.VECTOR_SANDBOX_SOCKET;
  if (socket) return { open: remoteSandbox(socket), boundary: async () => serviceState(socket).then(state => state.problem ? null : state.boundary, () => null) };
  return { open: dockerSandbox, boundary: async () => await dockerProblem() ? null : "container" };
}
