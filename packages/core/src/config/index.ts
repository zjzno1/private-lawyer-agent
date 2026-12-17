import { parseEnv, type Env } from "./env";

export { ConfigError, EnvSchema, parseEnv, requireLlmApiKey, type Env } from "./env";

let cached: Env | undefined;

/** 从 process.env 读取配置并缓存。进程启动时调用一次。 */
export function loadEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
