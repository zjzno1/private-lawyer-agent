import { IndexNotReadyError, type Evidence, type Retriever, type SearchRequest } from "@pla/core/retrieval";
import { LawSearchResultSchema } from "@pla/shared";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createLawService } from "../src/services/laws";

const unused = () => {
  throw new Error("not expected");
};

const OLD: Evidence = {
  id: "contract-law-1999:114",
  lawId: "contract-law",
  lawTitle: "中华人民共和国合同法",
  lawShortTitle: "合同法",
  lawType: "law",
  versionId: "contract-law-1999",
  documentNumber: "主席令第十五号",
  effectiveFrom: "1999-10-01",
  effectiveTo: "2021-01-01",
  sourceUrl: "https://example.test",
  number: 114,
  path: ["总则", "第七章 违约责任"],
  text: "约定的违约金过分高于造成的损失的，当事人可以请求人民法院或者仲裁机构予以适当减少。",
  inForce: false,
  match: { cited: true },
};

function setup(search: (r: SearchRequest) => Promise<{ evidence: Evidence[]; degraded: boolean }>, perMinute = 30) {
  const retriever: Retriever = { search: vi.fn(search) };
  const app = createApp({
    probes: { db: async () => true },
    corsOrigins: [],
    version: "0.0.0-test",
    chat: { stream: unused },
    conversations: { list: unused, get: unused, remove: unused },
    rateLimiter: { admit: unused, removeOld: unused },
    laws: createLawService(retriever, () => "2026-12-15", { perMinute }),
  });
  const get = (query: string) => app.request(`/api/v1/laws/search?${query}`);
  return { retriever, get };
}

describe("GET /api/v1/laws/search", () => {
  it("returns articles as of today without a visitor token", async () => {
    const { get, retriever } = setup(async () => ({ evidence: [OLD], degraded: false }));
    const res = await get(`q=${encodeURIComponent("合同法第114条")}`);
    expect(res.status).toBe(200);
    const body = LawSearchResultSchema.parse(await res.json());
    expect(body).toMatchObject({ asOf: "2026-12-15", degraded: false, articles: [{ label: "合同法第一百一十四条", inForce: false, cited: true }] });
    expect(retriever.search).toHaveBeenCalledWith({ query: "合同法第114条", asOf: "2026-12-15", limit: 10 });
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=300");
  });

  it("searches the law of the given day", async () => {
    const { get, retriever } = setup(async () => ({ evidence: [{ ...OLD, inForce: true }], degraded: true }));
    const body = LawSearchResultSchema.parse(await (await get("q=违约金&asOf=2019-06-01")).json());
    expect(body).toMatchObject({ asOf: "2019-06-01", degraded: true, articles: [{ inForce: true }] });
    expect(retriever.search).toHaveBeenCalledWith(expect.objectContaining({ asOf: "2019-06-01" }));
  });

  it("rejects an empty or too long query and a day that does not exist", async () => {
    const { get, retriever } = setup(async () => ({ evidence: [], degraded: false }));
    for (const query of ["q=", "q=%20%20", `q=${"定".repeat(101)}`, "q=定金&asOf=2026-02-30", "q=定金&asOf=20260101"]) {
      expect((await get(query)).status).toBe(400);
    }
    expect(retriever.search).not.toHaveBeenCalled();
  });

  it("limits searches per address", async () => {
    const { get } = setup(async () => ({ evidence: [], degraded: false }), 2);
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await get("q=定金")).status);
    expect(statuses).toEqual([200, 200, 429]);
  });

  it("says so while the index is being rebuilt", async () => {
    const { get } = setup(async () => {
      throw new IndexNotReadyError("3 articles not indexed");
    });
    const res = await get("q=定金");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: { code: "search_unavailable", message: "法条索引正在更新，请稍后再试。" } });
  });
});

describe("createLawService", () => {
  it("starts a new window after a minute", async () => {
    let now = 0;
    const laws = createLawService({ search: async () => ({ evidence: [], degraded: false }) }, () => "2026-12-15", { perMinute: 1, clock: () => now });
    expect((await laws.search("a", { q: "定金" })).ok).toBe(true);
    expect((await laws.search("a", { q: "定金" })).ok).toBe(false);
    expect((await laws.search("b", { q: "定金" })).ok).toBe(true);
    now = 60_000;
    expect((await laws.search("a", { q: "定金" })).ok).toBe(true);
  });
});
