import { describe, expect, it } from "vitest";
import { readArticles, readCorrections, readManifest } from "../src/data-dir";
import { findProblems } from "../src/quality";

/** Guards the committed data files; they can be edited without running the build. */
const manifest = await readManifest();

describe.each(manifest.map((m) => [m.version.id, m] as const))("%s", (id, entry) => {
  it("is complete and clean", async () => {
    expect(findProblems(await readArticles(id), entry.version.articleCount)).toEqual([]);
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
});
