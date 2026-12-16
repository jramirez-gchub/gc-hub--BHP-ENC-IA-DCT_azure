#!/bin/sh
# Tests of ci-changes.sh. The `changes` job of the `ci` workflow runs them before it uses the script.
# Usage: sh .github/scripts/ci-changes.test.sh
set -eu

script="$(cd "$(dirname "$0")" && pwd)/ci-changes.sh"
failures=0

# check <name> <expected web,web_db,packages,edge> <path>...
check() {
  name=$1
  expected=$2
  shift 2
  actual=$(printf '%s\n' "$@" | sh "$script" | cut -d= -f2 | paste -sd, -)
  if [ "$actual" = "$expected" ]; then
    printf 'ok   %s\n' "$name"
  else
    printf 'FAIL %s: expected %s, got %s\n' "$name" "$expected" "$actual"
    failures=$((failures + 1))
  fi
}

check 'documentation only' false,false,false,false docs/adr/0026-x.md README.md AGENTS.md docs/presentacion/a.html
check 'browser tests only (workflow e2e)' false,false,false,false e2e/tests/p2-alerts.e2e.ts e2e/impact-map.json
check 'agent configuration only' false,false,false,false .claude/skills/prove-it-validation/SKILL.md .claude/settings.json
check 'no changed file' false,false,false,false ''
check 'web' true,true,false,false apps/web/server/api/health.get.ts
check 'web Dockerfile' true,true,false,false apps/web/Dockerfile
check 'Markdown inside web' true,true,false,false apps/web/AGENTS.md
check 'simulator' false,false,true,false apps/simulator/src/main.ts
check 'web and simulator' true,true,true,false apps/web/nuxt.config.ts apps/simulator/src/main.ts
check 'edge contract' true,true,true,true packages/edge-contract/src/ids.ts
check 'frozen seed' true,true,true,false fixtures/seed/findings.json
check 'Markdown inside the frozen seed' true,true,true,false fixtures/seed/NOTES.md
check 'infrastructure' false,true,true,false infra/compose.yaml
check 'compose file of the real edge' false,true,true,false infra/compose.edge.yaml
check 'broker ACL (an edge test reads it)' false,true,true,true infra/sim/mosquitto.acl
check 'real edge' false,false,false,true apps/edge/src/hss_edge/agent.py
check 'real edge lockfile' false,false,false,true apps/edge/uv.lock
check 'Markdown inside the real edge' false,false,false,true apps/edge/README.md
check 'conformance vectors' true,true,true,true packages/edge-contract/vectors/state.json
check 'checks of the real edge' false,false,false,true scripts/edge-test.sh
check 'development tools of the real edge (stand-in, TLS endpoint)' false,false,false,true apps/edge/dev/upload_tls_proxy.py
check 'development image of camera-lab (no job builds it)' false,false,false,false infra/camera-lab/Dockerfile.dev infra/camera-lab/entrypoint.py
check 'compose file of camera-lab (make reset reads it)' false,true,true,false infra/compose.camera-lab.yaml
check 'compose file of the input API of the edge (make reset reads it)' false,true,true,false infra/compose.edge-api.yaml
check 'end-to-end test of camera-lab (local only)' false,false,false,false scripts/edge-e2e.sh
check 'image build of camera-lab (local only)' false,false,false,false scripts/camera-lab-image.sh
check 'image tests of the visionkit stand-in (local only)' false,false,false,false scripts/standin-test.sh
check 'locked packages of the camera-lab image (no job builds it)' false,false,false,false infra/camera-lab/requirements.txt infra/camera-lab/requirements.in
check 'simulator and real edge' false,false,true,true apps/simulator/src/main.ts apps/edge/pyproject.toml
check 'Makefile' false,true,false,true Makefile
check 'scripts' false,true,false,false scripts/generate-dev-env.mjs
check 'lockfile' true,true,true,true pnpm-lock.yaml
check 'root package.json' true,true,true,true package.json
check 'workflow' true,true,true,true .github/workflows/ci.yml
check 'this script' true,true,true,true .github/scripts/ci-changes.sh
check 'Markdown inside .github' true,true,true,true .github/pull_request_template.md
check 'unknown path' true,true,true,true new-folder/file.ts
check 'Markdown inside an unknown folder' true,true,true,true new-folder/notes.md
check 'documentation and code' true,true,false,false docs/adr/README.md apps/web/app/app.vue
check 'path with spaces' true,true,true,true 'some folder/a file.txt'
check 'path that only looks like documentation' true,true,true,true mydocs/file.ts
check 'option-like path' true,true,true,true '-n' '--help'
check 'quoted path of git' true,true,true,true '"docs/a\nb.ts"'

# --diff mode, on a temporary repository: a file moved from apps/web to docs must still select the web jobs.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git_tmp() { git -C "$tmp" -c user.name=test -c user.email=test@example.invalid -c commit.gpgsign=false "$@"; }
git_tmp init --quiet
mkdir -p "$tmp/apps/web/server" "$tmp/docs"
printf 'export const a = 1\nexport const b = 2\nexport const c = 3\n' > "$tmp/apps/web/server/auth.ts"
printf 'text\n' > "$tmp/docs/guide.md"
git_tmp add --all
git_tmp commit --quiet --message base
git_tmp mv apps/web/server/auth.ts docs/auth.ts
git_tmp commit --quiet --message 'move a source file to docs'
printf 'more\n' >> "$tmp/docs/guide.md"
git_tmp commit --quiet --all --message 'documentation only'

check_diff() {
  name=$1
  expected=$2
  actual=$(cd "$tmp" && sh "$script" --diff "$3" "$4" | cut -d= -f2 | paste -sd, -)
  if [ "$actual" = "$expected" ]; then
    printf 'ok   %s\n' "$name"
  else
    printf 'FAIL %s: expected %s, got %s\n' "$name" "$expected" "$actual"
    failures=$((failures + 1))
  fi
}
check_diff 'diff: file moved from web to docs' true,true,false,false 'HEAD~2' 'HEAD~1'
check_diff 'diff: documentation only' false,false,false,false 'HEAD~1' HEAD
if (cd "$tmp" && sh "$script" --diff no-such-commit HEAD > /dev/null 2>&1); then
  printf 'FAIL diff: an unknown commit must fail\n'
  failures=$((failures + 1))
else
  printf 'ok   diff: an unknown commit fails\n'
fi

if [ "$failures" -gt 0 ]; then
  printf '%s test(s) failed\n' "$failures"
  exit 1
fi
printf 'all tests passed\n'
