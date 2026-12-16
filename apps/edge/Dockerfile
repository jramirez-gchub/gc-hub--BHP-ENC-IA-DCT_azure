# hss-edge, the real edge agent (ADR 0033). Build context: apps/edge.
#   docker build --target runtime -t gchub-edge:dev apps/edge
# Base images use tag and digest. Python 3.12 runs the image; the code also supports 3.10 (ZED Box, JetPack 6).

# uv binary only (distroless image). Version 0.13.12, released 2026-12-01: older than the 7-day quarantine.
FROM ghcr.io/astral-sh/uv:0.13.12@sha256:9a080616fc96583cc7014041433121eec66b0e00d255a25b4d9ba81397716fbb AS uv

# ---- Build: install the locked runtime dependencies and the package into /app/.venv. ----
FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 AS build
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never UV_PROJECT_ENVIRONMENT=/app/.venv
WORKDIR /src
# Dependencies first, so a change of the source keeps this layer. --locked fails if uv.lock is stale.
# --no-build: wheels only. A dependency without a wheel fails here; it never runs a build backend outside uv.lock.
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project --no-build
COPY README.md ./
COPY src ./src
# uv builds the package itself (uv_build, direct build). --offline: the step fails if it needs a download, for
# example a build backend because uv left the uv_build range of pyproject.toml.
RUN uv sync --locked --no-dev --no-editable --offline
# Marks the development images: `make clean-images` removes the untagged ones (same label as apps/web).
LABEL cl.gchub.dev-image="edge"

# ---- Runtime: Python and the virtual environment only. No pip, no uv. ----
FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64 AS runtime
# uid of the `edge` user. 10001 avoids the first login user of a device (uid 1000). The development stack builds with
# 1000 (infra/compose.edge.yaml): the development PKI gives every edge key, mode 0600, to uid 1000 (PKI_APP_UID).
ARG EDGE_UID=10001
# Take the fixed system packages of the Debian security repository: the image scan fails on a high advisory that has a
# fix. Temporary: remove each package from the list when the base image digest has glibc (libc6, libc-bin)
# 2.36-9+deb12u15, util-linux (bsdutils, libblkid1, libmount1, libsmartcols1, libuuid1, mount, util-linux,
# util-linux-extra) 2.38.1-5+deb12u4, PAM (libpam0g, libpam-modules, libpam-modules-bin, libpam-runtime) 1.5.2-6+deb12u3,
# zlib1g 1:1.2.13.dfsg-1+deb12u1 and shadow (login, passwd) 1:4.13.1+dfsg1-0+deb12u1 (CVE-2026-150246), or later. Same
# rule as the `apk add --upgrade` of apps/web/Dockerfile (ADR 0004).
# --only-upgrade: the step installs no new package.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends --only-upgrade \
    libc6 libc-bin bsdutils libblkid1 libmount1 libsmartcols1 libuuid1 mount util-linux util-linux-extra \
    libpam0g libpam-modules libpam-modules-bin libpam-runtime zlib1g login passwd \
  && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb
# Remove pip and ensurepip (which carries a pip wheel): the runtime installs nothing.
RUN python -m pip uninstall --yes --no-input pip \
  && rm -rf /usr/local/lib/python3.12/ensurepip /root/.cache \
  && useradd --system --uid "${EDGE_UID}" --user-group --no-create-home --shell /usr/sbin/nologin edge \
  && mkdir -p /var/lib/hss-edge \
  && chown edge:edge /var/lib/hss-edge \
  && chmod 0700 /var/lib/hss-edge
COPY --from=build --chown=root:root /app/.venv /app/.venv
# Example inventory of the test point P-11. HSS_EDGE_INVENTORY_FILE selects the file to use.
COPY --chown=root:root config/ /etc/hss-edge/
ENV PATH="/app/.venv/bin:${PATH}" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HSS_EDGE_DATA_DIR=/var/lib/hss-edge
USER edge
WORKDIR /var/lib/hss-edge
ENTRYPOINT ["python", "-m", "hss_edge"]
LABEL cl.gchub.dev-image="edge"
