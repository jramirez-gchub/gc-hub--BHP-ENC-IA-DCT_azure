# Build context: repository root (pnpm workspace).
# Production swaps the runtime base for the Docker Hardened Images Node image (ADR 0004).

# ---- Development: `nuxt dev` with hot reload (make dev). Never use this target in other environments. ----
# Source arrives with `docker compose watch` (infra/compose.dev.yaml). Runs as the `node` user.
FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS dev
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME=/opt/corepack NUXT_TELEMETRY_DISABLED=1
RUN corepack enable && mkdir -p /opt/corepack /repo && chown node:node /opt/corepack /repo
USER node
WORKDIR /repo
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter web... --ignore-scripts
COPY --chown=node:node apps/web apps/web
# Synthetic data for the Ola 1 mock mode. Only the dev stage has it (ADR 0011).
COPY --chown=node:node fixtures/ola1 fixtures/ola1
RUN pnpm --filter web exec nuxt prepare
WORKDIR /repo/apps/web
EXPOSE 3100
CMD ["pnpm", "exec", "nuxt", "dev", "--host", "0.0.0.0", "--port", "3100"]

# ---- Production build and runtime (CI builds with --target runtime). ----
FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NUXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter web... --ignore-scripts
COPY apps/web apps/web
RUN pnpm --filter web exec nuxt prepare && pnpm --filter web build

FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS runtime
ENV NODE_ENV=production NUXT_TELEMETRY_DISABLED=1 PORT=3000 HOST=0.0.0.0
WORKDIR /app
COPY --from=build --chown=root:root /repo/apps/web/.output ./.output
USER node
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
