/**
 * What happens to an error that nobody expected. Whoever asked gets a general answer, because the details could describe the server.
 * Whoever runs the server finds them in the log of that process, as one line of JSON, under the reference that the answer names.
 */
import { randomBytes } from "node:crypto";
import { PilotError } from "./errors.ts";

/** An address can hold a key or a password. Only its host is written down. */
const shortAddresses = (text: string) => text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/@"'`]*@)?([^\s/"'`?#@,)]+)([/?#][^\s"'`,)]+)?/gi, (_, scheme: string, host: string, path?: string) => `${scheme}${host}${path ? "/…" : ""}`);

/** While something is down, every request fails the same way. It is written down once a minute, and the answers name that one line. */
const recent = new Map<string, { reference: string; at: number }>();

export function report(where: string, error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const kind = `${where} ${typeof code === "string" ? code : ""} ${error instanceof Error ? error.message : String(error)}`;
  const last = recent.get(kind);
  if (last && Date.now() - last.at < 60_000) return last.reference;
  if (recent.size >= 500) recent.clear();
  const reference = randomBytes(4).toString("hex");
  recent.set(kind, { reference, at: Date.now() });
  const text = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), error: where, reference, ...(typeof code === "string" ? { code } : {}), text: shortAddresses(text).slice(0, 4000) })}\n`);
  return reference;
}

/** An error that was meant for the caller, as it is. Anything else is reported, and the caller gets `answer` with the reference. */
export function known(error: unknown, where: string, answer: PilotError): PilotError {
  if (error instanceof PilotError) return error;
  return new PilotError(answer.status, `${answer.message} Reference: ${report(where, error)}.`, answer.fields, answer.retryAfter, answer.code);
}
