#!/bin/sh
# Selects the jobs of the `ci` workflow from the changed files of a pull request (ADR 0026).
# Input (stdin): one changed path per line, as `git diff --name-only` prints it.
# Output (stdout): web=true|false, web_db=true|false and packages=true|false, one per line.
# Rule: a path that no pattern below knows selects every job. Add a pattern only for a path that no job reads.
set -eu

web=false
web_db=false
packages=false

while IFS= read -r path || [ -n "$path" ]; do
  case "$path" in
    '') ;;
    # No job reads these files.
    docs/* | *.md | .claude/*) ;;
    # The contract is a dependency of web and of the simulator. The tests of both read the frozen seed.
    packages/* | fixtures/*) web=true; web_db=true; packages=true ;;
    apps/web/*) web=true; web_db=true ;;
    apps/simulator/*) packages=true ;;
    # `make test-db` uses the compose files. A simulator test reads infra/sim/mosquitto.acl.
    infra/*) web_db=true; packages=true ;;
    Makefile | scripts/*) web_db=true ;;
    # Lockfile, root package.json, workflows, this script and every unknown path.
    *) web=true; web_db=true; packages=true ;;
  esac
done

printf 'web=%s\nweb_db=%s\npackages=%s\n' "$web" "$web_db" "$packages"
