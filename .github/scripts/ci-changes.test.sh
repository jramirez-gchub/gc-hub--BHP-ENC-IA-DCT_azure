#!/bin/sh
# Tests of ci-changes.sh. The `changes` job of the `ci` workflow runs them before it uses the script.
# Usage: sh .github/scripts/ci-changes.test.sh
set -eu

script="$(dirname "$0")/ci-changes.sh"
failures=0

# check <name> <expected web,web_db,packages> <path>...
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

check 'documentation only' false,false,false docs/adr/0026-x.md README.md apps/web/AGENTS.md docs/presentacion/a.html
check 'agent configuration only' false,false,false .claude/skills/prove-it-validation/SKILL.md .claude/settings.json
check 'no changed file' false,false,false ''
check 'web' true,true,false apps/web/server/api/health.get.ts
check 'web Dockerfile' true,true,false apps/web/Dockerfile
check 'simulator' false,false,true apps/simulator/src/main.ts
check 'web and simulator' true,true,true apps/web/nuxt.config.ts apps/simulator/src/main.ts
check 'edge contract' true,true,true packages/edge-contract/src/ids.ts
check 'frozen seed' true,true,true fixtures/seed/findings.json
check 'infrastructure' false,true,true infra/compose.yaml
check 'Makefile' false,true,false Makefile
check 'scripts' false,true,false scripts/generate-dev-env.mjs
check 'lockfile' true,true,true pnpm-lock.yaml
check 'root package.json' true,true,true package.json
check 'workflow' true,true,true .github/workflows/ci.yml
check 'this script' true,true,true .github/scripts/ci-changes.sh
check 'unknown path' true,true,true new-folder/file.ts
check 'documentation and code' true,true,false docs/adr/README.md apps/web/app/app.vue
check 'path with spaces' true,true,true 'some folder/a file.txt'
check 'path that only looks like documentation' true,true,true mydocs/file.ts
check 'option-like path' true,true,true '-n' '--help'
check 'quoted path of git' true,true,true '"docs/a\nb.ts"'

if [ "$failures" -gt 0 ]; then
  printf '%s test(s) failed\n' "$failures"
  exit 1
fi
printf 'all tests passed\n'
