import { describe, expect, it } from "vitest";
import { ConfigError, parseEnv, requireLlmApiKey } from "../src/config/env";

const minimal = { DATABASE_URL: "postgres://pla:pla_dev@localhost:5433/pla" };

describe("parseEnv", () => {
  it("applies development defaults when only DATABASE_URL is set", () => {
    const env = parseEnv(minimal);
    expect(env.NODE_ENV).toBe("development");
    expect(env.API_PORT).toBe(8787);
    expect(env.LLM_BASE_URL).toBe("https://api.deepseek.com");
    expect(env.LLM_MODEL).toBe("deepseek-flash");
    expect(env.EMBEDDING_DIMENSION).toBe(1024);
    expect(env.RERANK_ENABLED).toBe(true);
    expect(env.CORS_ORIGINS).toEqual(["http://localhost:3010"]);
    expect(env.LLM_API_KEY).toBeUndefined();
  });

  it("coerces numeric and boolean strings", () => {
    const env = parseEnv({ ...minimal, API_PORT: "9000", RERANK_ENABLED: "false", AGENT_MAX_STEPS: "10" });
    expect(env.API_PORT).toBe(9000);
    expect(env.RERANK_ENABLED).toBe(false);
    expect(env.AGENT_MAX_STEPS).toBe(10);
  });

  it("accepts both postgres:// and postgresql:// URLs", () => {
    expect(() => parseEnv({ DATABASE_URL: "postgresql://u:p@h:5432/d" })).not.toThrow();
  });

  it("splits and trims CORS_ORIGINS, dropping empty entries", () => {
    const env = parseEnv({ ...minimal, CORS_ORIGINS: " https://a.example , ,https://b.example " });
    expect(env.CORS_ORIGINS).toEqual(["https://a.example", "https://b.example"]);
  });

  it("treats an empty LLM_API_KEY as unset", () => {
    expect(parseEnv({ ...minimal, LLM_API_KEY: "  " }).LLM_API_KEY).toBeUndefined();
  });

  it("reads the client address header as a lower-case name, and treats an empty one as unset", () => {
    expect(parseEnv({ ...minimal, CLIENT_IP_HEADER: " CF-Connecting-IP " }).CLIENT_IP_HEADER).toBe("cf-connecting-ip");
    expect(parseEnv({ ...minimal, CLIENT_IP_HEADER: "  " }).CLIENT_IP_HEADER).toBeUndefined();
    expect(parseEnv(minimal).CLIENT_IP_HEADER).toBeUndefined();
    expect(() => parseEnv({ ...minimal, CLIENT_IP_HEADER: "x forwarded for" })).toThrow(/CLIENT_IP_HEADER/);
  });

  it("rejects rate limits that would block every question", () => {
    expect(parseEnv(minimal)).toMatchObject({ RATE_LIMIT_IP_PER_HOUR: 20, RATE_LIMIT_IP_PER_DAY: 100, RATE_LIMIT_DAILY_TOTAL: 1000 });
    expect(() => parseEnv({ ...minimal, RATE_LIMIT_DAILY_TOTAL: "0" })).toThrow(/RATE_LIMIT_DAILY_TOTAL/);
  });

  it("fails fast when DATABASE_URL is missing", () => {
    expect(() => parseEnv({})).toThrow(ConfigError);
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });

  it("rejects a non-postgres database URL", () => {
    expect(() => parseEnv({ DATABASE_URL: "mysql://u:p@h/d" })).toThrow(/DATABASE_URL/);
  });

  it("reports every invalid variable at once", () => {
    try {
      parseEnv({ DATABASE_URL: "not-a-url", API_PORT: "70000", RERANK_ENABLED: "yes" });
      expect.unreachable();
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toMatch(/DATABASE_URL/);
      expect(message).toMatch(/API_PORT/);
      expect(message).toMatch(/RERANK_ENABLED/);
    }
  });
});

describe("requireLlmApiKey", () => {
  it("returns the key when set", () => {
    expect(requireLlmApiKey(parseEnv({ ...minimal, LLM_API_KEY: "sk-test" }))).toBe("sk-test");
  });

  it("throws a ConfigError with guidance when missing", () => {
    expect(() => requireLlmApiKey(parseEnv(minimal))).toThrow(/LLM_API_KEY/);
  });
});
