import { parseEnv, type Env } from "./env";

export { ConfigError, EnvSchema, parseEnv, requireLlmApiKey, type Env } from "./env";

let cached: Env | undefined;

/** Loads and caches configuration from process.env. Call once at process startup. */
export function loadEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
