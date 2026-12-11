#!/bin/sh
# Selects the jobs of the `ci` workflow from the changed files of a pull request (ADR 0026).
# Usage:  ci-changes.sh --diff <base> <head>   reads the changed paths from git
#         ci-changes.sh                        reads one changed path per line from stdin
# Output (stdout): web=true|false, web_db=true|false and packages=true|false, one per line.
# Rule: a path that no pattern below knows selects every job. Add a pattern only for a path that no job reads.
set -eu

select_jobs() {
  web=false
  web_db=false
  packages=false

  while IFS= read -r path || [ -n "$path" ]; do
    # The first pattern that matches wins: keep the folders that a job reads before the documentation patterns.
    case "$path" in
      '') ;;
      # The contract is a dependency of web and of the simulator. The tests of both read the frozen seed.
      packages/* | fixtures/*) web=true; web_db=true; packages=true ;;
      apps/web/*) web=true; web_db=true ;;
      apps/simulator/*) packages=true ;;
      # `make test-db` uses the compose files. A simulator test reads infra/sim/mosquitto.acl.
      infra/*) web_db=true; packages=true ;;
      Makefile | scripts/*) web_db=true ;;
      # No job reads these folders. The workflow e2e checks the e2e package; the browser tests run on demand (ADR 0031).
      docs/* | .claude/* | e2e/*) ;;
      # Every other path inside a folder: workflows, this script, unknown folders.
      */*) web=true; web_db=true; packages=true ;;
      # Markdown files of the repository root only (README.md, AGENTS.md): the folders are already decided above.
      *.md) ;;
      # Lockfile, root package.json and every other file of the repository root.
      *) web=true; web_db=true; packages=true ;;
    esac
  done

  printf 'web=%s\nweb_db=%s\npackages=%s\n' "$web" "$web_db" "$packages"
}

if [ "${1:-}" = "--diff" ]; then
  # --no-renames: a file moved out of a folder must still select the jobs of that folder. Without it, git prints
  # only the new path. The assignment makes the script fail if git fails (a pipe would hide the error).
  paths=$(git -c core.quotePath=false diff --no-renames --name-only "$2" "$3")
  printf '%s\n' "$paths" | select_jobs
else
  select_jobs
fi
