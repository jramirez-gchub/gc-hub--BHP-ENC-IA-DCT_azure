# Camera simulator (development only). Build context: repository root (pnpm workspace).
# Same Node base image and digest as apps/web/Dockerfile. ffmpeg is for the evidence clips.
# openssl is for the development PKI (src/edge/pki-init.ts, the `pki` service).
FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME=/opt/corepack NODE_ENV=production
RUN apk add --no-cache ffmpeg openssl \
  && corepack enable \
  && mkdir -p /opt/corepack /repo /data \
  && chown node:node /opt/corepack /repo /data
USER node
WORKDIR /repo
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node apps/simulator/package.json apps/simulator/
COPY --chown=node:node packages/edge-contract/package.json packages/edge-contract/
RUN pnpm install --frozen-lockfile --filter simulator... --ignore-scripts
COPY --chown=node:node packages/edge-contract packages/edge-contract
COPY --chown=node:node apps/simulator apps/simulator
WORKDIR /repo/apps/simulator
EXPOSE 8700
CMD ["node", "src/main.ts"]
