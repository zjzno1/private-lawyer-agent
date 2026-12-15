import { defineConfig, devices } from "@playwright/test";
import { execSync } from "node:child_process";

/**
 * Browser tests against the real API, with a fake model (e2e/fake-llm.ts) and no embedding service, so they
 * cost nothing and give the same answers every time. They run on a copy of the local database ("<name>_e2e",
 * statutes and index included), so test conversations and runs never mix with real ones. Needs the local
 * database with the statutes imported and indexed. Ports differ from `pnpm dev`.
 */
const PORTS = { web: 3020, api: 8797, llm: 3199 };
const fake = `http://127.0.0.1:${PORTS.llm}/v1`;

// Worked out once; the test workers load this file again and inherit the variable.
process.env.E2E_DATABASE_URL ??= execSync("pnpm --silent --filter @pla/db copy-for-tests", {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
})
  .trim()
  .split("\n")
  .at(-1);

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORTS.web}`,
    trace: "retain-on-failure",
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] }, testMatch: /laws\.spec\.ts/ },
  ],
  webServer: [
    {
      command: "pnpm exec tsx e2e/fake-llm.ts",
      url: `http://127.0.0.1:${PORTS.llm}/health`,
      env: { FAKE_LLM_PORT: String(PORTS.llm) },
      reuseExistingServer: false,
    },
    {
      command: "pnpm --filter @pla/api start",
      url: `http://127.0.0.1:${PORTS.api}/health`,
      env: {
        API_PORT: String(PORTS.api),
        DATABASE_URL: process.env.E2E_DATABASE_URL!,
        // Set here, these win over .env: the real model and its key are never used.
        LLM_VENDOR: "openai-compatible",
        LLM_BASE_URL: fake,
        LLM_API_KEY: "e2e-fake-key",
        // A model name of its own gives these runs their own agent version and no cost in `pnpm report:runs`.
        LLM_MODEL: "e2e-fake",
        LLM_FAST_MODEL: "e2e-fake",
        LLM_MAX_RETRIES: "0",
        EMBEDDING_BASE_URL: fake,
        CORS_ORIGINS: `http://localhost:${PORTS.web}`,
        RATE_LIMIT_IP_PER_HOUR: "1000",
        RATE_LIMIT_IP_PER_DAY: "1000",
        RATE_LIMIT_DAILY_TOTAL: "1000",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm exec next dev --port ${PORTS.web}`,
      url: `http://localhost:${PORTS.web}`,
      // "localhost", like the page: 127.0.0.1 would be another site, and the login cookie (SameSite=Lax)
      // would not be sent to it.
      env: { NEXT_PUBLIC_API_BASE_URL: `http://localhost:${PORTS.api}` },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
