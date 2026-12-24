/** Request primitives shared by the competitive and legacy APIs: body shape checks, same-origin enforcement and session tokens. */
import { isIPv4, isIPv6 } from "node:net";
import { EXTERNAL_CREDENTIAL } from "../marketplace-access.ts";
import { PilotError } from "./errors.ts";

export const SESSION_COOKIE = "vector_pilot_session";

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PilotError(400, "A JSON object is required.");
  return value as Record<string, unknown>;
}

export function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  const unknown = Object.keys(value).filter(key => !keys.includes(key));
  if (unknown.length) throw new PilotError(400, "The request contains unsupported fields.", Object.fromEntries(unknown.map(key => [key, "Unsupported field."])));
}

/** The origin people use for this deployment: configured, or the loopback address of this very request. Throws for any other host. */
export function canonicalOrigin(request: Request): string {
  const url = new URL(request.url);
  // Next may normalize request.url to localhost. Host retains the browser's real authority.
  // A deployed reverse proxy must explicitly configure its canonical origin, not rely on forwarded headers.
  const expected = process.env.VECTOR_APP_ORIGIN;
  try {
    if (expected) {
      const configured = new URL(expected);
      if (!['http:', 'https:'].includes(configured.protocol) || configured.origin !== expected) throw new Error("Invalid canonical origin");
      return expected;
    }
    const authority = request.headers.get("host") ?? url.host;
    const actual = new URL(`${url.protocol}//${authority}`);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(actual.hostname) || actual.host !== authority || actual.pathname !== "/" || actual.username || actual.password) throw new Error("Unconfigured host");
    return actual.origin;
  } catch { throw new PilotError(403, expected ? "VECTOR_APP_ORIGIN is not an origin such as https://vector.example.com." : "This server does not know its own address. Set VECTOR_APP_ORIGIN to the address that people open."); }
}

export function requireSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const expected = canonicalOrigin(request);
  if (!origin || origin !== expected || request.headers.get("sec-fetch-site") === "cross-site") throw new PilotError(403, `This request came from another address. Open Vector at ${expected}.`);
}

export function cookieToken(request: Request): string | undefined {
  const value = request.headers.get("cookie")?.split(";").map(part => part.trim()).find(part => part.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  return value && /^[a-zA-Z0-9_-]{43}$/.test(value) ? value : undefined;
}

export function accessToken(request: Request): string | undefined {
  const authorization = request.headers.get("authorization");
  if (authorization === null) return cookieToken(request);
  const bearer = /^Bearer (\S+)$/i.exec(authorization)?.[1];
  if (!bearer || !EXTERNAL_CREDENTIAL.test(bearer)) throw new PilotError(401, "Use a valid restricted marketplace credential.");
  return bearer;
}

/**
 * How many reverse proxies in front of the app append to X-Forwarded-For. 0 (the default) trusts no forwarding
 * header, because a client can set it freely. The shipped Caddy configuration replaces any client-supplied value
 * with the connecting address, so it is deployed with 1. Invalid values never enable trust.
 */
export function trustedProxyHops(env: Record<string, string | undefined> = process.env): number {
  const raw = env.VECTOR_TRUSTED_PROXY_HOPS?.trim();
  if (!raw) return 0;
  if (!/^[0-5]$/.test(raw)) throw new Error("VECTOR_TRUSTED_PROXY_HOPS must be an integer from 0 to 5.");
  return Number(raw);
}

/** Whether this deployment shows open tasks to people without an account. Off unless the operator says so. */
export function publicBrowsing(env: Record<string, string | undefined> = process.env) {
  const value = env.VECTOR_PUBLIC_BROWSING || "disabled";
  if (value !== "enabled" && value !== "disabled") throw new Error('VECTOR_PUBLIC_BROWSING must be "enabled" or "disabled".');
  return value === "enabled";
}

/** Who can create an account. In production people need an invitation, unless the operator says otherwise. */
export function signUpTerms(env: Record<string, string | undefined> = process.env): "open" | "invitation" {
  const value = env.VECTOR_SIGN_UP || (env.NODE_ENV === "production" ? "invitation" : "open");
  if (value !== "open" && value !== "invitation") throw new Error('VECTOR_SIGN_UP must be "open" or "invitation".');
  return value;
}

/** Expands an IPv6 address to eight hextets, for prefix grouping. */
function hextets(address: string): string[] {
  const [head, tail = ""] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = address.includes("::") ? (tail ? tail.split(":") : []) : [];
  if (right.at(-1)?.includes(".") || left.at(-1)?.includes(".")) return [];
  return [...left, ...Array(8 - left.length - right.length).fill("0"), ...right].map(part => part.toLowerCase().padStart(4, "0"));
}

/**
 * The client address as seen by the nearest trusted proxy, for abuse throttling only: never for authorization.
 * Returns null when no proxy is trusted, the header is missing or too short, or the entry is not an IP address.
 * IPv6 clients are grouped by /64, the smallest block a single subscriber usually controls.
 */
export function clientAddress(request: Request, env: Record<string, string | undefined> = process.env): string | null {
  let hops: number;
  try { hops = trustedProxyHops(env); } catch { return null; }
  if (!hops) return null;
  const entries = (request.headers.get("x-forwarded-for") ?? "").split(",").map(entry => entry.trim()).filter(Boolean);
  if (entries.length < hops) return null;
  let address = entries[entries.length - hops];
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped) address = mapped[1];
  if (isIPv4(address)) return address;
  if (!isIPv6(address)) return null;
  const parts = hextets(address);
  return parts.length === 8 ? `${parts.slice(0, 4).join(":")}::/64` : null;
}
