import { setTimeout as sleep } from "node:timers/promises";
import { LLMError } from "./errors";

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8_000;
/** If the vendor asks for a longer wait, fail now rather than keep the user waiting. */
const MAX_RETRY_AFTER_MS = 20_000;

/** Exponential backoff with full jitter, so clients that failed together do not retry together. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  return random() * Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt);
}

/**
 * Waits before the next attempt, or rethrows when the error must not be retried.
 * `attempt` is the zero-based index of the attempt that just failed.
 */
export async function waitBeforeRetry(
  err: LLMError,
  attempt: number,
  maxRetries: number,
  signal?: AbortSignal,
): Promise<void> {
  if (!err.retryable || attempt >= maxRetries) throw err;
  if (err.retryAfterMs !== undefined && err.retryAfterMs > MAX_RETRY_AFTER_MS) throw err;
  try {
    await sleep(err.retryAfterMs ?? backoffMs(attempt), undefined, { signal });
  } catch (cause) {
    throw new LLMError("aborted", "LLM request aborted", { cause });
  }
}
