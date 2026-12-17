import { describe, expect, it, vi } from "vitest";
import {
  createEmbedder,
  createRetriever,
  findCitations,
  IndexNotReadyError,
  reciprocalRankFusion,
  tokenize,
  type ArticleStore,
  type LawName,
  type StoredArticle,
} from "../src/retrieval/index";

const LAWS: LawName[] = [
  { id: "civil-code", title: "中华人民共和国民法典", shortTitle: "民法典", aliases: [] },
  { id: "contract-law", title: "中华人民共和国合同法", shortTitle: "合同法", aliases: [] },
  { id: "spc-contract", title: "最高人民法院关于……的解释", shortTitle: "民法典合同编通则解释", aliases: ["合同编通则解释"] },
];

describe("findCitations", () => {
  const cite = (query: string) => findCitations(query, LAWS).map((c) => `${c.lawId}:${c.number}`);

  it.each([
    ["民法典第585条怎么规定", ["civil-code:585"]],
    ["民法典585条", ["civil-code:585"]],
    ["《中华人民共和国民法典》第五百八十五条第二款", ["civil-code:585"]],
    ["《民法典》第五百六十三条和第五百六十六条", ["civil-code:563", "civil-code:566"]],
    ["合同法第九十三条第二款、第九十四条第四项", ["contract-law:93", "contract-law:94"]],
    ["民法典第563条，以及合同法第94条", ["civil-code:563", "contract-law:94"]],
    ["民法典合同编通则解释第65条", ["spc-contract:65"]],
    ["民法典第585条、民法典第585条", ["civil-code:585"]],
  ])("%s", (query, expected) => {
    expect(cite(query)).toEqual(expected);
  });

  it.each([
    "第五百八十五条是什么", // no law name
    "劳动合同法第19条", // a different law whose name ends in 合同法
    "《劳动合同法》第19条",
    "合同法解释（二）第24条",
    "民法典第十条之一",
    "民法典规定违约金怎么算",
  ])("ignores %s", (query) => {
    expect(cite(query)).toEqual([]);
  });

  describe("with laws whose names contain 合同法", () => {
    const more: LawName[] = [
      ...LAWS,
      { id: "spc-contract-law-2", title: "最高人民法院关于适用《中华人民共和国合同法》若干问题的解释（二）", shortTitle: "合同法解释（二）", aliases: ["合同法解释二", "合同法司法解释二"] },
      { id: "technology-contract-law", title: "中华人民共和国技术合同法", shortTitle: "技术合同法", aliases: [] },
      { id: "spc-construction-contract", title: "最高人民法院关于审理建设工程施工合同纠纷案件适用法律问题的解释（一）", shortTitle: "建设工程施工合同解释（一）", aliases: ["建工解释一"] },
    ];
    const citeMore = (query: string) => findCitations(query, more).map((c) => `${c.lawId}:${c.number}`);

    it.each([
      ["合同法解释（二）第二十条", ["spc-contract-law-2:20"]],
      ["合同法司法解释二第21条", ["spc-contract-law-2:21"]],
      ["《技术合同法》第四十三条", ["technology-contract-law:43"]],
      ["合同法第94条和合同法解释二第24条", ["contract-law:94", "spc-contract-law-2:24"]],
      ["技术合同法第43条与合同法第354条", ["technology-contract-law:43", "contract-law:354"]],
      ["建设工程施工合同解释（一）第一条", ["spc-construction-contract:1"]],
      ["建工解释一第24条", ["spc-construction-contract:24"]],
    ])("%s", (query, expected) => {
      expect(citeMore(query)).toEqual(expected);
    });

    it("still ignores a law that is not loaded", () => {
      expect(citeMore("劳动合同法第19条")).toEqual([]);
    });
  });
});

describe("reciprocalRankFusion", () => {
  it("adds 1/(k+rank) across lists and keeps each rank", () => {
    const [first, ...rest] = reciprocalRankFusion([["a", "b"], ["b", "c"]]);
    expect(first).toEqual({ id: "b", score: 1 / 62 + 1 / 61, ranks: [2, 1] });
    expect(rest.map((r) => r.id)).toEqual(["a", "c"]);
  });

  it("counts a repeated id once, breaks ties by id, and handles empty lists", () => {
    expect(reciprocalRankFusion([["x", "x"]])).toEqual([{ id: "x", score: 1 / 61, ranks: [1] }]);
    expect(reciprocalRankFusion([["b"], ["a"]]).map((r) => r.id)).toEqual(["a", "b"]);
    expect(reciprocalRankFusion([[], []])).toEqual([]);
  });
});

describe("tokenize", () => {
  it("keeps legal terms whole, adds the words inside them and drops punctuation", () => {
    expect(tokenize("连带责任保证，LPR")).toEqual(expect.arrayContaining(["连带", "责任", "保证", "连带责任保证", "lpr"]));
    expect(tokenize("交付定金。")).toContain("定金");
    expect(tokenize("，。？ ")).toEqual([]);
  });
});

describe("createEmbedder", () => {
  const respond = (vectors: number[][]) =>
    Response.json({ data: vectors.map((embedding, index) => ({ index, embedding })).reverse(), model: "m", usage: {} });
  const create = (fetch: typeof globalThis.fetch, maxRetries = 0) =>
    createEmbedder({ baseURL: "http://embed.test/v1", model: "m", dimension: 2, maxRetries, fetch });

  it("sends the key of a hosted service", async () => {
    const sent: (string | null)[] = [];
    const embedder = createEmbedder({
      baseURL: "http://embed.test/v1",
      apiKey: "secret",
      model: "m",
      dimension: 2,
      fetch: async (_url, init) => {
        sent.push(new Headers(init?.headers).get("Authorization"));
        return respond([[3, 4]]);
      },
    });
    await embedder.embed(["1"]);
    expect(sent).toEqual(["Bearer secret"]);
  });

  it("splits into batches, restores the order and normalizes", async () => {
    const sizes: number[] = [];
    const embedder = create(async (_url, init) => {
      const { input } = JSON.parse(String(init?.body)) as { input: string[] };
      sizes.push(input.length);
      return respond(input.map((text) => [Number(text) * 3, Number(text) * 4]));
    });
    const vectors = await embedder.embed(Array.from({ length: 40 }, (_, i) => String(i + 1)));
    expect(sizes).toEqual([32, 8]);
    expect(vectors).toHaveLength(40);
    for (const [x, y] of vectors) {
      expect(x).toBeCloseTo(0.6);
      expect(y).toBeCloseTo(0.8);
    }
  });

  it("rejects a model with another dimension and an all-zero vector", async () => {
    await expect(create(async () => respond([[1, 2, 3]])).embed(["a"])).rejects.toThrow("2-dimension");
    await expect(create(async () => respond([[0, 0]])).embed(["a"])).rejects.toThrow("empty vector");
  });

  it("retries a temporary failure and names the service in the final error", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response("busy", { status: 503, headers: { "retry-after": "0" } }));
    fetch.mockResolvedValueOnce(respond([[1, 0]]));
    await expect(create(fetch, 1).embed(["a"])).resolves.toEqual([[1, 0]]);

    const down = create(async () => Promise.reject(new TypeError("fetch failed")));
    await expect(down.embed(["a"])).rejects.toThrow("Embedding request to http://embed.test/v1 failed (network)");
  });
});

describe("createRetriever", () => {
  const article = (id: string): StoredArticle => ({
    id,
    lawId: "civil-code",
    lawTitle: "民法典",
    lawShortTitle: "民法典",
    lawType: "law",
    versionId: "v",
    documentNumber: "x",
    effectiveFrom: "2021-01-01",
    effectiveTo: null,
    sourceUrl: "u",
    number: 1,
    path: ["总则"],
    text: id,
  });
  const store = (overrides: Partial<ArticleStore> = {}): ArticleStore => ({
    listLawNames: async () => LAWS,
    countUnindexed: async () => 0,
    searchByTerms: async () => ["a", "b"],
    searchByVector: async () => ["b", "c"],
    findArticleId: async (_law, number) => (number === 585 ? "c" : undefined),
    // Storage returns rows in no particular order.
    getArticlesByIds: async (ids) => ids.map(article).reverse(),
    ...overrides,
  });
  const embedder = { model: "m", embed: async () => [[1, 0]] };
  const request = { query: "违约金", asOf: "2026-01-01" };

  it("fuses both methods in rank order and reports how each article was found", async () => {
    const { evidence, degraded } = await createRetriever({ store: store(), embedder }).search(request);
    expect(degraded).toBe(false);
    expect(evidence.map((e) => [e.id, e.match])).toEqual([
      ["b", { cited: false, keywordRank: 2, vectorRank: 1 }],
      ["a", { cited: false, keywordRank: 1 }],
      ["c", { cited: false, vectorRank: 2 }],
    ]);
  });

  it("puts cited articles first without listing them twice, and skips articles that do not exist", async () => {
    const retriever = createRetriever({ store: store(), embedder });
    const { evidence } = await retriever.search({ ...request, query: "民法典第585条、第9999条", limit: 2 });
    expect(evidence.map((e) => [e.id, e.match.cited])).toEqual([
      ["c", true],
      ["b", false],
    ]);
  });

  it("falls back to keyword results when the embedding service is down", async () => {
    const onDegraded = vi.fn();
    const broken = { model: "m", embed: async () => Promise.reject(new Error("down")) };
    const result = await createRetriever({ store: store(), embedder: broken, onDegraded }).search(request);
    expect(result.degraded).toBe(true);
    expect(result.evidence.map((e) => e.id)).toEqual(["a", "b"]);
    expect(onDegraded).toHaveBeenCalledOnce();
  });

  it("does not turn a cancelled request into a degraded result", async () => {
    const aborted = { model: "m", embed: async () => Promise.reject(new Error("aborted")) };
    const search = createRetriever({ store: store(), embedder: aborted }).search({ ...request, signal: AbortSignal.abort() });
    await expect(search).rejects.toThrow("aborted");
  });

  it("refuses an incomplete index, and recovers once it is complete", async () => {
    const countUnindexed = vi.fn().mockResolvedValueOnce(3).mockResolvedValue(0);
    const retriever = createRetriever({ store: store({ countUnindexed }), embedder });
    await expect(retriever.search(request)).rejects.toThrow(IndexNotReadyError);
    await expect(retriever.search(request)).resolves.toBeDefined();
    await retriever.search(request);
    expect(countUnindexed).toHaveBeenCalledTimes(2);
  });
});
