"""Tests of check_no_simulation.py (ADR 0038). Run: python3 -I -m unittest discover -s infra-azure/scripts -p 'test_*.py'"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_no_simulation import problems  # noqa: E402

IMAGE = "        image: r.azurecr.io/gchub/simulator@sha256:a\n"


def resource(kind: str, name: str, body: str = "") -> str:
    return f"apiVersion: v1\nkind: {kind}\nmetadata:\n  labels:\n    app: x\n  name: {name}\n  namespace: gchub-dev\n{body}"


def pki(script: str = "src/edge/pki-init.ts", points: str = "P-11") -> str:
    return resource("Job", "pki", (
        f"spec:\n      containers:\n      - command:\n        - node\n        - {script}\n        env:\n"
        f"        - name: PKI_POINTS\n          value: {points}\n{IMAGE}"
        f"      initContainers:\n      - command:\n        - sh\n        - -c\n        - mkdir -p /shared/evidence\n{IMAGE}"))


def web(points: str = "P-11", extra: str = "") -> str:
    return resource("Deployment", "web", f"spec:\n        env:\n        - name: NUXT_TOWER_REAL_POINT_IDS\n          value: {points}\n{extra}")


class CheckNoSimulationTest(unittest.TestCase):
    def test_the_environment_without_the_simulated_world_passes(self) -> None:
        relay = resource("Deployment", "media-relay", "spec:\n        image: bluenviron/mediamtx:1.21.3\n")
        self.assertEqual(problems("---\n".join([web(), relay, pki()])), [])

    def test_a_workload_out_of_the_list_is_refused(self) -> None:
        for kind, name in [("StatefulSet", "simulator"), ("Deployment", "link"), ("Deployment", "mediamtx"), ("Deployment", "simulator-2")]:
            with self.subTest(name=name):
                self.assertEqual(problems(resource(kind, name)), [f"{kind}/{name} is not in the list of workloads"])

    def test_the_simulator_image_in_another_workload_is_refused(self) -> None:
        for image in ["r.azurecr.io/gchub/simulator@sha256:a", "r.azurecr.io/gchub/simulator", "gchub-simulator:dev"]:
            with self.subTest(image=image):
                self.assertEqual(problems(resource("Deployment", "idp", f"spec:\n      - image: {image}\n")), ["Deployment/idp uses the simulator image"])

    def test_the_pki_job_runs_only_pki_init_for_the_real_point(self) -> None:
        self.assertEqual(problems(pki(script="src/main.ts")), ["Job/pki must run only its folders step and pki-init.ts"])
        self.assertEqual(problems(pki(points="P-01,P-11")), ["Job/pki must set PKI_POINTS=P-11"])

    def test_web_names_only_the_real_point_and_has_no_seed(self) -> None:
        self.assertEqual(problems(web(points="P-01,P-11")), ["Deployment/web must set NUXT_TOWER_REAL_POINT_IDS=P-11"])
        self.assertEqual(problems(web(extra="        - name: NUXT_TOWER_SEED_DIR\n")), ["Deployment/web sets NUXT_TOWER_SEED_DIR"])

    def test_an_empty_render_is_refused(self) -> None:
        self.assertEqual(problems(""), ["no Kubernetes resource in the input"])


if __name__ == "__main__":
    unittest.main()
