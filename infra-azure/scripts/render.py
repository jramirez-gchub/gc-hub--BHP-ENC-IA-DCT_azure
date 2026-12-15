#!/usr/bin/env python3
"""Replaces the placeholders `__NAME__` of the DEV manifests (ADR 0032) with checked values.

Input: the output of `kubectl kustomize` on stdin. Output: the manifests on stdout.
Values come from environment variables (pipeline variable group `gchub-aks-dev`). Each value must match a strict
pattern before it goes into a manifest, so a variable can never add YAML keys or other resources.
Errors name the variable, never its value. Exit code 2 on any error. Standard library only.
"""

from __future__ import annotations

import ipaddress
import os
import re
import sys

HOST = re.compile(r"^(?=.{1,63}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$")
GUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
KEYVAULT = re.compile(r"^[a-zA-Z][a-zA-Z0-9-]{1,22}[a-zA-Z0-9]$")
CERT_URI = re.compile(r"^https://[a-zA-Z][a-zA-Z0-9-]{1,22}[a-zA-Z0-9]\.vault\.azure\.net/certificates/[a-zA-Z0-9-]{1,127}$")
# Images only from the Azure Container Registry, always by digest.
IMAGE = re.compile(r"^[a-z0-9]{5,50}\.azurecr\.io/[a-z0-9]+([._/-][a-z0-9]+)*@sha256:[a-f0-9]{64}$")
PLACEHOLDER = re.compile(r"__[A-Z][A-Z0-9_]*__")
MAX_CIDRS = 40


class RenderError(Exception):
    pass


def env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RenderError(f"missing variable: {name}")
    return value


def matching(name: str, pattern: re.Pattern[str]) -> str:
    value = env(name)
    if not pattern.fullmatch(value):
        raise RenderError(f"invalid variable: {name}")
    return value


def cidrs(name: str) -> list[str]:
    raw = env(name)
    items = [item.strip() for item in raw.split(",") if item.strip()]
    if len(items) > MAX_CIDRS:
        raise RenderError(f"invalid variable: {name} (more than {MAX_CIDRS} ranges)")
    result: list[str] = []
    for item in items:
        try:
            network = ipaddress.ip_network(item, strict=False)
        except ValueError as error:
            raise RenderError(f"invalid variable: {name}") from error
        # The whole internet is never an allowed range.
        if network.prefixlen == 0:
            raise RenderError(f"invalid variable: {name} (a /0 range is not allowed)")
        result.append(str(network))
    return result


def public_ip(name: str) -> str:
    value = env(name)
    try:
        address = ipaddress.ip_address(value)
    except ValueError as error:
        raise RenderError(f"invalid variable: {name}") from error
    if not address.is_global:
        raise RenderError(f"invalid variable: {name} (not a public IP)")
    return str(address)


def render(text: str) -> str:
    # ADR 0033: Entra ID (oauth2-proxy) replaces the allowed IPs of the people. Only the addresses of the cluster stay,
    # for the server paths of the IdP (Ingress idp-backchannel).
    values = {
        "WEB_IMAGE": matching("WEB_IMAGE", IMAGE),
        "SIMULATOR_IMAGE": matching("SIMULATOR_IMAGE", IMAGE),
        "APP_HOST": matching("APP_HOST", HOST),
        "IDP_HOST": matching("IDP_HOST", HOST),
        "TLS_CERT_URI": matching("TLS_CERT_URI", CERT_URI),
        "KEYVAULT_NAME": matching("KEYVAULT_NAME", KEYVAULT),
        "TENANT_ID": matching("TENANT_ID", GUID),
        "WORKLOAD_CLIENT_ID": matching("WORKLOAD_CLIENT_ID", GUID),
        # App registration of oauth2-proxy (Workload Identity, no client secret).
        "ENTRA_CLIENT_ID": matching("ENTRA_CLIENT_ID", GUID),
        "RELAY_PUBLIC_IP": public_ip("RELAY_PUBLIC_IP"),
        "CLUSTER_CIDRS": ",".join(dict.fromkeys(cidrs("CLUSTER_CIDRS"))),
    }
    if values["APP_HOST"] == values["IDP_HOST"]:
        raise RenderError("invalid variables: APP_HOST and IDP_HOST must differ")
    if values["ENTRA_CLIENT_ID"] == values["WORKLOAD_CLIENT_ID"]:
        raise RenderError("invalid variables: ENTRA_CLIENT_ID and WORKLOAD_CLIENT_ID must differ")

    output = text if text.endswith("\n") else text + "\n"
    for name, value in values.items():
        output = output.replace(f"__{name}__", value)
    left = sorted(set(PLACEHOLDER.findall(output)))
    if left:
        raise RenderError(f"placeholders without a value: {', '.join(left)}")
    return output


def main() -> int:
    try:
        sys.stdout.write(render(sys.stdin.read()))
    except RenderError as error:
        sys.stderr.write(f"render: {error}\n")
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
