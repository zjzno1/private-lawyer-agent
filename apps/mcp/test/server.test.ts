import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { IndexNotReadyError, type Evidence, type Retriever, type SearchRequest } from "@pla/core/retrieval";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLegalServer } from "../src/server";

const TEXT = "定金的数额由当事人约定；但是，不得超过主合同标的额的百分之二十。";
const DEPOSIT: Evidence = {
  id: "civil-code-2020:586",
  lawId: "civil-code",
  lawTitle: "中华人民共和国民法典",
  lawShortTitle: "民法典",
  lawType: "law",
  versionId: "civil-code-2020",
  documentNumber: "主席令第四十五号",
  effectiveFrom: "2021-01-01",
  effectiveTo: null,
  sourceUrl: "https://example.test",
  number: 586,
  path: ["第三编 合同"],
  text: TEXT,
  inForce: true,
  match: { cited: true },
};

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  vi.restoreAllMocks();
});

/** A real MCP client talking to the server over an in-memory pipe, as a host application would. */
async function connect(search: (r: SearchRequest) => Promise<{ evidence: Evidence[]; degraded: boolean }>) {
  const retriever: Retriever = { search: vi.fn(search) };
  const server = createLegalServer({ retriever, today: () => "2026-12-15", version: "0.0.0-test" });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  close = async () => {
    await client.close();
    await server.close();
  };
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    return { isError: result.isError === true, text, json: () => JSON.parse(text) as Record<string, unknown> };
  };
  return { client, retriever, call };
}

describe("MCP server", () => {
  it("lists three read-only tools with their parameters", async () => {
    const { client } = await connect(async () => ({ evidence: [], degraded: false }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["search_laws", "get_article", "verify_quote"]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    expect(tools[0]!.inputSchema.required).toEqual(["query"]);
  });

  it("searches as of the given day, or today", async () => {
    const { call, retriever } = await connect(async () => ({ evidence: [DEPOSIT], degraded: false }));
    const found = (await call("search_laws", { query: "定金 上限", as_of: "2019-06-01", limit: 3 })).json();
    expect(retriever.search).toHaveBeenCalledWith({ query: "定金 上限", asOf: "2019-06-01", limit: 3 });
    expect(found).toMatchObject({ as_of: "2019-06-01", articles: [{ label: "民法典第五百八十六条", text: TEXT, inForce: true }] });
    await call("search_laws", { query: "定金" });
    expect(retriever.search).toHaveBeenLastCalledWith({ query: "定金", asOf: "2026-12-15", limit: 5 });
  });

  it("warns when only keyword search was available", async () => {
    const { call } = await connect(async () => ({ evidence: [], degraded: true }));
    expect((await call("search_laws", { query: "定金" })).json().warning).toContain("keyword");
  });

  it("gets one article and says plainly when there is none", async () => {
    const { call } = await connect(async ({ query }) => ({ evidence: query.includes("586") ? [DEPOSIT] : [], degraded: false }));
    expect((await call("get_article", { citation: "民法典第586条" })).json()).toMatchObject({ found: true, article: { number: 586 } });
    expect((await call("get_article", { citation: "民法典第9999条" })).json()).toMatchObject({ found: false });
  });

  it("verifies a quote word for word", async () => {
    const { call } = await connect(async () => ({ evidence: [DEPOSIT], degraded: false }));
    const ok = (await call("verify_quote", { citation: "民法典第586条", quote: "不得超过主合同标的额的百分之二十" })).json();
    const bad = (await call("verify_quote", { citation: "民法典第586条", quote: "不得超过主合同标的额的百分之三十" })).json();
    expect([ok.verdict, bad.verdict]).toEqual(["exact", "altered"]);
  });

  it("rejects bad arguments before searching", async () => {
    const { call, retriever } = await connect(async () => ({ evidence: [], degraded: false }));
    for (const args of [{ query: "" }, { query: "定金", as_of: "2026-13-45" }, { query: "定金", limit: 50 }, { query: "x".repeat(201) }]) {
      expect((await call("search_laws", args)).isError).toBe(true);
    }
    expect(retriever.search).not.toHaveBeenCalled();
  });

  it("reports a failed search without internal details", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { call } = await connect(async () => {
      throw new IndexNotReadyError("12 articles not indexed");
    });
    const result = await call("search_laws", { query: "定金" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("not ready");
    expect(result.text).not.toContain("12 articles");
  });
});

describe("MCP server dates and logs", () => {
  it("rejects a day that does not exist instead of rolling it over", async () => {
    const { call, retriever } = await connect(async () => ({ evidence: [], degraded: false }));
    expect((await call("search_laws", { query: "定金", as_of: "2026-02-30" })).isError).toBe(true);
    expect(retriever.search).not.toHaveBeenCalled();
  });

  it("keeps the search words out of the log when a query fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { call } = await connect(async () => {
      const err = Object.assign(new Error("Failed query: select … params: 定金上限"), { query: "select …", params: ["定金上限"] });
      throw Object.assign(err, { cause: Object.assign(new Error("invalid input syntax"), { code: "22007" }) });
    });
    await call("search_laws", { query: "定金上限" });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("定金上限");
  });
});
