import { Jieba } from "@node-rs/jieba";
import { dict } from "@node-rs/jieba/dict";
import { createHash } from "node:crypto";

/** 通用词典会拆开的词，或者在不同上下文中拆法不一致的词。 */
const LEGAL_TERMS = [
  ..."定金 订金 违约金 认购书 订购书 预约合同 本约合同 格式条款 免责条款 要约 要约邀请 承诺期限 缔约过失".split(" "),
  ..."表见代理 无权代理 无权处分 法定代表人 限制民事行为能力人 无民事行为能力人 法定代理人 重大误解 显失公平".split(" "),
  ..."可撤销 撤销权 代位权 解除权 抗辩权 留置权 抵押权 质权 追偿权 优先购买权 优先承租权 所有权保留".split(" "),
  ..."不可抗力 情势变更 诉讼时效 除斥期间 保证期间 一般保证 连带责任保证 连带责任 连带债务 保证人".split(" "),
  ..."债权人 债务人 相对人 受让人 出让人 出卖人 买受人 出租人 承租人 出借人 借款人 贷款人 赠与人 受赠人".split(" "),
  ..."承揽人 定作人 承运人 托运人 收货人 保管人 寄存人 中介人 委托人 受托人 物业服务人 物业费".split(" "),
  ..."买卖合同 租赁合同 借款合同 赠与合同 承揽合同 运输合同 保管合同 委托合同 中介合同 保证合同 物业服务合同".split(" "),
  ..."标的物 主债务 强制性规定 公序良俗 恢复原状 减少价款 分期付款 试用买卖 检验期限 质量保证期".split(" "),
];

/** 词典改变时它也会变，因为旧索引中的词与新的查询对不上了。 */
export const DICTIONARY_HASH = createHash("sha256").update(LEGAL_TERMS.join()).digest("hex").slice(0, 8);

let jieba: Jieba | undefined;

/** 加载词典有明显的耗时，所以第一次使用时才加载。 */
function getJieba(): Jieba {
  if (!jieba) {
    jieba = Jieba.withDict(dict);
    // 每行的格式是“词 词频 词性”。词频设得很高，分词时就会优先保持整词。
    jieba.loadDict(Buffer.from(LEGAL_TERMS.map((term) => `${term} 100000 n`).join("\n")));
  }
  return jieba;
}

/**
 * 把中文拆成检索词。PostgreSQL 只按空格和标点拆分，没有这一步，一整句中文会变成一个词。
 * 长词还会额外产生其中的短词（“连带责任保证”会得到“连带”“责任”“保证”等）。
 * 建立索引和查询都必须使用这个函数。
 */
export function tokenize(text: string): string[] {
  return getJieba()
    .cutForSearch(text.toLowerCase(), true)
    // 去掉标点和空白，只保留含有文字或数字的词。
    .filter((term) => /[\p{L}\p{N}]/u.test(term));
}
