#!/usr/bin/env bash
# Checks of the real edge `hss-edge` (apps/edge, ADR 0033) in containers. The host needs Docker only: no Python, no
# uv and no Node. The job `edge` of .github/workflows/ci.yml runs this script too (`make edge-test`).
#
# Usage: scripts/edge-test.sh [3.10|3.12]...   (default: both Python versions)
#   1. Copies the uv binary out of its image (tag and digest fixed) into a temporary folder.
#   2. For each Python version: uv lock --check, uv sync --locked, ruff check, ruff format --check, mypy and pytest.
#      pytest writes every event that the agent published into events.ndjson (HSS_EDGE_DUMP_DIR).
#   3. With Node 24: the conformance vectors with the real TypeScript contract (vectors.spec.ts), and
#      validate-events.ts on each events.ndjson of step 2.
# The virtual environment and the uv cache live in the temporary folder, never in the repository.
# Exit code: 0 if every check passes.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"
# The uv image and the Python 3.12 image come from apps/edge/Dockerfile, so the checks and the image never differ.
# The uv version must stay inside the uv_build range of apps/edge/pyproject.toml (renovate.json moves both together).
UV_IMAGE=$(sed -n 's/^FROM \(ghcr\.io\/astral-sh\/uv:[^ ]*\) AS uv$/\1/p' apps/edge/Dockerfile)
PYTHON_312_IMAGE=$(sed -n 's/^FROM \(python:3\.12-[^ ]*\) AS runtime$/\1/p' apps/edge/Dockerfile)
[ -n "$UV_IMAGE" ] && [ -n "$PYTHON_312_IMAGE" ] || { echo "apps/edge/Dockerfile: uv or Python image not found" >&2; exit 2; }
NODE_IMAGE=$(sed -n 's/^NODE_IMAGE := //p' Makefile)
python_image() {
  case "$1" in
    # Python of the ZED Box (JetPack 6).
    3.10) echo python:3.10-slim-bookworm@sha256:5be5aaecb962a41567bc8041f1e9e3432cb085b037fe057f9a562630b2e4b370 ;;
    3.12) echo "$PYTHON_312_IMAGE" ;;
    *) return 1 ;;
  esac
}

VERSIONS=("$@")
[ ${#VERSIONS[@]} -gt 0 ] || VERSIONS=(3.10 3.12)
for version in "${VERSIONS[@]}"; do
  python_image "$version" > /dev/null || { echo "Unknown Python version: $version (use 3.10 or 3.12)" >&2; exit 2; }
done

TMP=$(mktemp -d)
cid=''
cleanup() {
  if [ -n "$cid" ]; then docker rm --force "$cid" > /dev/null 2>&1 || true; fi
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "== uv: copy the binary out of $UV_IMAGE"
cid=$(docker create "$UV_IMAGE")
docker cp --quiet "$cid:/uv" "$TMP/uv"
docker rm "$cid" > /dev/null
cid=''

# The Python checks see 3 paths of the repository, read-only: apps/edge, packages/edge-contract (schema and vectors)
# and infra/sim/mosquitto.acl (a test reads the ACL). They never see .env or .git.
# Step 1 has network: uv checks the lockfile and installs from it. Step 2 has no network: ruff, mypy and pytest run
# third-party development tools, which need no download.
for version in "${VERSIONS[@]}"; do
  echo "== Python $version: uv lock --check, ruff, mypy, pytest"
  mkdir -p "$TMP/home-$version" "$TMP/dump-$version"
  python_run=(docker run --rm --init --user "$(id -u):$(id -g)"
    -e HOME=/tmp/home -e UV_CACHE_DIR=/tmp/home/cache -e UV_PROJECT_ENVIRONMENT=/tmp/home/venv
    -e UV_PYTHON_DOWNLOADS=never -e UV_NO_PROGRESS=1 -e PYTHONDONTWRITEBYTECODE=1
    --volume "$TMP/uv:/usr/local/bin/uv:ro" --volume "$TMP/home-$version:/tmp/home"
    --volume "$ROOT/apps/edge:/repo/apps/edge:ro"
    --volume "$ROOT/packages/edge-contract:/repo/packages/edge-contract:ro"
    --volume "$ROOT/infra/sim/mosquitto.acl:/repo/infra/sim/mosquitto.acl:ro"
    --workdir /repo/apps/edge)
  "${python_run[@]}" "$(python_image "$version")" sh -euc 'uv lock --check
    uv sync --locked'
  # HSS_EDGE_REQUIRE_OPENSSL=1: the TLS tests fail, and do not skip, if the image has no openssl.
  "${python_run[@]}" --network none -e UV_OFFLINE=1 \
    -e RUFF_NO_CACHE=true -e MYPY_CACHE_DIR=/tmp/home/mypy -e HSS_EDGE_DUMP_DIR=/dump -e HSS_EDGE_REQUIRE_OPENSSL=1 \
    --volume "$TMP/dump-$version:/dump" "$(python_image "$version")" \
    sh -euc 'uv run --locked --no-sync ruff check
      uv run --locked --no-sync ruff format --check
      uv run --locked --no-sync mypy
      uv run --locked --no-sync pytest -p no:cacheprovider'
done

echo "== Contract: conformance vectors (TypeScript) and validate-events.ts on the events of pytest"
dumps=()
for version in "${VERSIONS[@]}"; do dumps+=("/dump-$version/events.ndjson"); done
mounts=()
for version in "${VERSIONS[@]}"; do mounts+=(--volume "$TMP/dump-$version:/dump-$version:ro"); done
# The Node step needs the workspace with write access: `pnpm install --frozen-lockfile` writes node_modules, as the job
# `workspace-packages` does. It never sees .git or .env: an empty folder and an empty file cover them.
hidden=()
if [ -d "$ROOT/.git" ]; then hidden+=(--tmpfs /repo/.git); elif [ -e "$ROOT/.git" ]; then hidden+=(--volume /dev/null:/repo/.git:ro); fi
if [ -e "$ROOT/.env" ]; then hidden+=(--volume /dev/null:/repo/.env:ro); fi
docker run --rm --init --user "$(id -u):$(id -g)" -e HOME=/tmp/home -e CI="${CI:-}" "${mounts[@]}" \
  --volume "$ROOT:/repo" "${hidden[@]}" --workdir /repo "$NODE_IMAGE" \
  sh -euc 'mkdir -p /tmp/home/bin
    corepack enable --install-directory /tmp/home/bin
    export PATH=/tmp/home/bin:$PATH
    pnpm install --frozen-lockfile --filter @gchub/edge-contract --silent
    pnpm --filter @gchub/edge-contract exec vitest run src/vectors.spec.ts
    node packages/edge-contract/scripts/validate-events.ts "$@"' sh "${dumps[@]}"
echo "== hss-edge: every check passed"
