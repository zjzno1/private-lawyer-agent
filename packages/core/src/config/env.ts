import { z } from "zod";

/** 把空字符串（.env 文件中很常见）当作“没有设置”。 */
const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === "" ? undefined : v))
  .optional();

// 不能用 z.coerce.boolean()：它会把字符串 "false" 也转成 true。
const boolFromEnv = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

/** 后端读取的全部环境变量，启动时统一校验一次。默认值适合开发环境；生产环境必须明确设置密钥。 */
export const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),

  API_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  // 允许跨域访问的网页地址，用逗号分隔。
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

  // "deepseek" 会发送 DeepSeek 的思考参数；其他接口请用 "openai-compatible"。
  LLM_VENDOR: z.enum(["deepseek", "openai-compatible"]).default("deepseek"),
  LLM_BASE_URL: z.url().default("https://api.deepseek.com"),
  // 可选：没有它时，API 只回答自带密钥的访客；命令行工具则必须有（见 requireLlmApiKey）。
  LLM_API_KEY: optionalString,
  LLM_MODEL: z.string().min(1).default("deepseek-flash"),
  LLM_FAST_MODEL: z.string().min(1).default("deepseek-flash"),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  LLM_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),

  // 向量模型，默认使用本机的 Ollama。
  EMBEDDING_BASE_URL: z.url().default("http://localhost:11434/v1"),
  // 只有托管的向量服务需要；Ollama 不需要。
  EMBEDDING_API_KEY: optionalString,
  EMBEDDING_MODEL: z.string().min(1).default("bge-m3"),
  EMBEDDING_DIMENSION: z.coerce.number().int().positive().default(1024),

  RERANK_ENABLED: boolFromEnv.default(true),
  RERANK_MODEL: z.string().min(1).default("Xenova/bge-reranker-base"),

  // Agent 的限制：总步数、草稿重写次数、总时长。
  AGENT_MAX_STEPS: z.coerce.number().int().positive().default(24),
  AGENT_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  AGENT_MAX_RUN_SECONDS: z.coerce.number().int().positive().default(180),

  // 对话包含个人信息，所以超过这些天没有新问题就会删除。
  CONVERSATION_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),

  // 登录后的浏览器，连续这么多天不使用才会退出登录。
  SESSION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  // 会话 cookie 带 Secure 标记（只通过 HTTPS 发送；浏览器在 http://localhost 上也接受）。
  // 只有在其他主机上使用纯 HTTP（例如局域网地址）时才关闭，否则登录会悄无声息地失败。
  AUTH_COOKIE_SECURE: boolFromEnv.default(true),

  // 每个问题都要花钱，而没有账号时，IP 地址是访客唯一不能随意更换的东西。即使有人使用大量地址，
  // 每日总量也能限制住账单。
  RATE_LIMIT_IP_PER_HOUR: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_IP_PER_DAY: z.coerce.number().int().positive().default(100),
  RATE_LIMIT_DAILY_TOTAL: z.coerce.number().int().positive().default(1000),
  // 前面有代理时，存放访客地址的请求头，例如 cf-connecting-ip。只有在绕过代理就无法访问 API 时才能设置，
  // 否则任何人都可以发送这个请求头，伪造自己的地址。
  CLIENT_IP_HEADER: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.union([z.literal("").transform(() => undefined), z.string().regex(/^[a-z0-9-]+$/, "must be a header name")]))
    .optional(),
});

export type Env = z.infer<typeof EnvSchema>;

/** 配置有误时抛出，与其他运行时错误区分开。 */
export class ConfigError extends Error {
  override name = "ConfigError";
}

/**
 * 解析环境变量记录。这是纯函数，测试时不用改动 process.env。有多个变量不合法时，一次性全部列出，
 * 而不是改一个报一个。
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new ConfigError(`Invalid environment configuration:\n${lines.join("\n")}`);
  }
  return result.data;
}

/** 取出模型密钥；没有设置时给出明确的提示。 */
export function requireLlmApiKey(env: Env): string {
  if (!env.LLM_API_KEY) {
    throw new ConfigError("LLM_API_KEY is not set. Add it to .env (see .env.example).");
  }
  return env.LLM_API_KEY;
}
