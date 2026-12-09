# Camera simulator (development only). Build context: repository root (pnpm workspace).
# Same Node base image and digest as apps/web/Dockerfile. ffmpeg is for the evidence clips.
# openssl is for the development PKI (src/edge/pki-init.ts, the `pki` service).
# Two stages: `deps` has corepack and pnpm and installs the production dependencies.
# `runtime` has only node, ffmpeg, openssl and the app (AGENTS.md section 7). It runs as `node`.

FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS deps
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NODE_ENV=production
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/simulator/package.json apps/simulator/
COPY packages/edge-contract/package.json packages/edge-contract/
RUN pnpm install --frozen-lockfile --prod --filter simulator... --ignore-scripts
COPY packages/edge-contract packages/edge-contract
COPY apps/simulator apps/simulator

FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS runtime
ENV NODE_ENV=production
# Remove npm, corepack and yarn of the base image (same as apps/web/Dockerfile): the app runs `node` only.
# With the fixed zlib, OpenSSL and BusyBox packages, same as apps/web/Dockerfile (ADR 0004).
# Temporary: remove each package when the base image digest has the fixed versions (see the `runtime` comment of apps/web/Dockerfile).
RUN apk add --no-cache --upgrade ffmpeg openssl zlib libcrypto3 libssl3 busybox busybox-binsh ssl_client \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
  && mkdir -p /data /seed /releases \
  && chown node:node /data /seed /releases
# The code is owned by root and read-only for `node`. The app writes only to /data, /seed (development seed),
# /releases (release catalog of the edge update) and /tmp.
COPY --from=deps --chown=root:root /repo /repo
USER node
WORKDIR /repo/apps/simulator
EXPOSE 8700
CMD ["node", "src/main.ts"]
# Marks the development image (the simulator never runs in production, ADR 0016): `make clean-images` removes only the
# untagged images that carry this label.
LABEL cl.gchub.dev-image="simulator"
