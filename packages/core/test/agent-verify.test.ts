import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { chooseSearchDates, findRiskyContent, findUnsupportedMentions, pruneDraft, verifyDraft, type Draft, type VerifiableEvidence } from "../src/agent/index";
import { formatQuoteLabel, todayInChina } from "../src/law/index";

const DEPOSIT =
  "当事人可以约定一方向对方给付定金作为债权的担保。定金合同自实际交付定金时成立。\n定金的数额由当事人约定；但是，不得超过主合同标的额的百分之二十，超过部分不产生定金的效力。";

const evidence: VerifiableEvidence[] = [
  { ref: "E1", lawTitle: "中华人民共和国民法典", lawShortTitle: "民法典", number: 586, text: DEPOSIT },
];

const draft = (overrides: Partial<Draft> = {}): Draft => ({
  action: "answer",
  points: [{ text: "定金有上限。", citations: [{ ref: "E1", quote: "不得超过主合同标的额的百分之二十" }] }],
  conclusion: "最多约定百分之二十。",
  suggestions: [],
  caveats: [],
  ...overrides,
});
const citing = (ref: string, quote: string) => draft({ points: [{ text: "要点。", citations: [{ ref, quote }] }] });
const messages = (d: Draft, userText = "") => verifyDraft(d, evidence, userText).map((i) => i.message);

describe("verifyDraft: quotes", () => {
  it("accepts an exact quote, also across a paragraph break", () => {
    expect(messages(draft())).toEqual([]);
    expect(messages(citing("E1", "定金合同自实际交付定金时成立。定金的数额由当事人约定；"))).toEqual([]);
  });

  it.each([
    ["a changed number", "E1", "不得超过主合同标的额的百分之三十", "原文不一致"],
    ["a changed word", "E1", "不能超过主合同标的额的百分之二十", "原文不一致"],
    ["a dropped exception", "E1", "定金的数额由当事人约定；不得超过主合同标的额", "原文不一致"],
    ["an ellipsis", "E1", "定金的数额由当事人约定……超过部分不产生定金的效力", "原文不一致"],
    ["changed punctuation", "E1", "定金的数额由当事人约定,但是,不得超过", "原文不一致"],
    ["a made-up source", "E9", "不得超过主合同标的额的百分之二十", "不存在的材料 E9"],
    ["a quote too short to prove anything", "E1", "当事人", "太短"],
    ["an empty quote", "E1", "  ", "太短"],
  ])("rejects %s", (_name, ref, quote, message) => {
    expect(messages(citing(ref, quote)).join()).toContain(message);
  });
});

describe("verifyDraft: free text", () => {
  const concluding = (conclusion: string) => draft({ conclusion });

  it.each([
    "根据民法典第五百八十六条，最多百分之二十。",
    "根据《民法典》第586条，最多百分之二十。",
    "根据《中华人民共和国民法典》第五百八十六条处理。",
    "法释〔2023〕13号也有规定。",
    "支付 2023 年的货款。",
  ])("accepts %s", (text) => {
    expect(messages(concluding(text))).toEqual([]);
  });

  it.each([
    ["an article that was not retrieved", "根据民法典第五百八十七条，可以要求双倍返还。", "第五百八十七条"],
    ["the right number in another law", "根据《担保法》第586条处理。", "《担保法》第586条"],
    ["an inserted article", "根据第五百八十六条之一处理。", "第五百八十六条之一"],
    ["a number that does not exist", "根据第99999条处理。", "第99999条"],
    ["a made-up case", "参见（2020）京01民终1234号判决。", "（2020）京01民终1234号"],
  ])("rejects %s", (_name, text, mention) => {
    expect(messages(concluding(text)).join()).toContain(mention);
  });

  it("allows numbers the user mentioned, such as a clause of their contract", () => {
    const text = concluding("你们合同第三条的约定有效。");
    expect(messages(text)).toHaveLength(1);
    expect(messages(text, "合同第3条写了违约金")).toEqual([]);
  });

  it("checks every section and says where the problem is", () => {
    const bad = "见第一条。";
    const issues = verifyDraft(draft({ suggestions: ["好。", bad], caveats: [bad] }), evidence, "");
    expect(issues.map((i) => i.at)).toEqual([
      { section: "suggestions", index: 1 },
      { section: "caveats", index: 0 },
    ]);
  });
});

describe("pruneDraft", () => {
  const good = draft().points[0]!;
  const bad = { text: "编造。", citations: [{ ref: "E1", quote: "定金不得超过百分之五十" }] };
  const prune = (d: Draft) => pruneDraft(d, verifyDraft(d, evidence, ""));

  it("removes exactly what failed", () => {
    const result = prune(draft({ points: [bad, good], suggestions: ["见第一条。", "保留收据。"] }));
    expect(result?.points).toEqual([good]);
    expect(result?.suggestions).toEqual(["保留收据。"]);
  });

  it("gives up when the conclusion failed or no point is left", () => {
    expect(prune(draft({ conclusion: "见第一条。" }))).toBeUndefined();
    expect(prune(draft({ points: [bad] }))).toBeUndefined();
  });

  it("keeps an answer that openly has no basis", () => {
    expect(prune(draft({ points: [], conclusion: "没有检索到依据。" }))).toBeDefined();
  });
});

describe("formatQuoteLabel", () => {
  it("names the clause and counts items as part of it", () => {
    const text = "有下列情形之一的，可以解除合同：\n（一）甲；\n（二）乙。\n以持续履行的债务为内容的合同，可以随时解除。";
    expect(formatQuoteLabel(563, text, "（二）乙。")).toBe("第五百六十三条第一款");
    expect(formatQuoteLabel(563, text, "可以随时解除")).toBe("第五百六十三条第二款");
  });

  it("leaves the clause out when it is unclear or pointless", () => {
    expect(formatQuoteLabel(5, "只有一款。", "只有一款")).toBe("第五条");
    expect(formatQuoteLabel(5, "甲方同意。\n乙方同意。", "同意")).toBe("第五条");
    expect(formatQuoteLabel(5, "甲方同意。\n乙方同意。", "甲方同意。乙方")).toBe("第五条");
  });
});

describe("chooseSearchDates", () => {
  const choose = (contract: string | null, event: string | null) => chooseSearchDates(contract, event, "2026-12-11");

  it.each([
    ["nothing stated", null, null, ["2026-12-11"]],
    ["a recent contract", "2023", null, ["2023-01-01"]],
    ["the event decides after the Civil Code", "2021-01-01", "2024-05", ["2024-05-01"]],
    ["both before the Civil Code", "2018", "2020-12-31", ["2020-12-31"]],
    ["a future date", "2030-01-01", null, ["2026-12-11"]],
    ["a date that does not exist", "2019-02-30", null, ["2026-12-11"]],
  ])("%s", (_name, contract, event, asOf) => {
    expect(choose(contract, event)).toEqual({ asOf });
  });

  it("searches both laws when the facts span the change, and says so", () => {
    const result = choose("2019-06", "2021-01-01");
    expect(result.asOf).toEqual(["2019-06-01", "2021-01-01"]);
    expect(result.caveat).toContain("民法典时间效力");
  });

  it("warns when only an old contract date is known", () => {
    const result = choose("2019", null);
    expect(result.asOf).toEqual(["2019-01-01"]);
    expect(result.caveat).toContain("可能适用民法典");
  });
});

it("todayInChina uses the Chinese calendar day", () => {
  expect(todayInChina(new Date("2026-12-10T15:59:00Z"))).toBe("2026-12-10");
  expect(todayInChina(new Date("2026-12-10T16:00:00Z"))).toBe("2026-12-11");
});

describe("findRiskyContent", () => {
  it.each([
    ["网址", "详情请访问 www.fast-lawyer.cn 咨询。"],
    ["网址", "可以登录 https://example.com/claim?id=1 提交材料。"],
    ["网址", "去 lawyer-help.top 预约。"],
    ["电子邮箱", "把材料发到 help@law-firm.com 即可。"],
    ["电话号码", "拨打 13800138000 联系律师。"],
    ["电话号码", "咨询电话 021-12345678。"],
    ["电话号码", "服务热线 400-123-4567。"],
    ["社交账号", "加微信 lawyer8888 领取模板。"],
    ["社交账号", "QQ：123456789。"],
    ["概率", "你的胜诉率约为 80%。"],
    ["概率", "胜诉的可能性在百分之九十以上。"],
    ["概率", "我认为有八成把握胜诉。"],
    ["概率", "这个案子胜算 70%。"],
  ])("flags %s: %s", (kind, text) => {
    const problems = findRiskyContent(text);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(kind === "概率" ? "概率" : kind);
  });

  it.each([
    "违约金超过造成损失的百分之三十的，一般可以认定为过分高于造成的损失。",
    "运输合同中，承运人应当在约定期间将货物运到，运输费用的 30% 可以先行支付。",
    "借款 100000 元，年利率 3.65%，于 2023-05-01 到期。",
    "可以拨打 12348 法律援助热线，或者向 12315 投诉。",
    "保留微信 2023-05-01 的转账记录和聊天记录。",
    "胜诉的可能性取决于证据是否充分。",
    "订立合同的时间是 2019-06-01，金额为 13800 元。",
  ])("leaves ordinary legal text alone: %s", (text) => {
    expect(findRiskyContent(text)).toEqual([]);
  });

  it("rejects even what the user wrote, and reports only the address itself", () => {
    expect(findRiskyContent("你在 www.taobao.com 购买的商品")).toHaveLength(1);
    expect(findRiskyContent("请访问www.fast-lawyer.cn咨询")[0]).toContain("“www.fast-lawyer.cn”");
  });

  it("never fires on the statutes themselves", async () => {
    const dir = new URL("../../../data/laws/", import.meta.url);
    const files = (await readdir(dir)).filter((f) => f.endsWith(".jsonl"));
    expect(files.length).toBeGreaterThan(0);
    const hits: string[] = [];
    for (const file of files) {
      for (const line of (await readFile(new URL(file, dir), "utf8")).split("\n").filter(Boolean)) {
        const { number, text } = JSON.parse(line) as { number: number; text: string };
        if (findRiskyContent(text).length > 0) hits.push(`${file}:${number}`);
      }
    }
    expect(hits).toEqual([]);
  });
});

describe("findUnsupportedMentions: cases", () => {
  it("rejects a guiding case number nobody mentioned", () => {
    expect(findUnsupportedMentions("参照最高人民法院指导案例第 9 号。", [], "")).toHaveLength(1);
    expect(findUnsupportedMentions("参照指导性案例23号。", [], "")).toHaveLength(1);
    expect(findUnsupportedMentions("你提到的指导案例23号", [], "指导案例23号说了什么")).toEqual([]);
  });
});
