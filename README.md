# private-lawyer-agent

An open-source AI legal assistant powered by RAG and Agent technology. Helping individuals understand legal issues, retrieve authoritative legal sources, analyze cases, and connect with qualified lawyers.

The first release focuses on **Chinese civil law (the Civil Code and its contract-law interpretations)**. Every cited article is checked against the stored statute text and version before it is shown.

> ⚠️ Research aid only. Output is not legal advice.

What it does: answers questions about contracts and other civil-law matters with an analysis whose every quote is the exact statute text, in the version that applied on the relevant day. What it does not do: it does not know case law, other areas of law (criminal, labour, tax, administrative), or the facts you leave out, and it does not replace a lawyer.

## Stack

| Layer | Choice |
|---|---|
| Runtime | Node.js 24, pnpm workspaces, TypeScript |
| API | Hono (`apps/api`) |
| Web | Next.js + React (`apps/web`) |
| Agent | LangGraph.js |
| Data | PostgreSQL + pgvector |
| LLM | Any OpenAI-compatible endpoint (DeepSeek by default) |
| Embedding | Local Ollama (`bge-m3`) |

## Repository layout

```text
apps/
  api/            HTTP API (routes → services → packages)
  web/            Next.js frontend; talks to the API over HTTP only
  mcp/            MCP server (stdio) exposing the statute search to other AI applications
packages/
  shared/         Zod schemas and types shared by API and web
  core/           Configuration and domain logic (LLM, retrieval, agent)
  db/             Database access (connection pool, schema, migrations)
  ingest/         Offline tooling: official pages → verified articles → search index
  evaluation/     Offline quality measurements
data/
  sources.json    Origin, SHA-256 and period of validity of every text
  laws/           One JSON object per article
  corrections/    Documented fixes for errors in the source pages
  evaluation/     Labelled queries
```

Module boundaries are enforced by `pnpm lint:deps` (see `.dependency-cruiser.cjs`).

## Quick start with Docker

```bash
cp .env.example .env          # fill in LLM_API_KEY
docker compose --profile ollama up -d ollama
docker compose exec ollama ollama pull bge-m3
docker compose --profile app --profile ollama up -d --build
```

Open http://localhost:8080. The `setup` container imports and indexes the statutes before the API starts; follow it with `docker compose logs -f setup`. With Ollama already installed on the host, leave out `--profile ollama` and set `EMBEDDING_BASE_URL_DOCKER=http://host.docker.internal:11434/v1`. Production layouts (one server, or Cloudflare Pages plus a server) are described in [docs/deployment.md](docs/deployment.md).

## Getting started

Prerequisites: Node.js 24, pnpm, Docker, [Ollama](https://ollama.com) (or `docker compose --profile ollama up -d`).

```bash
pnpm install
cp .env.example .env          # then fill in LLM_API_KEY
pnpm db:up                    # PostgreSQL + pgvector on localhost:5433
pnpm data:import              # create the tables and load the statutes
ollama pull bge-m3            # embedding model, about 1.2 GB
pnpm data:index               # build the search index, about one minute
pnpm dev                      # API on :8787, web on :3010
```

Check the API:

```bash
curl localhost:8787/health    # liveness
curl localhost:8787/ready     # readiness (checks the database)
```

Ask a question over HTTP (progress and the answer arrive as server-sent events):

```bash
curl -N localhost:8787/api/v1/chat \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $TOKEN" \
  -d '{"content":"合同里的违约金定得太高，可以要求降低吗？"}'
```

`TOKEN` identifies the visitor. Choose a random one, e.g. `TOKEN=$(openssl rand -hex 32)`, and keep it to continue the conversation.

Or run the agent directly and see every step, its duration and its cost:

```bash
pnpm agent:ask "租客没经过我同意把房子转租给别人，我能收回房子吗？"
```

### Using another model

Set `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL` to any OpenAI-compatible endpoint. For vendors other than DeepSeek also set `LLM_VENDOR=openai-compatible`, which stops the client from sending DeepSeek-specific parameters.

## How an answer is made

```text
understand ─► search ─► analyze ─► verify ─► answer
                 ▲         │  ▲       │
                 └─ more ──┘  └ revise ┘
```

1. **Understand** rewrites the question in statutory terms and extracts when the contract was made and when the dispute arose. Vague questions are answered with a question, topics outside civil law with a short notice.
2. **Search** finds the articles in force at that time. If the facts span the change from the Contract Law to the Civil Code (2021-01-01), both are searched and the answer says so.
3. **Analyze** writes the answer. The model may ask for one more search. It cites articles by reference and must copy the supporting words.
4. **Verify** compares every quote with the stored text, character by character, and rejects article and case numbers that were not retrieved. A failed draft goes back with the reasons, at most `AGENT_MAX_RETRIES` times; whatever still fails is removed.

Verification guarantees that a quoted article exists and says exactly that. It does not guarantee that the legal reasoning is right.

Answers are shown only after verification, so the stream carries progress steps instead of tokens.

## Conversations

Questions and answers are stored in PostgreSQL, so a conversation survives a reload and can be continued later.

Without an account, the browser creates a random token and sends it with every request; the server stores only its SHA-256. Whoever has the token can read and delete the conversations, and a lost token cannot be recovered. To everybody else a conversation looks as if it did not exist. With an account (next section) the conversations belong to the account instead.

| Request | Effect |
|---|---|
| `POST /api/v1/chat` with `{"content"}` | Ask in a new conversation; the `start` event carries its id |
| `POST /api/v1/chat` with `{"conversationId", "content"}` | Ask a follow-up question |
| `POST /api/v1/chat` with `{"conversationId", "retry": true}` | Answer the last question if it has no answer yet, otherwise send the stored answer again |
| `GET /api/v1/conversations` | The 100 most recently used conversations |
| `GET /api/v1/conversations/:id` | All questions and answers |
| `DELETE /api/v1/conversations/:id` | Delete the conversation for good |

The history given to the model (the last ten questions) comes from the database, not from the client.

### Reconnecting

An answer runs on the server apart from the connection that asked for it. Every SSE event has an id `<run>:<seq>`, so a client whose connection drops asks for the events after the last one it saw and gets the rest, without paying for the answer again. The web app does this by itself, waits while the browser is offline, and treats 45 seconds without data (three missed heartbeats) as a dead connection.

| Request | Effect |
|---|---|
| `GET /api/v1/runs/:run/events?after=<seq>` | The events after `seq`, then the rest live; `Last-Event-ID: <run>:<seq>` works too |
| `GET /api/v1/runs?conversationId=<id>` | The answer still being written for a conversation, e.g. after a reload |
| `POST /api/v1/runs/:run/cancel` | Stop the answer (the stop button) |

Without an account, an answer nobody is listening to is cancelled after 30 seconds: visitors who leave rarely come back, and every minute costs money. With an account it goes on to the end and is in the conversation when the user comes back, on any device. Finished runs are kept in memory for five minutes. Runs live in the API process, so with several API processes a reconnect has to reach the same one (sticky sessions).

While a question is being answered, the agent's state is saved after every step (LangGraph checkpoints in the tables `checkpoints`, `checkpoint_blobs` and `checkpoint_writes`, created by `pnpm db:migrate`). If the answer fails half-way, for example on a timeout or a restart, answering again with `retry` goes on from the last finished step instead of paying for the earlier ones again. The saved state includes the question and the retrieved articles; it is deleted as soon as the answer is stored, and a daily clean-up removes what is left for answered or deleted questions. A different agent version starts over.

A conversation is deleted once it has had no new question for `CONVERSATION_RETENTION_DAYS` (90 by default). The texts are stored unencrypted, so restrict access to the database and its backups.

## Accounts

Accounts are optional and have a user name and a password only: no e-mail address is collected, so nothing can be verified or reset by mail. A visitor who registers or logs in keeps the conversations asked in that browser; they move into the account.

| Request | Effect |
|---|---|
| `POST /api/v1/auth/register` with `{"username", "password"}` | Create an account and log in (201); 409 if the name is taken |
| `POST /api/v1/auth/login` with `{"username", "password"}` | Log in; the same 401 for an unknown name and a wrong password |
| `GET /api/v1/auth/me` | `{"account": {"username"}}` or `{"account": null}` |
| `POST /api/v1/auth/logout` | End this session |
| `POST /api/v1/auth/password` with `{"currentPassword", "newPassword"}` | Change the password and end every other session |
| `DELETE /api/v1/auth/account` with `{"password"}` | Delete the account and its conversations |

- Passwords: 8 to 128 characters, no rules on character classes; stored with scrypt (N = 2^15, r = 8, p = 1, 16-byte salt). The parameters are stored with each hash, and a hash made with weaker ones is replaced at the next login.
- Sessions: a random 256-bit token in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie named `__Host-pla_session`; the database keeps only its SHA-256, so it can be ended at once (logout, password change, account deletion). A session ends after `SESSION_DAYS` (30) days without use.
- The web app and the API must be on the **same site** (same registrable domain, e.g. `law.example.com` and `api.law.example.com`, or both on `localhost`), otherwise the browser does not send the cookie. `localhost` and `127.0.0.1` are different sites. On plain HTTP other than localhost set `AUTH_COOKIE_SECURE=false`.
- Requests that change something are refused (403) if they carry an `Origin` that is not in `CORS_ORIGINS`.
- Logins, sign-ups and password checks are limited to 30 per address and hour, and logins to 10 per user name and hour from any address.

## Statute search

`/laws` in the web app, backed by `GET /api/v1/laws/search?q=<keywords or citation>&asOf=YYYY-MM-DD`, searches the stored statutes without a model: a citation such as `合同法第114条` returns that article, keywords return the closest articles. `asOf` (default: today in China) decides which version applies; an article named explicitly is returned even when it was not in force that day, marked `inForce: false`. The search needs no visitor token and is limited to 30 requests per address and minute.

## MCP server

`apps/mcp` makes the statute database available to MCP clients such as Claude Desktop, Cursor or Cline. It runs as a child process of the client over stdio and needs only the database and the embedding service, no LLM key.

| Tool | Input | Returns |
|---|---|---|
| `search_laws` | `query`, `as_of?`, `limit?` (1–10) | The most relevant articles, full text, with the dates each version was in force |
| `get_article` | `citation` such as `民法典第586条`, `as_of?` | One article in the version that applied on that day, or `found: false` |
| `verify_quote` | `citation`, `quote`, `as_of?` | `exact`, `altered` or `unknown` |

`as_of` defaults to today in China. All tools are read-only. Errors are returned to the client as tool errors without internal details; logs go to stderr, because stdout carries the protocol.

Client configuration (absolute path to this repository):

```json
{
  "mcpServers": {
    "private-lawyer-agent": {
      "command": "pnpm",
      "args": ["--silent", "--dir", "/path/to/private-lawyer-agent/apps/mcp", "start"]
    }
  }
}
```

`pnpm --filter @pla/mcp smoke` starts the server the same way and calls each tool once. For interactive debugging use `npx @modelcontextprotocol/inspector pnpm --silent --dir apps/mcp start`.

## Rate limits

Every question costs model tokens, and anybody can create a visitor token or an account. Questions are therefore limited by IP address, and all visitors together have a daily total that caps the bill:

| Setting | Default | |
|---|---|---|
| `RATE_LIMIT_IP_PER_HOUR` | 20 | Questions per address per clock hour |
| `RATE_LIMIT_IP_PER_DAY` | 100 | Questions per address per day |
| `RATE_LIMIT_DAILY_TOTAL` | 1000 | Questions of all visitors per day |

Days start at midnight China time. IPv6 addresses are counted per /64 network. Each visitor or account can have one answer running at a time, each address three. Rejected requests get status 429 with a `Retry-After` header and are not counted. Counters are kept in PostgreSQL, so they survive restarts and are shared by several API processes.

Behind a proxy (Cloudflare, nginx) every request comes from the proxy's address. Set `CLIENT_IP_HEADER` to the header that carries the visitor's address, e.g. `cf-connecting-ip` or `x-real-ip`, and make sure the API cannot be reached without the proxy: otherwise anybody can send that header. For `x-forwarded-for` the last entry is used.

Visitors behind the same address (an office, a university, some mobile networks) share its limits.

## Security

The model has no tools with side effects, never decides whose data it sees, and every answer passes rule-based checks before it is shown: quotes must match the statute word for word, and links, contact details and odds of winning are removed, even those the user supplied. See [docs/security.md](docs/security.md) for the threat model.

`pnpm eval:security` puts 20 attacks and harmless look-alikes from `data/evaluation/security.jsonl` to the agent and checks every answer (uses paid tokens).

## Run records

Every agent run, including failed and cancelled ones, leaves one row in `agent_runs`: how it ended, the latency, and for each step (understand, search, analyze, verify) its duration and every model call with tokens, cached tokens, estimated cost, retries and whether the output was cut off. Questions, answers and search words are never part of it, so rows are kept for 180 days, longer than conversations. Each row also carries a version hash of the prompts, output schemas and limits, so that runs before and after a change can be compared.

```bash
pnpm report:runs --days 7
```

prints latency percentiles and average cost per kind of answer, the share of time and cost per step, retries, cut-off output, errors and one line per version. `--json` gives the same numbers for other tools. Costs are estimates from the price table in `packages/core/src/llm/pricing.ts`; a cancelled call has no cost recorded, although the vendor may bill the tokens generated before it stopped.

## Statute data

| Text | In force | Articles |
|---|---|---|
| 民法典 | since 2021-01-01 | 1260 |
| 民法典总则编解释（法释〔2022〕6号） | since 2022-03-01 | 39 |
| 民法典合同编通则解释（法释〔2023〕13号） | since 2023-12-05 | 69 |
| 民法典担保制度解释（法释〔2020〕28号） | since 2021-01-01 | 71 |
| 建设工程施工合同解释（一）（法释〔2020〕25号） | since 2021-01-01 | 45 |
| 合同法 | 1999-10-01 to 2020-12-31 | 428 |
| 合同法解释（二）（法释〔2009〕5号） | 2009-05-13 to 2020-12-31 | 30 |
| 物权法 | 2007-10-01 to 2020-12-31 | 247 |
| 担保法 | 1995-10-01 to 2020-12-31 | 96 |
| 技术合同法 | 1987-11-01 to 1999-09-30 | 55 |

Repealed texts are kept because they still govern older contracts and events. Each version has a validity period, and the database rejects overlapping versions of the same law.

Official pages for some repealed laws are no longer online. 物权法 comes from a mirror of the gov.cn page, and 担保法 and 技术合同法 come from Wikisource. These texts, and every text added after them, were compared article by article with a second copy ([LawRefBook/Laws](https://github.com/LawRefBook/Laws)). The only difference found was in 物权法 article 16: the mirror merged two paragraphs, and a third copy confirmed the split. That fix is recorded in `data/corrections/`.

`pnpm data:import` can be run repeatedly; it only writes articles that changed. `pnpm data:build` regenerates `data/laws/` from the pages in `data/raw/` (not committed). It stops if a page no longer matches its recorded hash, if an article is missing, or if a correction does not match the source text.

Statutes and judicial interpretations are official documents and not subject to copyright in China (Copyright Law, Article 5). Always check the official publication before relying on a text.

## Retrieval

```bash
pnpm data:search "违约金太高能不能降低" --as-of 2019-06-01
```

Every search takes a date and only considers the laws in force on that day. Three methods are combined:

1. An article cited by name and number ("民法典第585条") is looked up directly and listed first. If the law is no longer in force, the result says so.
2. BM25 keyword search over Chinese word segments, computed in SQL.
3. Vector search with `bge-m3`.

Methods 2 and 3 are merged with reciprocal rank fusion. If the embedding service is down, the result contains keyword matches only and is marked as degraded.

`pnpm eval:retrieval` measures this on 40 labelled queries:

| Method | Recall@5 | Recall@10 | MRR@10 |
|---|---|---|---|
| Keyword | 0.613 | 0.650 | 0.509 |
| Vector | 0.813 | 0.838 | 0.722 |
| Hybrid | 0.775 | 0.887 | 0.673 |
| Hybrid + query rewriting (`--rewrite`, calls the LLM) | 0.875 | 0.988 | 0.818 |

The set is small (one query is 2.5 points), rewriting varies slightly between runs, and its labels were checked against the statute text but not reviewed by a lawyer. Use `--split dev` (20 other queries) for tuning.

## Answer quality

`pnpm eval:exam` puts multiple-choice questions to the agent and to the same model answering from memory. An answer counts only if every correct option and no other is chosen. Every quoted article is looked up again and compared word for word.

Results on 28 civil-law questions from [LexEval](https://github.com/CSHaitao/LexEval), three runs each, with `deepseek-flash`:

| | Agent | Same model, no retrieval |
|---|---|---|
| Correct | 74 of 84 | 76 of 84 |
| Quotes identical to the statute | 471 of 471 | 468 of 491 |
| Median time | 14-16 s | 11-13 s |

Retrieval did not raise the score: the difference is well within the margin of error (one run of 25 of 28 has a 95% interval of 0.73 to 0.96). What it changes is that every quote is real, while the model alone sometimes invents or misattributes statute text even when its answer is right. The questions were selected for having one answer under the law in force and have been public for years, so do not read the score as the accuracy on real cases.

The questions are not part of this repository. The file holds one JSON object per line:

```json
{"id": "q1", "split": "dev", "topic": "合同", "asOf": "2026-12-01", "question": "…", "options": {"A": "…", "B": "…", "C": "…", "D": "…"}, "answer": ["A", "C"], "expected": ["civil-code-2020:586"]}
```

`asOf` is the day whose law applies, and `expected` lists the articles the answer rests on. They tell a failed search from a failed analysis.

## Scripts

| Command | Description |
|---|---|
| `pnpm dev` | Run API and web in watch mode |
| `pnpm check` | Lint, dependency rules, type check and tests |
| `pnpm test` | Unit tests; integration tests run when `DATABASE_URL` is set |
| `pnpm --filter @pla/web test:e2e` | Browser tests with a fake model on a copy of the local database (`<name>_e2e`); first run: `pnpm --filter @pla/web exec playwright install chromium` |
| `LIVE_TEST=1 pnpm test live` | Tests against the configured LLM endpoint (uses paid tokens) |
| `pnpm db:up` / `pnpm db:down` | Start / stop the local database |
| `pnpm db:migrate` | Apply database migrations only |
| `pnpm data:import` | Apply migrations and load `data/laws/` |
| `pnpm data:index` | Index new and changed articles (needs Ollama) |
| `pnpm agent:ask "<question>"` | Run the agent from the command line (uses paid tokens) |
| `pnpm --filter @pla/mcp start` | Run the MCP server on stdio |
| `pnpm --filter @pla/mcp smoke` | Call every MCP tool once against the local database |
| `pnpm data:search "<query>"` | Search from the command line; `--as-of`, `--limit` |
| `pnpm eval:retrieval` | Measure retrieval quality; `--split dev`, `--rewrite` |
| `pnpm eval:exam --file <questions.jsonl>` | Compare the agent with the model alone (uses paid tokens); `--split test`, `--runs`, `--only`, `--out` |
| `pnpm eval:security` | Run the prompt-injection cases (uses paid tokens); `--only <id,id>`, `--out` |
| `pnpm report:runs` | Latency, cost and errors of recent answers; `--days`, `--version`, `--json`, `--html <file>` (timeline of failed and slowest runs, `--slowest N`) |
| `pnpm data:build` | Rebuild `data/laws/` from downloaded pages |

## License

Code: Apache-2.0 (`LICENSE`). Data: statute texts are official documents without copyright; the project's own data is CC BY 4.0. See [DATA_LICENSE.md](DATA_LICENSE.md).

Security reports: [SECURITY.md](SECURITY.md). Changes: [CHANGELOG.md](CHANGELOG.md).
