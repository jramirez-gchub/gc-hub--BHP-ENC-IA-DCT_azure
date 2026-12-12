#!/usr/bin/env bash
# Local copy of the image scan of .github/workflows/containers.yml: builds the images that CI scans and runs Grype on
# them with the same options (only advisories with a fix, fails on high or critical). Requires: docker only.
#
# Usage: scripts/scan-images.sh [runtime|migrate|edge]...   (default: all three)
#   runtime and migrate are targets of apps/web/Dockerfile; edge is the target runtime of apps/edge/Dockerfile.
#   1. Builds each target without a tag (AGENTS.md section 3: no image tags of our own for a test).
#   2. Saves the image to a temporary archive and gives it to Grype read-only. Grype gets no Docker socket.
#   3. Prints the table of advisories and removes the image and the archive.
# The build cache stays, as with any `docker build` (`docker builder prune` removes it; with the legacy builder, the
# intermediate stages stay as untagged images: `docker image prune`).
# The Grype database stays in the Docker volume gchub-grype-db between runs (`docker volume rm gchub-grype-db` removes it).
# CI uses anchore/scan-action, which can run another Grype version: the CI run is still the evidence (AGENTS.md 11.2).
# Exit code: 0 if every image passes, 1 if an image has a high or critical advisory or a build fails.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
GRYPE_IMAGE=anchore/grype:v0.122.1@sha256:661583704a253c0448ed63998b5ea2cd9d5a76ee71eedc4aed439b8ce3e93a1c
TARGETS=("$@")
[ ${#TARGETS[@]} -gt 0 ] || TARGETS=(runtime migrate edge)

for target in "${TARGETS[@]}"; do
  case "$target" in
    runtime|migrate|edge) ;;
    *) echo "Unknown target: $target (use runtime, migrate or edge)" >&2; exit 2 ;;
  esac
done

TMP=$(mktemp -d)
IDS=()
# Also on an error or Ctrl+C: remove the images that this run built, then the temporary folder.
cleanup() {
  if [ ${#IDS[@]} -gt 0 ]; then docker rmi --force "${IDS[@]}" >/dev/null 2>&1 || true; fi
  rm -rf "$TMP"
}
trap cleanup EXIT
status=0

for target in "${TARGETS[@]}"; do
  echo "== $target: build"
  case "$target" in
    edge) build=(--file "$ROOT/apps/edge/Dockerfile" --target runtime "$ROOT/apps/edge") ;;
    *) build=(--file "$ROOT/apps/web/Dockerfile" --target "$target" "$ROOT") ;;
  esac
  if ! docker build --quiet --iidfile "$TMP/$target.iid" "${build[@]}" >/dev/null; then
    echo "== $target: build failed"
    status=1
    continue
  fi
  id=$(cat "$TMP/$target.iid")
  IDS+=("$id")
  docker save --output "$TMP/$target.tar" "$id"
  echo "== $target: scan"
  if docker run --rm --volume gchub-grype-db:/root/.cache/grype --volume "$TMP/$target.tar:/image.tar:ro" \
    "$GRYPE_IMAGE" docker-archive:/image.tar --only-fixed --fail-on high --output table --quiet; then
    echo "== $target: OK (no high or critical advisory with a fix)"
  else
    echo "== $target: FAILED"
    status=1
  fi
  rm -f "$TMP/$target.tar"
done

exit "$status"
