#!/usr/bin/env bash
# Every test of the visionkit stand-in (apps/edge/dev/visionkit_standin/tests), also the ones that need numpy and
# OpenCV, inside the development image gchub-camera-lab:dev (`make edge CAMERA_LAB_DIR=<path>` builds it).
# `make edge-test` runs only the pure-logic tests of the stand-in: apps/edge/uv.lock has neither numpy nor OpenCV.
#
# Usage: scripts/standin-test.sh
#   1. Copies the uv binary out of its image (tag and digest of apps/edge/Dockerfile).
#   2. Installs pytest from apps/edge/uv.lock (development group, exact versions and SHA-256) into a temporary folder,
#      with the Python 3.12 image of apps/edge/Dockerfile (the camera-lab image has Python 3.12 too).
#   3. Runs pytest in gchub-camera-lab:dev as its non-root user, without network, with a read-only root: the stand-in
#      and pytest are mounted read-only. The image stays as it is (no pip in it).
# The temporary folder is removed at the end. The host needs Docker only.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"
IMAGE=gchub-camera-lab:dev
UV_IMAGE=$(sed -n 's/^FROM \(ghcr\.io\/astral-sh\/uv:[^ ]*\) AS uv$/\1/p' apps/edge/Dockerfile)
PYTHON_IMAGE=$(sed -n 's/^FROM \(python:3\.12-[^ ]*\) AS runtime$/\1/p' apps/edge/Dockerfile)
[ -n "$UV_IMAGE" ] && [ -n "$PYTHON_IMAGE" ] || { echo "apps/edge/Dockerfile: uv or Python image not found" >&2; exit 2; }
docker image inspect "$IMAGE" > /dev/null 2>&1 || {
  echo "Falta la imagen $IMAGE: ejecuta make edge CAMERA_LAB_DIR=<ruta del clon de camera-lab>" >&2; exit 2; }

TMP=$(mktemp -d)
cid=''
cleanup() {
  if [ -n "$cid" ]; then docker rm --force "$cid" > /dev/null 2>&1 || true; fi
  rm -rf "$TMP"
}
trap cleanup EXIT

cid=$(docker create "$UV_IMAGE")
docker cp --quiet "$cid:/uv" "$TMP/uv"
docker rm "$cid" > /dev/null
cid=''
mkdir -p "$TMP/home" "$TMP/site"

echo "== pytest from apps/edge/uv.lock (development group, with hashes)"
docker run --rm --init --user "$(id -u):$(id -g)" -e HOME=/tmp/home -e UV_CACHE_DIR=/tmp/home/cache \
  -e UV_PYTHON_DOWNLOADS=never -e UV_NO_PROGRESS=1 \
  --volume "$TMP/uv:/usr/local/bin/uv:ro" --volume "$TMP/home:/tmp/home" --volume "$TMP/site:/site" \
  --volume "$ROOT/apps/edge:/repo/apps/edge:ro" --workdir /repo/apps/edge "$PYTHON_IMAGE" \
  sh -euc 'uv export --quiet --locked --only-dev --no-emit-project --no-header --format requirements-txt -o /tmp/home/dev.txt
    uv pip install --quiet --python python3 --target /site --no-deps --require-hashes -r /tmp/home/dev.txt'

echo "== stand-in tests in $IMAGE"
docker run --rm --init --network none --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  -e PYTHONPATH=/site -e PYTHONDONTWRITEBYTECODE=1 \
  --volume "$TMP/site:/site:ro" --volume "$ROOT/apps/edge/dev/visionkit_standin:/standin-src:ro" \
  --workdir /tmp --entrypoint python "$IMAGE" -m pytest -p no:cacheprovider -q -rs /standin-src/tests
