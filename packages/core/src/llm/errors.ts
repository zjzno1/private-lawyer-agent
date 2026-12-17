import { APIConnectionError, APIConnectionTimeoutError, APIError, APIUserAbortError } from "openai";

/** 统一的错误代码。业务代码只认这些代码，不关心底层用的是哪家的 SDK。 */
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

/** 只包含原样重发可能成功的错误。 */
const RETRYABLE: ReadonlySet<LLMErrorCode> = new Set(["timeout", "network", "rate_limit", "provider"]);

/** 附加信息：原始错误、HTTP 状态码、服务端要求的等待时间。 */
export interface LLMErrorOptions {
  cause?: unknown;
  status?: number;
  retryAfterMs?: number;
}

/** 所有模型调用错误的统一类型。 */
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

  /** 是否值得重试。 */
  get retryable(): boolean {
    return RETRYABLE.has(this.code);
  }
}

/** 把 HTTP 状态码转换为错误代码。 */
function codeForStatus(status: number, message: string): LLMErrorCode {
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "insufficient_balance";
  if (status === 408) return "timeout";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "provider";
  // 提示词过长时，厂商返回的也是普通的 400，只能根据文字区分。
  if (/context.{0,20}length|maximum context|too many tokens/i.test(message)) return "context_length";
  return "bad_request";
}

/** `Retry-After` 可能是秒数，也可能是 HTTP 日期。 */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

/** 把 SDK 和网络错误转换为 `LLMError`，这样调用方不依赖厂商的 SDK。 */
export function toLLMError(err: unknown): LLMError {
  if (err instanceof LLMError) return err;
  if (err instanceof APIUserAbortError) return new LLMError("aborted", "LLM request aborted", { cause: err });
  // 顺序不能变：超时错误是连接错误的子类。
  if (err instanceof APIConnectionTimeoutError) return new LLMError("timeout", "LLM request timed out", { cause: err });
  if (err instanceof APIConnectionError) return new LLMError("network", "Cannot reach the LLM endpoint", { cause: err });
  if (err instanceof APIError) {
    const status = typeof err.status === "number" ? err.status : undefined;
    // 已经开始的流中出现的错误事件，没有 HTTP 状态码。
    if (status === undefined) return new LLMError("provider", "LLM stream reported an error", { cause: err });
    return new LLMError(codeForStatus(status, err.message), `LLM request failed with HTTP ${status}`, {
      cause: err,
      status,
      retryAfterMs: parseRetryAfter(err.headers?.get("retry-after")),
    });
  }
  // 读取响应时抛出的其他错误都是连接中断（例如 undici 的 "terminated"）。
  return new LLMError("network", "LLM connection failed", { cause: err });
}
