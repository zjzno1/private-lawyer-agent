import { setTimeout as sleep } from "node:timers/promises";
import { LLMError } from "./errors";

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8_000;
/** 如果厂商要求等待更久，就立即失败，不让用户一直等。 */
const MAX_RETRY_AFTER_MS = 20_000;

/** 指数退避加完全随机抖动，避免同时失败的客户端又同时重试。 */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  return random() * Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt);
}

/** 等待后进行下一次尝试；不应重试的错误直接抛出。`attempt` 是刚刚失败的那次尝试的序号，从 0 开始。 */
export async function waitBeforeRetry(
  err: LLMError,
  attempt: number,
  maxRetries: number,
  signal?: AbortSignal,
): Promise<void> {
  if (!err.retryable || attempt >= maxRetries) throw err;
  if (err.retryAfterMs !== undefined && err.retryAfterMs > MAX_RETRY_AFTER_MS) throw err;
  // 优先采用厂商指定的等待时间。等待期间也可以取消。
  try {
    await sleep(err.retryAfterMs ?? backoffMs(attempt), undefined, { signal });
  } catch (cause) {
    throw new LLMError("aborted", "LLM request aborted", { cause });
  }
}
