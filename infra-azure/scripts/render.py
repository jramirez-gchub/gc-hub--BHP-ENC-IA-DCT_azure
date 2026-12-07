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


# Widest range accepted in ALLOWED_CIDRS (people): /16 in IPv4, /48 in IPv6. Several wide ranges cannot open the
# environment to the internet by mistake.
MIN_PREFIX = {4: 16, 6: 48}


def cidrs(name: str, required: bool = True, people: bool = False) -> list[str]:
    raw = os.environ.get(name, "").strip()
    if not raw:
        if required:
            raise RenderError(f"missing variable: {name}")
        return []
    items = [item.strip() for item in raw.split(",") if item.strip()]
    if len(items) > MAX_CIDRS:
        raise RenderError(f"invalid variable: {name} (more than {MAX_CIDRS} ranges)")
    result: list[str] = []
    for item in items:
        try:
            # strict for the ranges of people: 10.1.2.3/8 is a typing error, not 10.0.0.0/8.
            network = ipaddress.ip_network(item, strict=people)
        except ValueError as error:
            raise RenderError(f"invalid variable: {name}") from error
        # The whole internet is never an allowed range.
        if network.prefixlen == 0:
            raise RenderError(f"invalid variable: {name} (a /0 range is not allowed)")
        if people and network.prefixlen < MIN_PREFIX[network.version]:
            raise RenderError(f"invalid variable: {name} (wider than /{MIN_PREFIX[network.version]})")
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
    allowed = cidrs("ALLOWED_CIDRS", people=True)
    cluster = cidrs("CLUSTER_CIDRS", required=False)
    values = {
        "WEB_IMAGE": matching("WEB_IMAGE", IMAGE),
        "SIMULATOR_IMAGE": matching("SIMULATOR_IMAGE", IMAGE),
        "APP_HOST": matching("APP_HOST", HOST),
        "IDP_HOST": matching("IDP_HOST", HOST),
        "TLS_CERT_URI": matching("TLS_CERT_URI", CERT_URI),
        "KEYVAULT_NAME": matching("KEYVAULT_NAME", KEYVAULT),
        "TENANT_ID": matching("TENANT_ID", GUID),
        "WORKLOAD_CLIENT_ID": matching("WORKLOAD_CLIENT_ID", GUID),
        "RELAY_PUBLIC_IP": public_ip("RELAY_PUBLIC_IP"),
        "INGRESS_ALLOWED_CIDRS": ",".join(dict.fromkeys(allowed + cluster)),
    }
    if values["APP_HOST"] == values["IDP_HOST"]:
        raise RenderError("invalid variables: APP_HOST and IDP_HOST must differ")

    lines: list[str] = []
    for line in text.splitlines():
        # A YAML list item: one item per allowed range, same indentation (loadBalancerSourceRanges).
        stripped = line.strip()
        indent = line[: len(line) - len(line.lstrip())]
        if stripped == "- __ALLOWED_CIDRS_LIST__":
            lines.extend(f"{indent}- {cidr}" for cidr in allowed)
            continue
        # A NetworkPolicy peer list: one ipBlock per allowed range.
        if stripped == "- __ALLOWED_CIDRS_IPBLOCKS__":
            for cidr in allowed:
                lines.extend([f"{indent}- ipBlock:", f"{indent}    cidr: {cidr}"])
            continue
        lines.append(line)
    output = "\n".join(lines) + "\n"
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
