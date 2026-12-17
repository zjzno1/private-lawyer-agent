import { z } from "zod";

/** Treats empty strings (common in .env files) as "not set". */
const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === "" ? undefined : v))
  .optional();

const boolFromEnv = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

/**
 * Every environment variable the backend reads, validated once at startup.
 * Defaults are development-friendly; production must set secrets explicitly.
 */
export const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),

  API_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  CORS_ORIGINS: z
    .string()
    .default("http://localhost:3010")
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),

  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),

  // "deepseek" sends DeepSeek's thinking parameters; use "openai-compatible" for any other endpoint.
  LLM_VENDOR: z.enum(["deepseek", "openai-compatible"]).default("deepseek"),
  LLM_BASE_URL: z.url().default("https://api.deepseek.com"),
  // Optional: without it the API answers only visitors who bring their own key. Command-line tools require
  // it (see requireLlmApiKey).
  LLM_API_KEY: optionalString,
  LLM_MODEL: z.string().min(1).default("deepseek-flash"),
  LLM_FAST_MODEL: z.string().min(1).default("deepseek-flash"),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  LLM_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),

  EMBEDDING_BASE_URL: z.url().default("http://localhost:11434/v1"),
  // Only for hosted embedding services; Ollama needs none.
  EMBEDDING_API_KEY: optionalString,
  EMBEDDING_MODEL: z.string().min(1).default("bge-m3"),
  EMBEDDING_DIMENSION: z.coerce.number().int().positive().default(1024),

  RERANK_ENABLED: boolFromEnv.default(true),
  RERANK_MODEL: z.string().min(1).default("Xenova/bge-reranker-base"),

  AGENT_MAX_STEPS: z.coerce.number().int().positive().default(24),
  AGENT_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  AGENT_MAX_RUN_SECONDS: z.coerce.number().int().positive().default(180),

  // Conversations hold personal facts, so they are deleted after this many days without a new question.
  CONVERSATION_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),

  // Logged-in browsers stay logged in for this many days without use.
  SESSION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  // The session cookie is Secure (HTTPS only; browsers also accept it on http://localhost). Turn off only for
  // a plain-HTTP setup on another host, e.g. a LAN address, where logging in would otherwise silently fail.
  AUTH_COOKIE_SECURE: boolFromEnv.default(true),

  // Every question costs money, and without accounts the IP address is the only thing a visitor cannot
  // change freely. The daily total caps the bill even if many addresses are used.
  RATE_LIMIT_IP_PER_HOUR: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_IP_PER_DAY: z.coerce.number().int().positive().default(100),
  RATE_LIMIT_DAILY_TOTAL: z.coerce.number().int().positive().default(1000),
  // Header holding the visitor's address when a proxy is in front, e.g. cf-connecting-ip. Set it only if the
  // API cannot be reached without the proxy: otherwise anybody can send the header and pick their own address.
  CLIENT_IP_HEADER: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.union([z.literal("").transform(() => undefined), z.string().regex(/^[a-z0-9-]+$/, "must be a header name")]))
    .optional(),
});

export type Env = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

/**
 * Parses an env-like record. Pure function so it can be tested without touching process.env.
 * Throws a single ConfigError listing every invalid variable, instead of failing one at a time.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new ConfigError(`Invalid environment configuration:\n${lines.join("\n")}`);
  }
  return result.data;
}

export function requireLlmApiKey(env: Env): string {
  if (!env.LLM_API_KEY) {
    throw new ConfigError("LLM_API_KEY is not set. Add it to .env (see .env.example).");
  }
  return env.LLM_API_KEY;
}
