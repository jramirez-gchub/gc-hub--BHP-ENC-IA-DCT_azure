"""The Python validator gives the verdict of the TypeScript contract for every shared vector.

`packages/edge-contract/src/vectors.spec.ts` checks the same vectors with the real TypeScript parser.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from hss_edge.contract import event_issues
from hss_edge.contract.envelope import decode_json

from conftest import CONTRACT_DIR

VECTOR_DIR = CONTRACT_DIR / "vectors"
FILES = sorted(VECTOR_DIR.glob("*.json"))


def _load(path: Path) -> list[dict[str, Any]]:
    loaded = decode_json(path.read_bytes())
    assert isinstance(loaded, list)
    return loaded


CASES = [(path.stem, vector) for path in FILES for vector in _load(path)]


def test_vector_files_exist() -> None:
    assert [path.name for path in FILES] == [
        "evidence.json",
        "finding.json",
        "health.json",
        "inventory.json",
        "observations.json",
        "state.json",
        "telemetry.json",
    ]


@pytest.mark.parametrize(("file", "vector"), CASES, ids=[f"{file}: {vector['name']}" for file, vector in CASES])
def test_python_verdict_matches_the_vector(file: str, vector: dict[str, Any]) -> None:
    issues = event_issues(vector["topic"], vector["event"])
    assert (issues == []) is vector["valid"], issues
