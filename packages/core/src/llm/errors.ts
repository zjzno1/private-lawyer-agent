import { APIConnectionError, APIConnectionTimeoutError, APIError, APIUserAbortError } from "openai";

export type LLMErrorCode =
  | "aborted"
  | "timeout"
  | "network"
  | "rate_limit"
  | "provider"
  | "auth"
  | "insufficient_balance"
  | "context_length"
  | "bad_request"
  | "output_truncated"
  | "schema_violation";

/** Only failures that may succeed when the identical request is sent again. */
const RETRYABLE: ReadonlySet<LLMErrorCode> = new Set(["timeout", "network", "rate_limit", "provider"]);

export interface LLMErrorOptions {
  cause?: unknown;
  status?: number;
  retryAfterMs?: number;
}

export class LLMError extends Error {
  override name = "LLMError";
  readonly code: LLMErrorCode;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(code: LLMErrorCode, message: string, options: LLMErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.code = code;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.code);
  }
}

function codeForStatus(status: number, message: string): LLMErrorCode {
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "insufficient_balance";
  if (status === 408) return "timeout";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "provider";
  // Vendors report an oversized prompt as a plain 400; only the wording tells it apart.
  if (/context.{0,20}length|maximum context|too many tokens/i.test(message)) return "context_length";
  return "bad_request";
}

/** `Retry-After` is either a number of seconds or an HTTP date. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

/** Maps SDK and transport errors to `LLMError`, so callers never depend on the vendor SDK. */
export function toLLMError(err: unknown): LLMError {
  if (err instanceof LLMError) return err;
  if (err instanceof APIUserAbortError) return new LLMError("aborted", "LLM request aborted", { cause: err });
  // Order matters: the timeout error is a subclass of the connection error.
  if (err instanceof APIConnectionTimeoutError) return new LLMError("timeout", "LLM request timed out", { cause: err });
  if (err instanceof APIConnectionError) return new LLMError("network", "Cannot reach the LLM endpoint", { cause: err });
  if (err instanceof APIError) {
    const status = typeof err.status === "number" ? err.status : undefined;
    // An error event inside an already started stream carries no HTTP status.
    if (status === undefined) return new LLMError("provider", "LLM stream reported an error", { cause: err });
    return new LLMError(codeForStatus(status, err.message), `LLM request failed with HTTP ${status}`, {
      cause: err,
      status,
      retryAfterMs: parseRetryAfter(err.headers?.get("retry-after")),
    });
  }
  // Anything else thrown while reading the response is a broken connection (e.g. undici "terminated").
  return new LLMError("network", "LLM connection failed", { cause: err });
}
