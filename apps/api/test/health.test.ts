import { ReadinessSchema } from "@pla/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { Probe } from "../src/services/readiness";

/** Health checks must not reach the chat services. */
const unused = () => {
  throw new Error("not expected");
};

function appWith(db: Probe) {
  return createApp({
    probes: { db },
    corsOrigins: ["http://localhost:3010"],
    version: "0.0.0-test",
    chat: { stream: unused },
    conversations: { list: unused, get: unused, remove: unused },
    rateLimiter: { admit: unused, removeOld: unused },
    laws: { search: unused },
  });
}

describe("GET /health", () => {
  it("returns ok without touching dependencies", async () => {
    let called = false;
    const res = await appWith(async () => {
      called = true;
      return false;
    }).request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    expect(called).toBe(false);
  });
});

describe("GET /ready", () => {
  it("returns 200 and a contract-valid body when the database is up", async () => {
    const res = await appWith(async () => true).request("/ready");
    expect(res.status).toBe(200);
    const body = ReadinessSchema.parse(await res.json());
    expect(body).toEqual({ status: "ok", checks: { db: "up" }, version: "0.0.0-test" });
  });

  it("returns 503 when the database probe reports down", async () => {
    const res = await appWith(async () => false).request("/ready");
    expect(res.status).toBe(503);
    expect(ReadinessSchema.parse(await res.json()).checks.db).toBe("down");
  });

  it("treats a throwing probe as down instead of crashing", async () => {
    const res = await appWith(async () => {
      throw new Error("boom");
    }).request("/ready");
    expect(res.status).toBe(503);
    expect(ReadinessSchema.parse(await res.json()).status).toBe("degraded");
  });
});

describe("app behaviour", () => {
  it("returns a JSON 404 for unknown routes", async () => {
    const res = await appWith(async () => true).request("/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Route not found" } });
  });

  it("allows configured CORS origins only", async () => {
    const app = appWith(async () => true);
    const allowed = await app.request("/health", { headers: { Origin: "http://localhost:3010" } });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://localhost:3010");
    const denied = await app.request("/health", { headers: { Origin: "https://evil.example" } });
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
  });
});
