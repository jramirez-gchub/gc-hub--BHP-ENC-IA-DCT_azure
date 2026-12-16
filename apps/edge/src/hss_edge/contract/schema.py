"""Bundled JSON Schema of the edge contract and the validators of the `data` of each message.

`edge-contract.schema.json` is a byte-identical copy of `packages/edge-contract/schema/edge-contract.schema.json`
(a test checks it). The schema describes only the `data` of each message: the envelope, the topics and the
`refine`/`superRefine` rules of the TypeScript sources live in `envelope.py`, `topics.py` and `rules.py`.

`pattern` follows the semantics of the TypeScript parser: ASCII classes (`\\d` is 0-9 only) and `$` only at the end
of the text, as in JavaScript. Python `re` would accept other digits and a final line break. String lengths need no
change: Zod 4 and JSON Schema both count code points.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterator, Mapping
from functools import cache
from importlib import resources
from typing import Any

from jsonschema import Draft202012Validator, validators
from jsonschema.exceptions import ValidationError

SCHEMA_FILE = "edge-contract.schema.json"

# Message key of the schema for each topic kind the edge sends.
DATA_SCHEMA_OF_KIND: Mapping[str, str] = {
    "state": "state",
    "inventory": "inventory",
    "obs": "observations",
    "finding": "finding",
    "evidence": "evidenceManifest",
    "health": "health",
    "tel": "telemetry",
}


@cache
def contract_schema() -> dict[str, Any]:
    text = resources.files("hss_edge.contract").joinpath(SCHEMA_FILE).read_text(encoding="utf-8")
    loaded: dict[str, Any] = json.loads(text)
    return loaded


@cache
def js_pattern(pattern: str) -> re.Pattern[str]:
    """Compile a schema pattern with JavaScript semantics (ASCII classes, `$` only at the very end)."""
    if pattern.endswith("$") and not pattern.endswith("\\$"):
        pattern = pattern[:-1] + r"\Z"
    return re.compile(pattern, re.ASCII)


def _pattern(validator: Any, pattern: str, instance: Any, schema: Any) -> Iterator[ValidationError]:
    if isinstance(instance, str) and js_pattern(pattern).search(instance) is None:
        yield ValidationError("does not match the pattern")


ContractValidator = validators.extend(  # type: ignore[no-untyped-call]
    Draft202012Validator,
    {"pattern": _pattern},
)


@cache
def data_validator(kind: str) -> Any:
    """Validator of the `data` of one topic kind. Raises `KeyError` for a kind the edge does not send."""
    schema = contract_schema()["messages"][DATA_SCHEMA_OF_KIND[kind]]
    return ContractValidator(schema)


def data_issues(kind: str, data: object) -> list[str]:
    """Schema issues of `data`, as `path: keyword`. The messages never quote a value."""
    issues: list[str] = []
    for error in data_validator(kind).iter_errors(data):
        path = ".".join(str(part) for part in error.absolute_path) or "(root)"
        issues.append(f"data.{path}: {error.validator}")
    return sorted(issues)


def schema_pattern(*path: str | int) -> str:
    """Read one pattern of the bundled schema, so the envelope uses the same regex as the data."""
    node: Any = contract_schema()
    for part in path:
        node = node[part]
    if not isinstance(node, str):
        raise TypeError("schema path does not point to a pattern")
    return node


@cache
def command_validator(section: str, name: str) -> Any:
    """Validator of the `data` of a command request (`commands`) or response (`responses`). `KeyError` if unknown."""
    if section not in ("commands", "responses"):
        raise KeyError(section)
    return ContractValidator(contract_schema()[section][name])


def command_issues(section: str, name: str, data: object) -> list[str]:
    """Schema issues of the `data` of a command message, as `path: keyword`. Never quotes a value."""
    issues: list[str] = []
    for error in command_validator(section, name).iter_errors(data):
        path = ".".join(str(part) for part in error.absolute_path) or "(root)"
        issues.append(f"data.{path}: {error.validator}")
    return sorted(issues)
