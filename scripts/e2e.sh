#!/usr/bin/env bash
# Browser tests (Playwright) of the Torre de Control HSS against the running stack (ADR 0031).
# Needs `make up E2E=1 OBSERVATION_PERIOD=60 HEARTBEAT=15`. Runs in the official Playwright image (tag and digest
# fixed): the host needs Docker and git only, like `make dev`.
#
# Usage:  scripts/e2e.sh                 every test (full suite)
#         scripts/e2e.sh p2,p5           the tests of some areas (tags @p2 and @p5)
#         scripts/e2e.sh --changed       the areas of the files changed against origin/main (e2e/impact-map.json)
# Extra arguments after `--` go to `playwright test` (example: scripts/e2e.sh p2 -- --headed is not possible in Docker,
# but `-- --repeat-each 2` is).
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"
NODE_IMAGE=$(sed -n 's/^NODE_IMAGE := //p' Makefile)
PLAYWRIGHT_IMAGE=$(sed -n 's/^PLAYWRIGHT_IMAGE := //p' Makefile)
docker_run() { # the arguments of `docker run` after the common options (image and command included)
  docker run --rm --init --user "$(id -u):$(id -g)" -e HOME=/tmp/home --volume "$ROOT:/repo" --workdir /repo "$@"
}

grep_args=()
case "${1:-}" in
  '' | --) ;;
  --changed)
    base=$(git merge-base origin/main HEAD)
    # Committed and uncommitted changes against the branch point of origin/main.
    selection=$(git -c core.quotePath=false diff --no-renames --name-only "$base" \
      | docker run --rm -i --user "$(id -u):$(id -g)" --volume "$ROOT:/repo:ro" --workdir /repo "$NODE_IMAGE" node e2e/scripts/select-areas.ts)
    echo "$selection" | sed -n 's/^areas=/Áreas: /p'
    case "$(echo "$selection" | sed -n 's/^areas=//p')" in
      none) echo "Ningún cambio toca la interfaz: no hay pruebas que ejecutar."; exit 0 ;;
      all) ;;
      *) grep_args=(--grep "$(echo "$selection" | sed -n 's/^grep=//p')") ;;
    esac
    ;;
  *)
    # Only lowercase names separated by commas reach the regex.
    if [[ ! "$1" =~ ^[a-z0-9]+(,[a-z0-9]+)*$ ]]; then echo "Áreas inválidas: $1 (ejemplo: p2,p5)" >&2; exit 2; fi
    grep_args=(--grep "$(echo "$1" | sed 's/[a-z0-9]\{1,\}/@&\\b/g; s/,/|/g')")
    ;;
esac
shift || true
[[ "${1:-}" == -- ]] && shift

# Dependencies of the e2e package (pure JavaScript: the Playwright image brings the browser).
if [[ ! -f e2e/node_modules/@playwright/test/package.json ]]; then
  docker_run "$NODE_IMAGE" sh -c 'mkdir -p /tmp/home && corepack pnpm install --frozen-lockfile --filter @gchub/e2e...'
fi

# --network host: the app (localhost:3100), the IdP (idp.localhost:8090) and the simulator console (127.0.0.1:8700).
# --ipc host: Chromium needs more shared memory than the default of Docker.
docker_run --network host --ipc host -e CI="${CI:-}" -e E2E_WORKERS="${E2E_WORKERS:-}" \
  --workdir /repo/e2e "$PLAYWRIGHT_IMAGE" sh -c 'mkdir -p /tmp/home && exec node node_modules/@playwright/test/cli.js test "$@"' \
  playwright "${grep_args[@]}" "$@"
