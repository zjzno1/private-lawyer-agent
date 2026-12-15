# Data license

The code in this repository is licensed under Apache-2.0 (see `LICENSE`). The data in `data/` is covered by this file.

## Statute texts (`data/laws/`, `data/raw/`)

The articles are taken from laws of the People's Republic of China and judicial interpretations of the Supreme People's Court. Laws, regulations and other official documents of a legislative, administrative or judicial nature are not protected by copyright in China (Copyright Law of the PRC, Article 5), so the texts themselves carry no license restrictions.

Where each text comes from, and the SHA-256 of the page it was built from, is recorded in `data/sources.json`. Some repealed laws are no longer on official sites and were taken from a mirror or from Wikisource; the README section "Statute data" lists them and how they were cross-checked. The pages themselves (`data/raw/`) are not committed.

These copies may contain errors. They are not an official publication: check the official text before relying on an article.

## Everything else in `data/`

The structure and metadata of the articles (article numbers, chapter paths, validity periods), the corrections in `data/corrections/`, the source list in `data/sources.json` and the evaluation sets in `data/evaluation/` were written for this project and are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Please credit "private-lawyer-agent" when you reuse them.

## Not included

The multiple-choice questions used by `pnpm eval:exam` come from [LexEval](https://github.com/CSHaitao/LexEval) and are not redistributed here; obtain them from their source under its terms.
