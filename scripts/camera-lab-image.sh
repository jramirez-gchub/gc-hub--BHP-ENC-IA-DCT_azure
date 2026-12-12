#!/usr/bin/env bash
# Builds the development image gchub-camera-lab:dev (ADR 0033, stage 3) from a local clone of camera-lab.
# `make edge CAMERA_LAB_DIR=<path>` runs it. camera-lab is untrusted external code: it never enters this repository.
#
# Usage: scripts/camera-lab-image.sh <path to the clone>
#   1. Resolves the path to an absolute folder (a value that is not an existing folder is refused) and checks that it
#      looks like a clone of camera-lab (core/pyproject.toml).
#   2. Copies the core and the 4 modules of the bench, without build leftovers, and infra/camera-lab/requirements.txt
#      (the locked third-party packages, with hashes) into a temporary build context.
#   3. Runs `docker build` with infra/camera-lab/Dockerfile.dev. The temporary context is removed at the end.
# The path goes to commands only as a quoted argument, never through `eval` or a shell string.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
MODULES=(anonimizacion epp_zonas fuente_camara fuente_visionkit)

[[ $# -eq 1 && -n "$1" ]] || { echo "Uso: scripts/camera-lab-image.sh <ruta del clon de camera-lab>" >&2; exit 2; }
# `cd --` takes a value that starts with `-` as a folder name; `pwd -P` gives an absolute path without links.
CLONE=$(cd -- "$1" 2>/dev/null && pwd -P) || { echo "CAMERA_LAB_DIR no es una carpeta existente" >&2; exit 2; }
# A link in place of a package folder is refused: the copy keeps links, and the cleanup below would follow one out of
# the temporary context.
for package in core "${MODULES[@]/#/modules/}"; do
  [[ ! -L "$CLONE/$package" && ! -L "$CLONE/$package/src" && ! -L "$CLONE/$package/build" ]] || {
    echo "CAMERA_LAB_DIR: $package (o su src o build) es un enlace simbólico; se rechaza" >&2; exit 2; }
done
[[ -f "$CLONE/core/pyproject.toml" ]] || {
  echo "CAMERA_LAB_DIR no parece un clon de camera-lab: falta core/pyproject.toml" >&2; exit 2; }
for module in "${MODULES[@]}"; do
  [[ -f "$CLONE/modules/$module/pyproject.toml" ]] || {
    echo "CAMERA_LAB_DIR no tiene el módulo $module de camera-lab" >&2; exit 2; }
done

CONTEXT=$(mktemp -d)
trap 'rm -rf "$CONTEXT"' EXIT
mkdir -p "$CONTEXT/modules"
# -P: a link of the clone is copied as a link, never followed. Build leftovers of the clone stay out.
cp -RP -- "$CLONE/core" "$CONTEXT/core"
for module in "${MODULES[@]}"; do
  cp -RP -- "$CLONE/modules/$module" "$CONTEXT/modules/$module"
done
# -P and -type d: find never follows a link, and a link named like a build folder is not removed through.
find -P "$CONTEXT" -mindepth 2 -maxdepth 4 -type d \( -path "$CONTEXT/core/build" -o -path "$CONTEXT/modules/*/build" \
  -o -path "$CONTEXT/core/src/*.egg-info" -o -path "$CONTEXT/modules/*/src/*.egg-info" \) -prune -exec rm -rf -- {} +
find -P "$CONTEXT" -depth -name __pycache__ -type d -exec rm -rf -- {} +
cp -- "$ROOT/infra/camera-lab/requirements.txt" "$CONTEXT/requirements.txt"

docker build --file "$ROOT/infra/camera-lab/Dockerfile.dev" --tag gchub-camera-lab:dev -- "$CONTEXT"
