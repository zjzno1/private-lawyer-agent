# Deployment

Two layouts are described: everything on one server with Docker Compose, and the web app on Cloudflare Pages with the API on a server behind Cloudflare. Both use the images built from the `Dockerfile` in the repository root.

| Part | Needs | Notes |
|---|---|---|
| PostgreSQL + pgvector | about 200 MB of disk for the statutes and index | Conversations grow with use |
| Ollama with `bge-m3` | about 1.2 GB of disk, 2 GB of memory | CPU is enough; indexing 2,340 articles takes a few minutes on a small server |
| API | 300 MB of memory | Calls the LLM over HTTPS |
| Web app | static files | Any static host, or the nginx image |

A server with 2 vCPUs and 4 GB of memory runs all of it.

## 1. Everything on one server

```bash
git clone https://github.com/zjzno1/private-lawyer-agent.git && cd private-lawyer-agent
cp .env.example .env
```

Edit `.env`:

| Variable | Value |
|---|---|
| `LLM_API_KEY` | Your key, which pays for every question. Leave it empty for a site where visitors use only their own keys |
| `POSTGRES_PASSWORD` | A long random password (`openssl rand -hex 24`). Set it before the first start: it is written into the database volume then |
| `PUBLIC_WEB_URL` | The address visitors open, e.g. `https://law.example.com` |
| `PUBLIC_API_URL` | The address the browser uses for the API, e.g. `https://api.law.example.com` |
| `EMBEDDING_BASE_URL_DOCKER` | `http://ollama:11434/v1` with the Ollama service below, or `http://host.docker.internal:11434/v1` if Ollama runs on the host |
| `CLIENT_IP_HEADER` | The header your proxy sets, see section 3 |

Start:

```bash
docker compose --profile ollama up -d ollama
docker compose exec ollama ollama pull bge-m3
docker compose --profile app --profile ollama up -d --build
docker compose logs -f setup          # import and indexing; ends with "search index is up to date"
curl localhost:8787/ready             # {"status":"ok",...}
```

The services listen on `127.0.0.1` only (API 8787, web 8080, database 5433). Put a reverse proxy with TLS in front, for example Caddy:

```text
law.example.com {
  reverse_proxy 127.0.0.1:8080
}
api.law.example.com {
  reverse_proxy 127.0.0.1:8787 {
    flush_interval -1          # pass server-sent events through immediately
  }
}
```

With Caddy as the only proxy set `CLIENT_IP_HEADER=x-forwarded-for`.

`setup` runs on every `up`: it applies migrations and adds only what is missing, so it takes seconds after the first time. `api` starts only after it succeeded.

## 2. Web app on Cloudflare Pages, API on a server

The web app is a static export, so Cloudflare Pages can serve it.

1. Pages → Create → connect the repository.
2. Build command: `pnpm install --frozen-lockfile && pnpm --filter @pla/web build`
3. Build output directory: `apps/web/out`
4. Environment variables: `NODE_VERSION=24`, `NEXT_PUBLIC_API_BASE_URL=https://api.law.example.com`. The address is written into the pages at build time; change it and rebuild.

Give the Pages project a custom domain on the same site as the API, e.g. `law.example.com` for the pages and `api.law.example.com` for the API. On `*.pages.dev` the two are different sites, and browsers do not send the login cookie to the API: everything else works, logging in does not.

On the server run everything except `web` (`docker compose --profile app up -d --build postgres setup api`, plus Ollama), with `PUBLIC_WEB_URL` set to the Pages address so the API accepts requests from it.

## 3. Behind Cloudflare

Proxy the API host through Cloudflare (orange cloud):

- `CLIENT_IP_HEADER=cf-connecting-ip`, otherwise every visitor shares Cloudflare's addresses and the rate limits.
- Allow connections to the server only from [Cloudflare's IP ranges](https://www.cloudflare.com/ips/), for example with the firewall of your provider. If the API can be reached directly, anybody can send a made-up `cf-connecting-ip` and escape the rate limits.
- Answers stream as server-sent events for up to three minutes. Cloudflare closes a proxied connection that stays silent for about 100 seconds; the API sends a comment every 15 seconds to prevent that, and sets `X-Accel-Buffering: no` for proxies that buffer.
- Cache nothing under `/api/v1/chat`, `/api/v1/runs`, `/api/v1/conversations` and `/api/v1/auth`; the API already sends `Cache-Control: no-store` there. Statute searches are marked `private`.
- Run one API process, or make reconnects reach the process that runs the answer (sticky sessions): answers in progress live in the process's memory.

## 4. Operating it

| Task | How |
|---|---|
| Update | `git pull && docker compose --profile app up -d --build`. Migrations run in `setup` before the new API starts |
| Back up | `docker compose exec postgres pg_dump -U pla -Fc pla > pla-$(date +%F).dump`. Conversations are personal data: store backups encrypted and delete old ones |
| Restore | `docker compose exec -T postgres pg_restore -U pla -d pla --clean < pla-2026-12-15.dump` |
| Costs and errors | `pnpm report:runs --days 7` from a checkout with `DATABASE_URL` pointing at the database, or `--html runs.html` for timelines |
| Logs | `docker compose logs api`. Logs contain no questions or answers |
| Spending limit | `RATE_LIMIT_DAILY_TOTAL` caps the questions per day; also set a limit at your LLM provider |

## 5. Before opening it to the public

- Read [SECURITY.md](../SECURITY.md), in particular the note on generative AI service obligations.
- Set a strong `POSTGRES_PASSWORD` and keep port 5433 closed.
- Check that `/ready` reports `ok` and that a question from a phone on mobile data is counted under its own address (`pnpm report:runs` shows the run; the rate limit applies per address).
