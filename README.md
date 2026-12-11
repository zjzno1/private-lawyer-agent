# private-lawyer-agent

An open-source AI legal assistant powered by RAG and Agent technology. Helping individuals understand legal issues, retrieve authoritative legal sources, analyze cases, and connect with qualified lawyers.

The first release focuses on **Chinese civil law (the Civil Code and its contract-law interpretations)**. Every cited article is checked against the stored statute text and version before it is shown.

> ⚠️ Research aid only. Output is not legal advice.

## Stack

| Layer | Choice |
|---|---|
| Runtime | Node.js 24, pnpm workspaces, TypeScript |
| API | Hono (`apps/api`) |
| Web | Next.js + React (`apps/web`) |
| Data | PostgreSQL + pgvector |
| LLM | Any OpenAI-compatible endpoint (DeepSeek by default) |
| Embedding | Local Ollama (`bge-m3`) |

## Repository layout

```text
apps/
  api/            HTTP API (routes → services → packages)
  web/            Next.js frontend; talks to the API over HTTP only
packages/
  shared/         Zod schemas and types shared by API and web
  core/           Configuration and domain logic (LLM, retrieval, agent)
  db/             Database access (connection pool, schema, migrations)
  ingest/         Offline tooling that turns official pages into verified articles
data/
  sources.json    Origin, SHA-256 and period of validity of every text
  laws/           One JSON object per article
  corrections/    Documented fixes for errors in the source pages
```

Module boundaries are enforced by `pnpm lint:deps` (see `.dependency-cruiser.cjs`).

## Getting started

Prerequisites: Node.js 24, pnpm, Docker.

```bash
pnpm install
cp .env.example .env          # then fill in LLM_API_KEY
pnpm db:up                    # PostgreSQL + pgvector on localhost:5433
pnpm data:import              # create the tables and load the statutes
pnpm dev                      # API on :8787, web on :3010
```

Check the API:

```bash
curl localhost:8787/health    # liveness
curl localhost:8787/ready     # readiness (checks the database)
```

Ask a question from the command line (the answer arrives as server-sent events):

```bash
curl -N localhost:8787/api/v1/chat \
  -H 'content-type: application/json' \
  -d '{"messages":[{"role":"user","content":"合同里的违约金定得太高，可以要求降低吗？"}]}'
```

> Statute retrieval is not connected yet: answers come from the model alone and are labelled as unverified.

### Using another model

Set `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL` to any OpenAI-compatible endpoint. For vendors other than DeepSeek also set `LLM_VENDOR=openai-compatible`, which stops the client from sending DeepSeek-specific parameters.

## Statute data

| Text | In force | Articles |
|---|---|---|
| 民法典 | since 2021-01-01 | 1260 |
| 民法典总则编解释（法释〔2022〕6号） | since 2022-03-01 | 39 |
| 民法典合同编通则解释（法释〔2023〕13号） | since 2023-12-05 | 69 |
| 合同法 | 1999-10-01 to 2020-12-31 | 428 |

The repealed Contract Law is kept because it still governs many older contracts. Each version has a validity period, and the database rejects overlapping versions of the same law.

`pnpm data:import` can be run repeatedly; it only writes articles that changed. `pnpm data:build` regenerates `data/laws/` from the pages in `data/raw/` (not committed). It stops if a page no longer matches its recorded hash, if an article is missing, or if a correction does not match the source text.

Statutes and judicial interpretations are official documents and not subject to copyright in China (Copyright Law, Article 5). Always check the official publication before relying on a text.

## Scripts

| Command | Description |
|---|---|
| `pnpm dev` | Run API and web in watch mode |
| `pnpm check` | Lint, dependency rules, type check and tests |
| `pnpm test` | Unit tests; integration tests run when `DATABASE_URL` is set |
| `LIVE_TEST=1 pnpm test live` | Tests against the configured LLM endpoint (uses paid tokens) |
| `pnpm db:up` / `pnpm db:down` | Start / stop the local database |
| `pnpm db:migrate` | Apply database migrations only |
| `pnpm data:import` | Apply migrations and load `data/laws/` |
| `pnpm data:build` | Rebuild `data/laws/` from downloaded pages |

## License

Apache-2.0
