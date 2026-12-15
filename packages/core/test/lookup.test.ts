import { describe, expect, it, vi } from "vitest";
import { lookupArticle, verifyQuote, type Evidence, type Retriever } from "../src/retrieval/index";

const article = (number: number, text: string, overrides: Partial<Evidence> = {}): Evidence => ({
  id: `civil-code-2020:${number}`,
  lawId: "civil-code",
  lawTitle: "中华人民共和国民法典",
  lawShortTitle: "民法典",
  lawType: "law",
  versionId: "civil-code-2020",
  documentNumber: "主席令第四十五号",
  effectiveFrom: "2021-01-01",
  effectiveTo: null,
  sourceUrl: "https://example.test",
  number,
  path: ["第三编 合同"],
  text,
  inForce: true,
  match: { cited: true },
  ...overrides,
});
const DEPOSIT = article(586, "定金的数额由当事人约定；但是，不得超过主合同标的额的百分之二十。");

function retriever(evidence: Evidence[]): Retriever & { search: ReturnType<typeof vi.fn> } {
  return { search: vi.fn(async () => ({ evidence, degraded: false })) };
}

describe("lookupArticle", () => {
  it("returns the named article with its label and status", async () => {
    const found = await lookupArticle(retriever([article(585, "违约金", { match: { cited: false } }), DEPOSIT]), "民法典第586条", "2026-12-15");
    expect(found).toMatchObject({ label: "民法典第五百八十六条", number: 586, inForce: true, law: "民法典" });
  });

  it("returns nothing when no article was named, instead of the best keyword match", async () => {
    expect(await lookupArticle(retriever([{ ...DEPOSIT, match: { cited: false } }]), "定金上限", "2026-12-15")).toBeUndefined();
  });

  it("says when the article was not in force on that day", async () => {
    const old = article(115, "当事人可以约定一方向对方给付定金作为债权的担保。", {
      lawShortTitle: "合同法",
      effectiveFrom: "1999-10-01",
      effectiveTo: "2021-01-01",
      inForce: false,
    });
    expect(await lookupArticle(retriever([old]), "合同法第115条", "2026-12-15")).toMatchObject({ inForce: false, effectiveTo: "2021-01-01" });
  });
});

describe("verifyQuote", () => {
  const ask = (quote: string, evidence = [DEPOSIT]) => verifyQuote(retriever(evidence), { citation: "民法典第586条", quote, asOf: "2026-12-15" });

  it("accepts a word-for-word quote, ignoring white space", async () => {
    expect((await ask("不得超过 主合同标的额的百分之二十")).verdict).toBe("exact");
  });

  it("rejects a changed or empty quote", async () => {
    expect((await ask("不得超过主合同标的额的百分之三十")).verdict).toBe("altered");
    expect((await ask("  ")).verdict).toBe("altered");
  });

  it("says unknown when the article does not exist", async () => {
    expect(await ask("任何内容", [])).toEqual({ verdict: "unknown" });
  });

  it("finds the quote in any of several named articles", async () => {
    const result = await ask("违约金过分高于", [DEPOSIT, article(585, "约定的违约金过分高于造成的损失的……")]);
    expect(result).toMatchObject({ verdict: "exact", article: { number: 585 } });
  });
});
