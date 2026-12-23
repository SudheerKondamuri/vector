export type ErrorDetails = { retryAfter?: number; fields?: Record<string, string> };

/** A failure with a stable code for the caller. Exit codes are listed at the end of `vector --help`. */
export class CliError extends Error {
  readonly code: string;
  readonly exitCode: number;
  readonly details: ErrorDetails;
  constructor(code: string, message: string, exitCode = 2, details: ErrorDetails = {}) { super(message); this.code = code; this.exitCode = exitCode; this.details = details; }
}
