/** An error with an HTTP status and a message safe to show the caller. Shared by every API surface. */
export class PilotError extends Error {
  readonly status: number;
  readonly fields?: Record<string, string>;
  readonly retryAfter?: number;
  /** Stable machine-readable reason (kebab-case). When absent, APIs derive one from the status; see `errorCode`. */
  readonly code?: string;

  constructor(status: number, message: string, fields?: Record<string, string>, retryAfter?: number, code?: string) {
    super(message);
    this.name = "PilotError";
    this.status = status;
    this.fields = fields;
    this.retryAfter = retryAfter;
    this.code = code;
  }
}

const STATUS_CODES: Record<number, string> = {
  400: "invalid-request", 401: "unauthenticated", 403: "forbidden", 404: "not-found", 405: "method-not-allowed", 409: "conflict",
  410: "gone", 413: "payload-too-large", 415: "unsupported-media-type", 422: "unprocessable", 429: "rate-limited", 500: "internal-error",
  502: "upstream-error", 503: "unavailable",
};

/** The error's own code, or a generic one for its HTTP status. Clients branch on this, never on message text. */
export function errorCode(error: PilotError) {
  return error.code ?? STATUS_CODES[error.status] ?? `http-${error.status}`;
}

export const storageRetry = () => new PilotError(503, "File storage did not complete the request. Retry it.", undefined, 2, "storage-unavailable");

export function unavailable(): PilotError {
  return new PilotError(503, "Vector could not read or save its records. Try again in a moment.");
}
