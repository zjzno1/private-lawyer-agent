import { DICTIONARY_HASH, tokenize } from "./tokenize";

/** Raise this when `searchText` or the tokenizer library changes, so that every article is indexed again. */
const RECIPE = 1;

export function indexVersionFor(embeddingModel: string): string {
  return `${embeddingModel}/dict-${DICTIONARY_HASH}/r${RECIPE}`;
}

export interface IndexableArticle {
  lawShortTitle: string;
  path: string[];
  text: string;
}

/** The text that is searched. Used for ranking only; answers always quote the stored article. */
export function searchText(article: IndexableArticle): string {
  return article.text;
}

export function indexTerms(article: IndexableArticle): string[] {
  return tokenize(searchText(article));
}
