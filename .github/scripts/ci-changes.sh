#!/bin/sh
# Selects the jobs of the `ci` workflow from the changed files of a pull request (ADR 0026).
# Usage:  ci-changes.sh --diff <base> <head>   reads the changed paths from git
#         ci-changes.sh                        reads one changed path per line from stdin
# Output (stdout): web=true|false, web_db=true|false, packages=true|false and edge=true|false, one per line.
# Rule: a path that no pattern below knows selects every job. Add a pattern only for a path that no job reads.
set -eu

select_jobs() {
  web=false
  web_db=false
  packages=false
  edge=false

  while IFS= read -r path || [ -n "$path" ]; do
    # The first pattern that matches wins: keep the folders that a job reads before the documentation patterns.
    case "$path" in
      '') ;;
      # The contract is a dependency of web and of the simulator. The tests of both read the frozen seed.
      # The real edge reads the contract schema and the conformance vectors of packages/edge-contract.
      packages/*) web=true; web_db=true; packages=true; edge=true ;;
      fixtures/*) web=true; web_db=true; packages=true ;;
      apps/web/*) web=true; web_db=true ;;
      apps/simulator/*) packages=true ;;
      # The real edge (ADR 0033): its own job. `make edge-test` (scripts/edge-test.sh) is the same check.
      apps/edge/*) edge=true ;;
      # `make test-db` uses the compose files. A simulator test and an edge test read infra/sim/mosquitto.acl.
      infra/sim/mosquitto.acl) web_db=true; packages=true; edge=true ;;
      # The development image and the entrypoint of camera-lab (ADR 0033): only `make edge CAMERA_LAB_DIR=...` uses them.
      # The CI has no camera-lab and never builds this image. infra/compose.camera-lab.yaml stays below: `make reset` reads it.
      infra/camera-lab/*) ;;
      infra/*) web_db=true; packages=true ;;
      scripts/edge-test.sh) edge=true ;;
      # The end-to-end test of camera-lab and hss-edge, the build of its image and the image tests of the visionkit
      # stand-in run only on a developer machine (`make edge-e2e`, `make edge CAMERA_LAB_DIR=...`, scripts/standin-test.sh).
      scripts/edge-e2e.sh | scripts/camera-lab-image.sh | scripts/standin-test.sh) ;;
      # The job `edge` runs `make edge-test`.
      Makefile) web_db=true; edge=true ;;
      scripts/*) web_db=true ;;
      # No job reads these folders. The workflow e2e checks the e2e package; the browser tests run on demand and weekly (ADR 0031).
      docs/* | .claude/* | e2e/*) ;;
      # Every other path inside a folder: workflows, this script, unknown folders.
      */*) web=true; web_db=true; packages=true; edge=true ;;
      # Markdown files of the repository root only (README.md, AGENTS.md): the folders are already decided above.
      *.md) ;;
      # Lockfile, root package.json and every other file of the repository root.
      *) web=true; web_db=true; packages=true; edge=true ;;
    esac
  done

  printf 'web=%s\nweb_db=%s\npackages=%s\nedge=%s\n' "$web" "$web_db" "$packages" "$edge"
}

if [ "${1:-}" = "--diff" ]; then
  # --no-renames: a file moved out of a folder must still select the jobs of that folder. Without it, git prints
  # only the new path. The assignment makes the script fail if git fails (a pipe would hide the error).
  paths=$(git -c core.quotePath=false diff --no-renames --name-only "$2" "$3")
  printf '%s\n' "$paths" | select_jobs
else
  select_jobs
fi
