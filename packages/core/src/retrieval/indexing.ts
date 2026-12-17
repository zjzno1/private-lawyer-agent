import { DICTIONARY_HASH, tokenize } from "./tokenize";

/** 修改 `searchText` 或更换分词库时，把它加一，所有条文就会重新建立索引。 */
const RECIPE = 1;

/** 索引版本号：向量模型、词典或处理方式任意一项改变，旧索引就不能再用。 */
export function indexVersionFor(embeddingModel: string): string {
  return `${embeddingModel}/dict-${DICTIONARY_HASH}/r${RECIPE}`;
}

export interface IndexableArticle {
  lawShortTitle: string;
  path: string[];
  text: string;
}

/** 参与检索的文字。只用于排序；回答始终引用数据库中的条文原文。 */
export function searchText(article: IndexableArticle): string {
  return article.text;
}

/** 条文的检索词，用于关键词检索。 */
export function indexTerms(article: IndexableArticle): string[] {
  return tokenize(searchText(article));
}
