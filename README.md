# private-lawyer-agent

**English** | [简体中文](README.zh-CN.md)

An open-source research assistant for Chinese contract and civil law. Ask a question in plain language; the agent works out which law applied on the relevant day, retrieves the articles in force at that time, writes an analysis, and **checks every quote word for word against the stored statute text** before it shows the answer.

> ⚠️ Research aid only. The output is not legal advice and does not replace a lawyer.

**What it covers:** the Civil Code and four judicial interpretations, plus the repealed Contract Law, Property Law, Guarantee Law and Technology Contract Law for older contracts. **What it does not cover:** case law, other areas of law (criminal, labour, tax, administrative), and facts you leave out.

## Contents

- [Features](#features)
- [How an answer is made](#how-an-answer-is-made)
- [Quick start](#quick-start)
- [Usage](#usage)
- [Configuration](#configuration)
- [Architecture](#architecture)
- [HTTP API](#http-api)
- [MCP server](#mcp-server)
- [Statute data](#statute-data)
- [Retrieval and answer quality](#retrieval-and-answer-quality)
- [Security and privacy](#security-and-privacy)
- [Development](#development)
- [Deployment](#deployment)
- [License](#license)

## Features

- **Answers tied to the right version of the law.** The agent extracts when the contract was made and when the dispute arose; a 2019 contract is answered under the Contract Law, a 2023 one under the Civil Code, and facts that span 2021-01-01 get both.
- **Verified quotes.** Every quote is compared with the stored text character by character. A draft that fails goes back to the model with the reasons; whatever still fails is removed.
- **Clarifying questions.** Vague questions get a question back; topics outside civil law get a short notice.
- **Hybrid retrieval.** Direct lookup of cited articles, BM25 over Chinese word segments and `bge-m3` vectors, merged with reciprocal rank fusion. Keyword search keeps working when the embedding service is down.
- **Web app.** Progress steps while the answer is made, quotes that expand to the full article with the quoted words highlighted, conversation history, and a statute search page (`/laws`).
- **Optional accounts.** User name and password, server-side sessions in an `HttpOnly` cookie; conversations follow the account to other devices.
- **Bring your own key.** Visitors can enter their own model API key. It stays in their browser and goes along with each question; the server uses it for that answer and neither stores nor logs it. A public site can run without a key of its own.
- **Reconnecting.** Answers run apart from the connection. A dropped connection resumes from the last event it saw without paying for the answer again.
- **Resumable runs.** The agent's state is saved after every step, so retrying a failed answer continues from the last finished step.
- **MCP server.** Three read-only tools (search, look up, verify a quote) for Claude Desktop, Cursor, Cline and other MCP clients.
- **Cost control and observability.** Per-address and site-wide limits, and one record per run with the duration, tokens and estimated cost of every step. Records contain no questions or answers.
- **Measured.** On 39 unseen exam questions, 92% of answers were right with every quote word for word, against 77% for the same model without retrieval ([details and limits](#retrieval-and-answer-quality)). The retrieval, exam and prompt-injection evaluations ship with the code.

## How an answer is made

```text
understand ─► search ─► analyze ─► verify ─► answer
                 ▲         │  ▲       │
                 └─ more ──┘  └ revise ┘
```

1. **Understand** (fast model) rewrites the question in statutory terms and extracts the dates that decide which law applies.
2. **Search** finds the articles in force on that day. If the facts span the change from the Contract Law to the Civil Code, both are searched and the answer says so.
3. **Analyze** (main model) writes a structured answer: conclusion, analysis points with quotes, open questions and next steps. It may ask for one more search.
4. **Verify** checks every quote against the stored text and rejects article and case numbers that were not retrieved. A failed draft goes back with the reasons, at most `AGENT_MAX_RETRIES` times.

The stream carries progress steps rather than tokens, because an answer is shown only after it has been verified. Verification guarantees that a quoted article exists and says exactly that; it does not guarantee that the legal reasoning is right.

## Quick start

You need an API key for DeepSeek or any other OpenAI-compatible endpoint.

### With Docker

```bash
cp .env.example .env          # fill in LLM_API_KEY
docker compose --profile ollama up -d ollama
docker compose exec ollama ollama pull bge-m3
docker compose --profile app --profile ollama up -d --build
```

Open http://localhost:8080. The `setup` container applies the migrations, imports the statutes and builds the search index before the API starts; follow it with `docker compose logs -f setup`. With Ollama already installed on the host, leave out `--profile ollama` and set `EMBEDDING_BASE_URL_DOCKER=http://host.docker.internal:11434/v1`.

### For development

Prerequisites: Node.js 24, pnpm, Docker and [Ollama](https://ollama.com).

```bash
pnpm install
cp .env.example .env          # fill in LLM_API_KEY
pnpm db:up                    # PostgreSQL + pgvector on localhost:5433
pnpm data:import              # apply migrations and load the statutes
ollama pull bge-m3            # embedding model, about 1.2 GB
pnpm data:index               # build the search index, about one minute
pnpm dev                      # API on :8787, web app on :3010
```

Open http://localhost:3010. Check the API with `curl localhost:8787/health` (process is up) and `curl localhost:8787/ready` (database reachable).

Use `localhost` for both the web app and the API: `localhost` and `127.0.0.1` are different sites, and the login cookie is not sent across sites.

## Usage

### Web app

| Page | What you can do |
|---|---|
| `/` | Ask, answer follow-up questions, stop an answer, expand a quote to the full article, open earlier conversations |
| `/laws` | Search the statutes by keywords or citation (`合同法第114条`) for a given day, without a model |
| `/api-key` | Enter, replace or remove your own model API key |
| `/login` | Log in or create an account; conversations asked before move into it |
| `/account` | Change the password (other devices are logged out), log out, delete the account |

### Command line

| Command | Description | Paid tokens |
|---|---|---|
| `pnpm agent:ask "<question>"` | Run the agent and print every step with its duration and cost | yes |
| `pnpm data:search "<query>" --as-of 2019-06-01` | Search the statutes; `--limit` | no |
| `pnpm report:runs --days 7` | Latency, cost and errors of recent answers; `--json`, `--version`, `--html <file>` | no |
| `pnpm eval:retrieval` | Retrieval quality on labelled queries; `--split dev`, `--rewrite` (calls the model) | no |
| `pnpm eval:exam --file <questions.jsonl>` | Agent versus the same model answering from memory | yes |
| `pnpm eval:security` | Prompt-injection cases | yes |

Example: `pnpm agent:ask "租客没经过我同意把房子转租给别人，我能收回房子吗？"`

### HTTP

```bash
TOKEN=$(openssl rand -hex 32)   # identifies a visitor; keep it to continue the conversation
curl -N localhost:8787/api/v1/chat \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $TOKEN" \
  -d '{"content":"合同里的违约金定得太高，可以要求降低吗？"}'
```

Progress and the answer arrive as server-sent events. See [HTTP API](#http-api) for all endpoints.

## Configuration

All settings are environment variables, read from `.env` in development (see [.env.example](.env.example)) and validated at startup.

| Variable | Default | Description |
|---|---|---|
| `LLM_API_KEY` | — | Pays for all questions. Empty: visitors need their own key, and the command-line tools that call the model do not run |
| `LLM_BASE_URL` | `https://api.deepseek.com` | Any OpenAI-compatible endpoint |
| `LLM_VENDOR` | `deepseek` | Set `openai-compatible` for other vendors, which stops DeepSeek-specific parameters |
| `LLM_MODEL` / `LLM_FAST_MODEL` | `deepseek-flash` | Model for the analysis / for understanding the question |
| `LLM_TIMEOUT_MS` / `LLM_MAX_RETRIES` | 60000 / 2 | Per call |
| `EMBEDDING_BASE_URL` / `EMBEDDING_MODEL` / `EMBEDDING_DIMENSION` | Ollama / `bge-m3` / 1024 | Changing the model requires `pnpm data:index` |
| `EMBEDDING_API_KEY` | — | Only for hosted embedding services |
| `DATABASE_URL` | `postgres://pla:pla_dev@localhost:5433/pla` | |
| `API_PORT` | 8787 | |
| `CORS_ORIGINS` | `http://localhost:3010` | Comma-separated web app origins; other origins cannot make changing requests |
| `NEXT_PUBLIC_API_BASE_URL` | `http://localhost:8787` | Written into the web app **at build time** |
| `AGENT_MAX_STEPS` / `AGENT_MAX_RETRIES` / `AGENT_MAX_RUN_SECONDS` | 24 / 2 / 180 | Limits per answer |
| `CONVERSATION_RETENTION_DAYS` | 90 | Conversations without a new question are deleted after this |
| `SESSION_DAYS` | 30 | Logged-in sessions unused this long end |
| `AUTH_COOKIE_SECURE` | true | Set false only for plain HTTP on a host other than localhost |
| `RATE_LIMIT_IP_PER_HOUR` / `RATE_LIMIT_IP_PER_DAY` | 20 / 100 | Questions per address |
| `RATE_LIMIT_DAILY_TOTAL` | 1000 | Questions of all visitors per day (China time) |
| `CLIENT_IP_HEADER` | — | Header with the visitor's address behind a proxy, e.g. `cf-connecting-ip` |
| `LOG_LEVEL` | `info` | |

Docker Compose adds `POSTGRES_PASSWORD`, `PUBLIC_WEB_URL`, `PUBLIC_API_URL`, `EMBEDDING_BASE_URL_DOCKER` and the host ports.

## Architecture

```text
apps/
  api/            HTTP API (Hono): routes → services → packages
  web/            Next.js web app, exported as static files; talks to the API over HTTP only
  mcp/            MCP server (stdio)
packages/
  shared/         Zod schemas and types shared by API and web
  core/           Domain logic: configuration, LLM client, retrieval, agent
  db/             PostgreSQL access: schema, migrations, stores
  ingest/         Offline: official pages → verified articles → database → search index
  evaluation/     Offline: retrieval, exam and security evaluations, run reports
data/
  sources.json    Origin, SHA-256 and period of validity of every text
  laws/           One JSON object per article
  corrections/    Documented fixes for errors in the source pages
  evaluation/     Labelled queries and attack cases
docs/             Deployment and security
```

| Layer | Choice |
|---|---|
| Runtime | Node.js 24, pnpm workspaces, TypeScript |
| API | Hono, server-sent events |
| Agent | LangGraph.js with PostgreSQL checkpoints |
| Data | PostgreSQL 17 + pgvector, Drizzle ORM |
| LLM | Any OpenAI-compatible endpoint (DeepSeek by default) |
| Embedding | Local Ollama (`bge-m3`) |
| Web | Next.js, React, CSS Modules |
| Tests | Vitest, Playwright |

Module boundaries are checked by `pnpm lint:deps` ([.dependency-cruiser.cjs](.dependency-cruiser.cjs)): `shared` depends on nothing internal, apps do not import each other, the web app uses only `shared`, routes reach the database only through services, the agent reaches it only through interfaces, and online code never depends on the offline tools.

## HTTP API

Every endpoint is under `/api/v1` except the health checks. Errors are JSON `{"error": {"code", "message"}}`.

### Who is asking

Without an account the client sends `Authorization: Bearer <token>`, a random token it keeps (the web app does this by itself); the server stores only its SHA-256, and a lost token cannot be recovered. With an account the session cookie identifies the user. Conversations of one owner are invisible to everybody else.

### Asking and conversations

| Request | Effect |
|---|---|
| `POST /chat` with `{"content"}` | Ask in a new conversation; the `start` event carries its id |
| `POST /chat` with `{"conversationId", "content"}` | Ask a follow-up question |
| `POST /chat` with `{"conversationId", "retry": true}` | Answer the last question if it has none yet, continuing from the last finished step; otherwise send the stored answer again |
| `GET /model` | The model, the host it runs at and whether a key is needed |
| `GET /conversations` | The 100 most recently used conversations |
| `GET /conversations/:id` | All questions and answers |
| `DELETE /conversations/:id` | Delete the conversation |

With `X-LLM-API-Key: <key>` a question is paid for by that key instead of the server's.

The history given to the model (the last ten questions) comes from the database, not from the client.

### Reconnecting

Every event has an SSE id `<run>:<seq>`.

| Request | Effect |
|---|---|
| `GET /runs/:run/events?after=<seq>` | The events after `seq`, then the rest live; `Last-Event-ID: <run>:<seq>` works too |
| `GET /runs?conversationId=<id>` | The answer still being written for a conversation, e.g. after a reload |
| `POST /runs/:run/cancel` | Stop the answer |

A visitor's answer that nobody listens to is cancelled after 30 seconds; an account's answer goes on to the end. Finished runs are kept for five minutes. Runs live in the API process, so several API processes need sticky sessions. The web app reconnects by itself with backoff, waits while the browser is offline, and treats 45 seconds without data as a dead connection.

### Accounts

| Request | Effect |
|---|---|
| `POST /auth/register` with `{"username", "password"}` | Create an account and log in (201); 409 if the name is taken |
| `POST /auth/login` with `{"username", "password"}` | Log in; the same 401 for an unknown name and a wrong password |
| `GET /auth/me` | `{"account": {"username"}}` or `{"account": null}` |
| `POST /auth/logout` | End this session |
| `POST /auth/password` with `{"currentPassword", "newPassword"}` | Change the password and end every other session |
| `DELETE /auth/account` with `{"password"}` | Delete the account and its conversations |

No e-mail address is collected, so a forgotten password cannot be reset.

### Statute search

`GET /laws/search?q=<keywords or citation>&asOf=YYYY-MM-DD` searches without a model. `asOf` (default: today in China) decides which version applies; an article named explicitly is returned even when it was not in force that day, marked `inForce: false`. No token needed.

### Health

`GET /health` answers while the process runs; `GET /ready` also checks the database.

## MCP server

`apps/mcp` makes the statute database available to MCP clients. It runs as a child process of the client over stdio and needs the database and the embedding service, but no LLM key.

| Tool | Input | Returns |
|---|---|---|
| `search_laws` | `query`, `as_of?`, `limit?` (1–10) | The most relevant articles, full text, with the dates each version was in force |
| `get_article` | `citation` such as `民法典第586条`, `as_of?` | One article in the version that applied on that day, or `found: false` |
| `verify_quote` | `citation`, `quote`, `as_of?` | `exact`, `altered` or `unknown` |

All tools are read-only. Client configuration (absolute path to this repository):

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

`pnpm --filter @pla/mcp smoke` starts the server the same way and calls each tool once. For interactive debugging: `npx @modelcontextprotocol/inspector pnpm --silent --dir apps/mcp start`.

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

Repealed texts are kept because they still govern older contracts. Each version has a validity period, and the database rejects overlapping versions of the same law.

Some repealed laws are no longer online at their official source. 物权法 comes from a mirror of the gov.cn page, 担保法 and 技术合同法 from Wikisource. These and every text added after them were compared article by article with a second copy ([LawRefBook/Laws](https://github.com/LawRefBook/Laws)); the one difference found (物权法 article 16) is documented in `data/corrections/`.

`pnpm data:import` and `pnpm data:index` only process what changed and can be run repeatedly. `pnpm data:build` regenerates `data/laws/` from downloaded pages in `data/raw/` (not committed) and stops if a page no longer matches its recorded hash, an article is missing, or a correction does not match. Always check the official publication before relying on a text.

## Retrieval and answer quality

Every search takes a date and only considers the laws in force on that day. On 40 labelled queries (`pnpm eval:retrieval`):

| Method | Recall@5 | Recall@10 | MRR@10 |
|---|---|---|---|
| Keyword (BM25) | 0.613 | 0.650 | 0.509 |
| Vector | 0.813 | 0.838 | 0.722 |
| Hybrid | 0.775 | 0.887 | 0.673 |
| Hybrid + query rewriting (`--rewrite`) | 0.875 | 0.988 | 0.818 |

The set is small (one query is 2.5 points) and its labels were checked against the statute text but not reviewed by a lawyer.

`pnpm eval:exam` puts multiple-choice questions to the agent and to the same model answering from memory, with the same reasoning effort. A question counts as correct only if exactly the right options are chosen. Below are 39 civil-law questions (property, personality rights, family, succession, torts) from China's 2022–2025 national legal professional exams, none of them used while developing the agent; two runs each, with `deepseek-flash`:

| | Agent | Same model, no retrieval |
|---|---|---|
| **Correct, and every checkable quote word for word** | **72 of 78 (92%)** | 60 of 78 (77%) |
| Correct, forgiving small slips in Civil Code quotes | 72 of 78 (92%) | 66 of 78 (85%) |
| Correct options, quotes ignored | 72 of 78 (92%) | 70 of 78 (90%) |
| Median time | 29 s | 23 s |
| Cost per answer | $0.0057 | $0.0049 |

**The agent gives 15 points more answers that are right and quoted word for word** (95% interval 6 to 26 points, resampling questions). The gain is in the quotes, not in choosing options: there the 3-point difference is within the margin of error. Most of the model's misquotes on this set are a few wrong words; the rest cite the wrong article or rewrite the rule. All 527 of the agent's quotes match the statute, because answers are checked against it before they are shown. Quotes from laws outside the database cannot be checked and are not counted against either side.

The set is small, and exam questions are not real cases. The questions are not part of this repository; the file format is one JSON object per line:

```json
{"id": "q1", "split": "dev", "topic": "合同", "asOf": "2026-12-01", "question": "…", "options": {"A": "…", "B": "…", "C": "…", "D": "…"}, "answer": ["A", "C"], "expected": ["civil-code-2020:586"]}
```

An optional `"kind"` (`"single"`, `"multiple"` or `"indefinite"`) is the question type printed on the exam paper; both sides are told it, as they were in the run above.

## Security and privacy

- **Prompt injection.** The model has no tools with side effects and never decides whose data it sees. Every answer passes rule-based checks before it is shown: quotes must match the statute, and links, contact details and odds of winning are removed. `pnpm eval:security` runs 20 attacks and harmless look-alikes. Threat model: [docs/security.md](docs/security.md).
- **Passwords.** 8 to 128 characters; scrypt (N = 2^15, r = 8, p = 1, 16-byte salt). A hash made with weaker parameters is replaced at the next login.
- **Sessions.** A random 256-bit token in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie (`__Host-pla_session`); the database stores only its SHA-256. Changing requests from an `Origin` not in `CORS_ORIGINS` are refused. The web app and the API must be on the same site (e.g. `law.example.com` and `api.law.example.com`).
- **Rate limits.** Questions per address per hour and per day, a site-wide daily total, one running answer per visitor or account and three per address; IPv6 is counted per /64. Logins and sign-ups: 30 per address and 10 per user name per hour; statute search: 30 per address per minute. Rejected requests get 429 with `Retry-After`. Question counters are stored in PostgreSQL. Behind a proxy set `CLIENT_IP_HEADER` and make sure the API cannot be reached around the proxy.
- **Stored data.** Conversations are kept until `CONVERSATION_RETENTION_DAYS` pass without a new question and are stored unencrypted, so restrict access to the database and its backups. Saved agent state is deleted once the answer is stored.
- **Run records.** Every run, including failed and cancelled ones, records the duration, tokens, cached tokens, estimated cost and retries of each step, never the question, answer or search words; kept 180 days. Costs are estimates from `packages/core/src/llm/pricing.ts`.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Development

| Command | Description |
|---|---|
| `pnpm dev` / `pnpm dev:api` / `pnpm dev:web` | Run in watch mode |
| `pnpm check` | Lint, dependency rules, type check and tests |
| `pnpm test` / `pnpm test:watch` | Unit tests; integration tests run when `DATABASE_URL` is set |
| `pnpm --filter @pla/web test:e2e` | Browser tests with a fake model on a copy of the local database (`<name>_e2e`). First run: `pnpm --filter @pla/web exec playwright install chromium`. Stop `pnpm dev` first |
| `LIVE_TEST=1 pnpm test live` | Tests against the configured LLM endpoint (paid tokens) |
| `pnpm db:up` / `pnpm db:down` | Start / stop the local database |
| `pnpm docs:preview` | Browse the project's Markdown files in the browser (:4000); on macOS you can also double-click `预览文档.command` |
| `pnpm db:migrate` | Apply database migrations only |
| `pnpm --filter @pla/db generate` | Generate a migration after changing `packages/db/src/schema.ts` |
| `pnpm data:import` / `pnpm data:index` / `pnpm data:build` | See [Statute data](#statute-data) |
| `pnpm --filter @pla/mcp start` | Run the MCP server on stdio |

The browser tests replace only the model: a fake OpenAI-compatible server copies sentences from the retrieved articles, so retrieval, verification and revision run for real.

## Deployment

The Dockerfile builds three images: `api`, `tools` (migrations, import and indexing, run once before the API starts) and `web` (static files behind nginx, non-root). [docs/deployment.md](docs/deployment.md) describes a single server, and Cloudflare Pages plus a server, including what to check before opening it to the public.

## License

Code: [Apache-2.0](LICENSE). Data: statutes and judicial interpretations are official documents and not subject to copyright in China (Copyright Law, Article 5); the project's own data is CC BY 4.0. See [DATA_LICENSE.md](DATA_LICENSE.md). Changes: [CHANGELOG.md](CHANGELOG.md).
