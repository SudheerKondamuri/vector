/** The sandbox service, seen from the verifier worker, and what it says about itself. */
import { request } from "node:http";
import { openOver, SandboxError, type Boundary, type OpenSandbox } from "./protocol.ts";

/** How long to wait for a place and the start of the sandbox. A check may take half an hour, so a place can be long in coming. */
const QUEUE_MS = 15 * 60_000;

export interface ServiceState { boundary: Boundary; images: string[] | null; problem: string | null }

/** Opens sandboxes through the service listening on a local socket. */
export function remoteSandbox(socketPath: string): OpenSandbox {
  return (spec, signal) => new Promise((done, fail) => {
    const call = request({ socketPath, method: "POST", path: "/sandbox", headers: { connection: "upgrade", upgrade: "vector-sandbox" } });
    const unreachable = (reason: string) => fail(new SandboxError("sandbox-unavailable", `The sandbox service does not answer (${reason}). An operator must start it, then retry verification.`));
    call.once("error", (error: NodeJS.ErrnoException) => unreachable(error.code ?? "connection failed"));
    call.once("response", response => { response.resume(); unreachable(`status ${response.statusCode}`); });
    call.once("upgrade", (_response, socket) => {
      socket.on("error", () => undefined);
      openOver({ readable: socket, writable: socket, destroy: () => socket.destroy() }, spec, { signal, timeoutMs: QUEUE_MS }).then(done, fail);
    });
    call.end();
  });
}

export function serviceState(socketPath: string): Promise<ServiceState> {
  return new Promise((done, fail) => {
    const call = request({ socketPath, path: "/", timeout: 5_000 }, response => {
      let text = "";
      response.on("data", chunk => { text += chunk; });
      response.on("end", () => { try { done(JSON.parse(text) as ServiceState); } catch { fail(new Error("The sandbox service gave an answer that cannot be read.")); } });
    });
    call.once("timeout", () => call.destroy(new Error("The sandbox service does not answer.")));
    call.once("error", fail);
    call.end();
  });
}
