"""The bundled schema is the one of `packages/edge-contract`, byte for byte."""

from __future__ import annotations

import re

from hss_edge import __version__
from hss_edge.contract import CONTRACT_REVISION
from hss_edge.contract.schema import SCHEMA_FILE, contract_schema

from conftest import CONTRACT_DIR, EDGE_DIR


def test_bundled_schema_is_identical_to_the_contract_package() -> None:
    bundled = (EDGE_DIR / "src" / "hss_edge" / "contract" / SCHEMA_FILE).read_bytes()
    source = (CONTRACT_DIR / "schema" / "edge-contract.schema.json").read_bytes()
    assert bundled == source, "copy packages/edge-contract/schema/edge-contract.schema.json into hss_edge/contract/"


def test_contract_version_and_revision_match_the_schema() -> None:
    schema = contract_schema()
    assert schema["contractVersion"] == 2
    assert schema["contractRevision"] == CONTRACT_REVISION


def test_package_version_matches_pyproject() -> None:
    text = (EDGE_DIR / "pyproject.toml").read_text(encoding="utf-8")
    match = re.search(r'^version = "([^"]+)"$', text, re.MULTILINE)
    assert match is not None
    assert match.group(1) == __version__
