# Build context: repository root (pnpm workspace).
# Production swaps the runtime base for the Docker Hardened Images Node image (ADR 0004).

# ---- Development: `nuxt dev` with hot reload (make dev). Never use this target in other environments. ----
# Source arrives with `docker compose watch` (infra/compose.dev.yaml). Runs as the `node` user.
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS dev
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME=/opt/corepack NUXT_TELEMETRY_DISABLED=1
# The fixed zlib, OpenSSL and BusyBox packages, same as `runtime` (ADR 0004): the AKS pipeline scans this target.
# Temporary: remove each package when the base image digest has the fixed versions (see the `runtime` comment).
RUN apk add --no-cache --upgrade zlib libcrypto3 libssl3 busybox busybox-binsh ssl_client \
  && corepack enable && mkdir -p /opt/corepack /repo && chown node:node /opt/corepack /repo
USER node
WORKDIR /repo
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node apps/web/package.json apps/web/
# Workspace package of the I2 contract (edge and cloud, sim mode). It ships TypeScript source only.
COPY --chown=node:node packages/edge-contract/package.json packages/edge-contract/
RUN pnpm install --frozen-lockfile --filter web... --ignore-scripts
COPY --chown=node:node packages/edge-contract packages/edge-contract
COPY --chown=node:node apps/web apps/web
# Frozen development seed of the control tower (ADR 0020): the tests read it (`docker exec gchub-web-1 pnpm test`). The app does not load it. Only the dev stage has it.
COPY --chown=node:node fixtures/seed fixtures/seed
RUN pnpm --filter web exec nuxt prepare
WORKDIR /repo/apps/web
EXPOSE 3100
CMD ["pnpm", "exec", "nuxt", "dev", "--host", "0.0.0.0", "--port", "3100"]
# Marks the development image. A rebuild leaves the image of before without a tag: `make clean-images` removes only
# the untagged images that carry this label, never an image of another project. Last instruction: it costs no cache.
LABEL cl.gchub.dev-image="web"

# ---- Database migrations for the deployment pipeline (ADR 0025 section 8): --target migrate. ----
# Runs `node server/database/migrate.ts` (Node type stripping) with the owner login, then exits. The image has the
# migration files and kysely, tedious and tarn with their dependencies, copied from the frozen lockfile install.
# No package manager at run time, same rule as `runtime`. Input: DATABASE_* (server/database/migrate.ts).
# These stages sit before `build` so that `runtime`, the last stage, stays the default target.
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS migrate-deps
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/edge-contract/package.json packages/edge-contract/
RUN pnpm install --frozen-lockfile --filter web --prod --ignore-scripts
COPY apps/web/scripts/copy-runtime-deps.mjs /tmp/copy-runtime-deps.mjs
RUN node /tmp/copy-runtime-deps.mjs apps/web /out kysely tedious tarn \
  && printf '{"private":true,"type":"module"}\n' > /out/package.json

FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS migrate
ENV NODE_ENV=production
# Same clean-up as `runtime`: no npm, corepack or yarn, and the fixed zlib, OpenSSL and BusyBox packages (ADR 0004).
RUN apk add --no-cache --upgrade zlib libcrypto3 libssl3 busybox busybox-binsh ssl_client \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
WORKDIR /app
COPY --from=migrate-deps --chown=root:root /out/ ./
COPY --chown=root:root apps/web/server/database/connection.ts apps/web/server/database/migrate.ts apps/web/server/database/schema.ts ./server/database/
COPY --chown=root:root apps/web/server/database/migrations/ ./server/database/migrations/
USER node
CMD ["node", "server/database/migrate.ts"]

# ---- Production build and runtime (CI builds with --target runtime). ----
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NUXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/edge-contract/package.json packages/edge-contract/
RUN pnpm install --frozen-lockfile --filter web... --ignore-scripts
# Nitro bundles the TypeScript of the contract into .output: the runtime stage needs no copy of it.
COPY packages/edge-contract packages/edge-contract
COPY apps/web apps/web
RUN pnpm --filter web exec nuxt prepare && pnpm --filter web build

FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS runtime
ENV NODE_ENV=production NUXT_TELEMETRY_DISABLED=1 PORT=3000 HOST=0.0.0.0
# The runtime runs `node` only. Remove npm, corepack and yarn of the base image: their bundled packages
# are not used and add vulnerabilities to the image scan. Take the fixed zlib and OpenSSL libraries of the
# Alpine repository: temporary, remove each package from the `apk add` when the base image digest has
# zlib 1.4 or later, libcrypto3 and libssl3 3.5.9-r1 or later, and busybox, busybox-binsh and ssl_client
# 1.37.0-r32 or later (CVE-2026-140044) (ADR 0004).
RUN apk add --no-cache --upgrade zlib libcrypto3 libssl3 busybox busybox-binsh ssl_client \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
WORKDIR /app
COPY --from=build --chown=root:root /repo/apps/web/.output ./.output
USER node
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
