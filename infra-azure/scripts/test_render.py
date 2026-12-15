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
    "ENTRA_CLIENT_ID": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    "RELAY_PUBLIC_IP": "20.30.40.50",
    "CLUSTER_CIDRS": "20.1.2.3/32, 10.224.0.0/16",
}

TEMPLATE = """kind: Ingress
metadata:
  annotations:
    whitelist: __CLUSTER_CIDRS__
    cert: __TLS_CERT_URI__
spec:
  host: __APP_HOST__
  image: __WEB_IMAGE__
---
kind: Deployment
spec:
  env:
    - { name: OAUTH2_PROXY_CLIENT_ID, value: __ENTRA_CLIENT_ID__ }
"""


def run(overrides: dict[str, str | None], text: str = TEMPLATE) -> str:
    values = {**VALID, **overrides}
    env = {key: value for key, value in values.items() if value is not None}
    with mock.patch.dict(os.environ, env, clear=True):
        return render.render(text)


class RenderTest(unittest.TestCase):
    def test_valid_values_replace_every_placeholder(self) -> None:
        output = run({})
        self.assertIn("whitelist: 20.1.2.3/32,10.224.0.0/16", output)
        self.assertIn("value: aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", output)
        self.assertIn(f"image: gchubdevacr.azurecr.io/gchub/web@{DIGEST}", output)
        self.assertNotIn("__", output)

    def test_cluster_ranges_are_required(self) -> None:
        # The back-channel Ingress of the IdP needs the addresses of the cluster: without them web cannot sign in.
        with self.assertRaisesRegex(render.RenderError, "missing variable: CLUSTER_CIDRS"):
            run({"CLUSTER_CIDRS": None})

    def test_lists_of_people_are_gone(self) -> None:
        # ADR 0033: Entra ID replaces the allowed IPs of the people. An old marker fails the render.
        for marker in ["__ALLOWED_CIDRS_LIST__", "__ALLOWED_CIDRS_IPBLOCKS__", "__INGRESS_ALLOWED_CIDRS__"]:
            with self.subTest(marker=marker), self.assertRaisesRegex(render.RenderError, marker):
                run({}, TEMPLATE + f"  old: {marker}\n")

    def test_entra_client_id_is_checked(self) -> None:
        for value in ["not-a-guid", "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE", "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\n  x: y"]:
            with self.subTest(value=value), self.assertRaisesRegex(render.RenderError, "invalid variable: ENTRA_CLIENT_ID"):
                run({"ENTRA_CLIENT_ID": value})

    def test_entra_client_id_differs_from_the_secrets_identity(self) -> None:
        # The App registration of the access control is not the identity that reads Key Vault.
        with self.assertRaisesRegex(render.RenderError, "ENTRA_CLIENT_ID and WORKLOAD_CLIENT_ID must differ"):
            run({"ENTRA_CLIENT_ID": VALID["WORKLOAD_CLIENT_ID"]})

    def test_whole_internet_is_never_a_cluster_range(self) -> None:
        for cidrs in ["0.0.0.0/0", "20.1.2.3/32,0.0.0.0/0", "::/0"]:
            with self.subTest(cidrs=cidrs), self.assertRaisesRegex(render.RenderError, "/0 range"):
                run({"CLUSTER_CIDRS": cidrs})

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

    def test_invalid_range_is_refused_without_its_value(self) -> None:
        with self.assertRaises(render.RenderError) as context:
            run({"CLUSTER_CIDRS": "300.1.1.1/32"})
        self.assertEqual(str(context.exception), "invalid variable: CLUSTER_CIDRS")

    def test_private_relay_ip_is_refused(self) -> None:
        with self.assertRaisesRegex(render.RenderError, "not a public IP"):
            run({"RELAY_PUBLIC_IP": "10.0.0.4"})

    def test_same_host_for_app_and_idp_is_refused(self) -> None:
        with self.assertRaisesRegex(render.RenderError, "must differ"):
            run({"IDP_HOST": VALID["APP_HOST"]})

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
