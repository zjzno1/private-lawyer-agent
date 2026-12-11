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
```

Module boundaries are enforced by `pnpm lint:deps` (see `.dependency-cruiser.cjs`).

## Getting started

Prerequisites: Node.js 24, pnpm, Docker.

```bash
pnpm install
cp .env.example .env          # then fill in LLM_API_KEY
pnpm db:up                    # PostgreSQL + pgvector on localhost:5433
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

## Scripts

| Command | Description |
|---|---|
| `pnpm dev` | Run API and web in watch mode |
| `pnpm check` | Lint, dependency rules, type check and tests |
| `pnpm test` | Unit tests; integration tests run when `DATABASE_URL` is set |
| `LIVE_TEST=1 pnpm test live` | Tests against the configured LLM endpoint (uses paid tokens) |
| `pnpm db:up` / `pnpm db:down` | Start / stop the local database |

## License

Apache-2.0
