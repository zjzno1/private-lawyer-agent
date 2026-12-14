import { describe, expect, it } from "vitest";
import { readArticles, readCorrections, readManifest } from "../src/data-dir";
import { findProblems } from "../src/quality";

/** Guards the committed data files; they can be edited without running the build. */
const manifest = await readManifest();

describe.each(manifest.map((m) => [m.version.id, m] as const))("%s", (id, entry) => {
  it("is complete and clean", async () => {
    expect(findProblems(await readArticles(id), entry.version.articleCount, { noHeadings: entry.source.noHeadings })).toEqual([]);
  });

  it("contains its corrections", async () => {
    const articles = new Map((await readArticles(id)).map((a) => [a.number, a.text]));
    for (const c of (await readCorrections(id))?.articles ?? []) expect(articles.get(c.number)).toBe(c.to);
  });
});

it("keeps the wording of frequently cited articles", async () => {
  const text = async (id: string, n: number) => (await readArticles(id)).find((a) => a.number === n)?.text;
  expect(await text("civil-code-2020", 586)).toContain("不得超过主合同标的额的百分之二十");
  expect(await text("contract-law-1999", 382)).toBe("仓储合同自成立时生效。");
  expect(await text("contract-law-1999", 2)).toMatch(/协议。\n婚姻、收养、监护/);
  expect(await text("guarantee-law-1995", 90)).toContain("定金合同从实际交付定金之日起生效。");
  expect(await text("property-law-2007", 16)).toBe("不动产登记簿是物权归属和内容的根据。\n不动产登记簿由登记机构管理。");
  expect(await text("property-law-2007", 20)).toContain("预告登记后，未经预告登记的权利人同意，处分该不动产的，不发生物权效力。");
  expect(await text("technology-contract-law-1987", 43)).toContain("任何一方无权分享另一方后续改进的技术成果");
  expect(await text("spc-contract-law-2-2009", 20)).toContain("优先抵充对债权人缺乏担保或者担保数额最少的债务");
  expect(await text("spc-construction-contract-2020", 1)).toContain("（一）承包人未取得建筑业企业资质或者超越资质等级的；");
  expect(await text("spc-civil-code-security-2020", 18)).toContain("承担了担保责任或者赔偿责任的担保人");
});
