# syntax=docker/dockerfile:1
# One file, three images: `api` (HTTP service), `web` (static site behind nginx) and `tools` (database
# migrations, statute import and search indexing, run once before the API starts).

FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /app

# Manifests only: the install layers below are rebuilt only when dependencies change, not on every edit.
FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/mcp/package.json apps/mcp/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/ingest/package.json packages/ingest/
COPY packages/evaluation/package.json packages/evaluation/

# ---- api ----------------------------------------------------------------------------------------------
FROM manifests AS api-deps
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod --filter @pla/api...

FROM base AS api
ENV NODE_ENV=production
COPY --from=api-deps /app ./
COPY packages/shared packages/shared
COPY packages/core packages/core
COPY packages/db packages/db
COPY apps/api apps/api
USER node
WORKDIR /app/apps/api
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || 8787) + '/ready').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "--import", "tsx", "src/server.ts"]

# ---- tools --------------------------------------------------------------------------------------------
FROM manifests AS tools-deps
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod --filter @pla/ingest...

FROM base AS tools
ENV NODE_ENV=production
COPY --from=tools-deps /app ./
COPY packages/shared packages/shared
COPY packages/core packages/core
COPY packages/db packages/db
COPY packages/ingest packages/ingest
COPY data/sources.json data/
COPY data/laws data/laws
COPY data/corrections data/corrections
USER node
WORKDIR /app/packages/ingest
# Both steps only add what is missing or changed, so running them on every start is cheap. Called directly:
# `pnpm run` would first try to re-install dependencies, which the read-only store does not allow.
CMD ["sh", "-c", "node --import tsx src/cli/import.ts && node --import tsx src/cli/index.ts"]

# ---- web ----------------------------------------------------------------------------------------------
FROM manifests AS web-build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter @pla/web...
COPY packages/shared packages/shared
COPY apps/web apps/web
# The address the visitor's browser uses to reach the API; it is written into the pages.
ARG NEXT_PUBLIC_API_BASE_URL=http://localhost:8787
ENV NEXT_PUBLIC_API_BASE_URL=$NEXT_PUBLIC_API_BASE_URL NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @pla/web build

FROM nginxinc/nginx-unprivileged:1.29-alpine AS web
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/apps/web/out /usr/share/nginx/html
EXPOSE 8080
