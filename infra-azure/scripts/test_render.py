"""Tests of render.py (ADR 0032). Run: python3 -I -m unittest discover -s infra-azure/scripts -p 'test_*.py'"""

from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import render  # noqa: E402

DIGEST = "sha256:" + "a" * 64
VALID = {
    "WEB_IMAGE": f"gchubdevacr.azurecr.io/gchub/web@{DIGEST}",
    "SIMULATOR_IMAGE": f"gchubdevacr.azurecr.io/gchub/simulator@{DIGEST}",
    "APP_HOST": "gchub-dev.example.com",
    "IDP_HOST": "idp.gchub-dev.example.com",
    "TLS_CERT_URI": "https://kv-gchub-dev.vault.azure.net/certificates/gchub-dev-tls",
    "KEYVAULT_NAME": "kv-gchub-dev",
    "TENANT_ID": "11111111-2222-3333-4444-555555555555",
    "WORKLOAD_CLIENT_ID": "66666666-7777-8888-9999-000000000000",
    "RELAY_PUBLIC_IP": "20.30.40.50",
    "ALLOWED_CIDRS": "203.0.113.0/24, 198.51.100.7/32",
    "CLUSTER_CIDRS": "20.1.2.3/32,10.224.0.0/16",
    "EDGE_HOST": "edge.gchub-dev.example.com",
    "EDGE_TLS_CERT_NAME": "gchub-dev-edge-tls",
    "EDGE_ALLOWED_CIDRS": "20.30.40.70/32",
}

TEMPLATE = """kind: Service
spec:
  loadBalancerSourceRanges:
    - __ALLOWED_CIDRS_LIST__
---
kind: Ingress
metadata:
  annotations:
    whitelist: __INGRESS_ALLOWED_CIDRS__
    cert: __TLS_CERT_URI__
spec:
  host: __APP_HOST__
  image: __WEB_IMAGE__
---
kind: NetworkPolicy
spec:
  ingress:
    - from:
        - __ALLOWED_CIDRS_IPBLOCKS__
---
kind: Service
metadata:
  name: edge-mqtt
spec:
  loadBalancerSourceRanges:
    - __EDGE_ALLOWED_CIDRS_LIST__
---
kind: NetworkPolicy
metadata:
  name: edge
spec:
  ingress:
    - from:
        - __EDGE_ALLOWED_CIDRS_IPBLOCKS__
  host: __EDGE_HOST__
  cert: __EDGE_TLS_CERT_NAME__
"""


def run(overrides: dict[str, str | None], text: str = TEMPLATE) -> str:
    values = {**VALID, **overrides}
    env = {key: value for key, value in values.items() if value is not None}
    with mock.patch.dict(os.environ, env, clear=True):
        return render.render(text)


class RenderTest(unittest.TestCase):
    def test_valid_values_replace_every_placeholder(self) -> None:
        output = run({})
        self.assertIn("    - 203.0.113.0/24\n    - 198.51.100.7/32\n", output)
        self.assertIn("whitelist: 203.0.113.0/24,198.51.100.7/32,20.1.2.3/32,10.224.0.0/16", output)
        self.assertIn(f"image: gchubdevacr.azurecr.io/gchub/web@{DIGEST}", output)
        self.assertNotIn("__", output)

    def test_network_policy_gets_one_ip_block_per_allowed_range(self) -> None:
        output = run({})
        self.assertIn(
            "        - ipBlock:\n            cidr: 203.0.113.0/24\n        - ipBlock:\n            cidr: 198.51.100.7/32\n",
            output,
        )

    def test_wide_or_inexact_allowed_ranges_are_refused(self) -> None:
        for cidrs, reason in [("0.0.0.0/1,128.0.0.0/1", "wider than /16"), ("10.0.0.0/8", "wider than /16"),
                              ("2001:db8::/32", "wider than /48"), ("203.0.113.7/24", "invalid variable")]:
            with self.subTest(cidrs=cidrs), self.assertRaisesRegex(render.RenderError, reason):
                run({"ALLOWED_CIDRS": cidrs})

    def test_cluster_ranges_never_reach_the_load_balancer(self) -> None:
        output = run({})
        self.assertNotIn("- 10.224.0.0/16", output)
        self.assertNotIn("cidr: 10.224.0.0/16", output)

    def test_missing_variable_is_refused_by_name(self) -> None:
        with self.assertRaisesRegex(render.RenderError, "missing variable: APP_HOST"):
            run({"APP_HOST": None})

    def test_image_without_digest_is_refused(self) -> None:
        for image in ["gchubdevacr.azurecr.io/gchub/web:latest", f"docker.io/gchub/web@{DIGEST}", f"evil.com/x@{DIGEST}"]:
            with self.subTest(image=image), self.assertRaisesRegex(render.RenderError, "invalid variable: WEB_IMAGE"):
                run({"WEB_IMAGE": image})

    def test_yaml_injection_in_a_host_is_refused(self) -> None:
        for host in ["a.example.com\n  extra: x", "a.example.com,b", "localhost", "A.EXAMPLE.COM", "x" * 70 + ".com"]:
            with self.subTest(host=host), self.assertRaisesRegex(render.RenderError, "invalid variable: APP_HOST"):
                run({"APP_HOST": host})

    def test_whole_internet_is_never_allowed(self) -> None:
        for cidrs in ["0.0.0.0/0", "203.0.113.0/24,0.0.0.0/0", "::/0"]:
            with self.subTest(cidrs=cidrs), self.assertRaisesRegex(render.RenderError, "/0 range"):
                run({"ALLOWED_CIDRS": cidrs})

    def test_invalid_range_is_refused_without_its_value(self) -> None:
        with self.assertRaises(render.RenderError) as context:
            run({"ALLOWED_CIDRS": "300.1.1.1/32"})
        self.assertEqual(str(context.exception), "invalid variable: ALLOWED_CIDRS")

    def test_private_relay_ip_is_refused(self) -> None:
        with self.assertRaisesRegex(render.RenderError, "not a public IP"):
            run({"RELAY_PUBLIC_IP": "10.0.0.4"})

    def test_same_host_for_app_and_idp_is_refused(self) -> None:
        with self.assertRaisesRegex(render.RenderError, "must differ"):
            run({"IDP_HOST": VALID["APP_HOST"]})

    def test_edge_ranges_fill_only_the_edge_markers(self) -> None:
        output = run({"EDGE_ALLOWED_CIDRS": "20.30.40.70/32, 20.30.40.80/29"})
        self.assertIn("    - 20.30.40.70/32\n    - 20.30.40.80/29\n", output)
        self.assertIn("        - ipBlock:\n            cidr: 20.30.40.70/32\n        - ipBlock:\n            cidr: 20.30.40.80/29\n", output)
        self.assertIn("host: edge.gchub-dev.example.com", output)
        self.assertIn("cert: gchub-dev-edge-tls", output)
        # The ranges of people never reach the edge ports, and the reverse.
        edge = output.split("name: edge-mqtt")[1]
        self.assertNotIn("203.0.113.0/24", edge)
        self.assertNotIn("20.30.40.70/32", output.split("name: edge-mqtt")[0])

    def test_wide_inexact_or_many_edge_ranges_are_refused(self) -> None:
        for cidrs, reason in [("20.30.40.64/28", "wider than /29"), ("2001:db8::/48", "wider than /64"),
                              ("20.30.40.70/24", "invalid variable"), ("0.0.0.0/0", "/0 range"),
                              (",".join(f"20.30.40.{n}/32" for n in range(70, 75)), "more than 4 ranges")]:
            with self.subTest(cidrs=cidrs), self.assertRaisesRegex(render.RenderError, reason):
                run({"EDGE_ALLOWED_CIDRS": cidrs})

    def test_private_edge_ranges_are_refused(self) -> None:
        for cidrs in ["10.244.0.0/29", "192.168.1.10/32", "127.0.0.1/32", "fd00::/64", "100.64.0.1/32"]:
            with self.subTest(cidrs=cidrs), self.assertRaisesRegex(render.RenderError, "not a public range"):
                run({"EDGE_ALLOWED_CIDRS": cidrs})

    def test_edge_ranges_are_required(self) -> None:
        for value in [None, "", " , "]:
            with self.subTest(value=value), self.assertRaisesRegex(render.RenderError, "EDGE_ALLOWED_CIDRS"):
                run({"EDGE_ALLOWED_CIDRS": value})

    def test_only_commas_never_give_an_empty_list(self) -> None:
        for name in ["ALLOWED_CIDRS", "EDGE_ALLOWED_CIDRS"]:
            with self.subTest(name=name), self.assertRaisesRegex(render.RenderError, f"missing variable: {name}"):
                run({name: " , ,"})

    def test_edge_host_and_certificate_are_checked(self) -> None:
        for host in ["edge.example.com\n  extra: x", "localhost", VALID["APP_HOST"], VALID["IDP_HOST"]]:
            with self.subTest(host=host), self.assertRaisesRegex(render.RenderError, "EDGE_HOST"):
                run({"EDGE_HOST": host})
        with self.assertRaisesRegex(render.RenderError, "invalid variable: EDGE_TLS_CERT_NAME"):
            run({"EDGE_TLS_CERT_NAME": "cert\n  extra: x"})

    def test_unknown_placeholder_is_refused(self) -> None:
        with self.assertRaisesRegex(render.RenderError, "__UNKNOWN__"):
            run({}, TEMPLATE + "  other: __UNKNOWN__\n")

    def test_guid_and_keyvault_name_are_checked(self) -> None:
        with self.assertRaisesRegex(render.RenderError, "invalid variable: TENANT_ID"):
            run({"TENANT_ID": "not-a-guid"})
        with self.assertRaisesRegex(render.RenderError, "invalid variable: KEYVAULT_NAME"):
            run({"KEYVAULT_NAME": "kv name with spaces"})


if __name__ == "__main__":
    unittest.main()
