# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Optional accounts with a user name and a password (scrypt), server-side sessions in an `HttpOnly` cookie, password change that ends other sessions, and account deletion. Conversations asked before logging in move into the account.
- Reconnecting to an answer: answers run apart from the connection, events are numbered, and `GET /api/v1/runs/:run/events?after=<seq>` sends what was missed. The web app reconnects by itself. With an account, an answer goes on after the page is closed.
- Stop button cancels on the server (`POST /api/v1/runs/:run/cancel`).
- `pnpm docs:preview`: a local Markdown viewer with a file tree and tabs, which opens in the browser.
- Visitors can use their own model API key, entered at `/api-key` and kept in the browser. It is sent with each question, used for that answer only and neither stored nor logged; it always goes to the configured `LLM_BASE_URL`. Without `LLM_API_KEY` the server still runs and asks for such a key. `GET /api/v1/model` tells which model answers and whether a key is needed.
- `EMBEDDING_API_KEY` for hosted embedding services.
- Web app: a sidebar on every page with the conversations by age, search by title and the account; it can be collapsed and is a drawer on phones. A panel lists the statutes behind an answer and opens them in it. Answers and articles can be copied, the elapsed time is shown, and light and dark can be chosen by hand.

### Changed

- Closing the page no longer cancels an answer at once: a visitor's answer is cancelled after 30 seconds without a listener.
- Web app redesigned in black, white and grey: the input stands in the middle until the first question and grows with the text. Red is kept for errors and deleting.
- Research plans search each legal term named in the question on its own (up to six searches instead of four), so that the article defining the term is found. Before concluding, the analysis checks for exceptions and for limits on a consent or power it relies on, such as a guardian's duty to act in the ward's interest, and searches again when the material lacks them.
- The analysis reasons with more effort ("high" instead of "low", up to 20,000 tokens and 180 seconds a call).
- Not finding an article that states something is no longer taken as proof that the statement is wrong: general principles and the plain meaning of an institution may be judged by accepted doctrine, saying that no article was found.
- Exam questions may carry their type from the exam paper (single, multiple or indefinite choice), and both contestants are told it.
- `copy-for-tests` brings an existing test copy up to the current schema and clears its rate limit counters, so browser tests can be run repeatedly.

### Fixed

- The web image now sends `X-Content-Type-Options` and `Referrer-Policy` with hashed static files too; the cache header there had replaced them.

## [0.1.0] - 2026-12-15

First public release.

### Added

- Research agent for Chinese civil and contract law: understands the question, asks for missing facts when needed, searches the statutes in force on the relevant day, writes an answer and checks every quote word for word against the stored text before showing it.
- Statute database with version history: the Civil Code and four judicial interpretations, plus the repealed Contract Law, Property Law, Guarantee Law, Technology Contract Law and one interpretation, each with its validity period and source.
- Hybrid retrieval: direct lookup of cited articles, BM25 keyword search and `bge-m3` vector search, merged with reciprocal rank fusion; keyword-only fallback when the embedding service is down.
- Web app: streamed progress, answers with expandable citations, conversation history, and a statute search page (`/laws`).
- HTTP API with server-sent events, conversations stored in PostgreSQL, per-address rate limits and a daily total.
- Resuming a failed answer from the last finished step (LangGraph checkpoints in PostgreSQL).
- MCP server (`apps/mcp`) with `search_laws`, `get_article` and `verify_quote` for other AI applications.
- Defences against prompt injection: no tools with side effects, rule checks on every answer, invisible-character removal, and an evaluation set of 20 attacks.
- Run records with per-step latency, tokens and cost, a text report and an HTML timeline (`pnpm report:runs`).
- Evaluation: retrieval recall on 40 labelled queries, multiple-choice comparison with the model alone, security cases.
- Docker images and a Compose setup that starts the database, imports and indexes the statutes, and runs the API and the web app.
- Browser tests with a fake model on a copy of the local database.

[Unreleased]: https://github.com/zjzno1/private-lawyer-agent/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/zjzno1/private-lawyer-agent/releases/tag/v0.1.0
