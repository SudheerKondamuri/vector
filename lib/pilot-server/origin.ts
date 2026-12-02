import { PilotError } from "./errors.ts";

export function requireSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  // Next may normalize request.url to localhost. Host retains the browser's real authority.
  // A deployed reverse proxy must explicitly configure its canonical origin, not rely on forwarded headers.
  let expectedOrigin = process.env.VECTOR_APP_ORIGIN;
  try {
    if (expectedOrigin) {
      const configured = new URL(expectedOrigin);
      if (!['http:', 'https:'].includes(configured.protocol) || configured.origin !== expectedOrigin) throw new Error("Invalid canonical origin");
    } else {
      const authority = request.headers.get("host") ?? url.host;
      const actual = new URL(`${url.protocol}//${authority}`);
      if (!["localhost", "127.0.0.1", "[::1]"].includes(actual.hostname) || actual.host !== authority || actual.pathname !== "/" || actual.username || actual.password) throw new Error("Unconfigured host");
      expectedOrigin = actual.origin;
    }
  } catch { throw new PilotError(403, "This host is not configured for the private pilot application."); }
  if (!origin || origin !== expectedOrigin || request.headers.get("sec-fetch-site") === "cross-site") throw new PilotError(403, "Mutations require a same-origin request.");
}
