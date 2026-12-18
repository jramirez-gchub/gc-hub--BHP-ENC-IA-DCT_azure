"""Fails when the rendered manifests of the DEV environment run the simulated world (ADR 0038).

Usage: python3 -I check_no_simulation.py < rendered.yaml
The list of workloads is closed: a new one needs a change here, in review. The simulator image is allowed only in the job
`pki`, with the command of pki-init.ts. It finds mistakes: a person who can change the manifests can also change this
file. Standard library only: the input is the output of `kubectl kustomize`, with one document per resource and
`metadata` at a fixed indentation.
"""

from __future__ import annotations

import re
import sys

WORKLOAD_KINDS = {"Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "ReplicationController", "Pod", "Job", "CronJob"}
ALLOWED = {
    "CronJob/mssql-backup",
    "Deployment/edge-gateway", "Deployment/idp", "Deployment/media-relay", "Deployment/web",
    "Job/db-init", "Job/db-migrate", "Job/mssql-tls", "Job/pki",
    "StatefulSet/mqtt", "StatefulSet/mssql", "StatefulSet/valkey",
}
REAL_POINTS = "P-11"
SIMULATOR_IMAGE = re.compile(r"^[ -]*image:.*simulator", re.MULTILINE)
COMMAND = re.compile(r"^[ -]+command:\n((?: +- .*\n)+)", re.MULTILINE)
PKI_COMMAND = ["node", "src/edge/pki-init.ts"]


def env_value(document: str, name: str) -> str | None:
    match = re.search(rf"^ *(?:- )?name: {name}\n *value: (.*)$", document, re.MULTILINE)
    return match[1].strip("\"' ") if match else None


def problems(text: str) -> list[str]:
    found: list[str] = []
    count = 0
    for document in re.split(r"^---\s*$", text, flags=re.MULTILINE):
        kind = re.search(r"^kind: (\S+)$", document, re.MULTILINE)
        name = re.search(r"^metadata:\n(?:[ ].*\n)*?  name: (\S+)$", document, re.MULTILINE)
        if not kind or not name:
            if document.strip():
                found.append("a document without kind or name")
            continue
        count += 1
        resource = f"{kind[1]}/{name[1]}"
        if kind[1] in WORKLOAD_KINDS and resource not in ALLOWED:
            found.append(f"{resource} is not in the list of workloads")
        if resource == "Job/pki":
            commands = [[line.strip()[2:] for line in block.splitlines()] for block in COMMAND.findall(document)]
            if PKI_COMMAND not in commands or len(commands) != 2:
                found.append("Job/pki must run only its folders step and pki-init.ts")
            if env_value(document, "PKI_POINTS") != REAL_POINTS:
                found.append(f"Job/pki must set PKI_POINTS={REAL_POINTS}")
        elif SIMULATOR_IMAGE.search(document):
            found.append(f"{resource} uses the simulator image")
        if resource == "Deployment/web" and env_value(document, "NUXT_TOWER_REAL_POINT_IDS") != REAL_POINTS:
            found.append(f"Deployment/web must set NUXT_TOWER_REAL_POINT_IDS={REAL_POINTS}")
        if "NUXT_TOWER_SEED_DIR" in document:
            found.append(f"{resource} sets NUXT_TOWER_SEED_DIR")
    if count == 0:
        found.append("no Kubernetes resource in the input")
    return found


def main() -> int:
    found = problems(sys.stdin.read())
    for problem in found:
        print(f"check_no_simulation: {problem} (ADR 0038)", file=sys.stderr)
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
