"""Bundled OpenAPI document of the edge input API and the validators of its request bodies.

`openapi.json` (OpenAPI 3.1, JSON Schema 2020-12) ships inside the package. The server validates a body against one
schema of `components.schemas`, so the document a person reads is the rule the server applies.

An issue is a pair of codes: the JSON pointer of the field and the keyword that failed. It never carries the value
that was received, and never a name the sender chose (an unknown field is reported at its parent, as
`additionalProperties`). `pattern` follows JavaScript semantics, as in the contract (`contract/schema.py`).
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from dataclasses import dataclass
from functools import cache
from importlib import resources
from itertools import islice
from typing import Any

from jsonschema.exceptions import ValidationError

from ..contract.schema import ContractValidator

OPENAPI_FILE = "openapi.json"
MAX_ISSUES = 20
# Errors read from the validator for one body: a body with thousands of bad items costs a bounded time.
MAX_ERRORS_READ = 200
# A path part of an issue: an index, or a property name of the document. Anything else is replaced.
_PATH_PART = re.compile(r"[A-Za-z0-9]{1,40}", re.ASCII)
_CODE = re.compile(r"[A-Za-z_]{1,40}", re.ASCII)


@dataclass(frozen=True)
class Issue:
    """One problem of a request: where (`path`, a JSON pointer) and which rule (`code`). Never the value."""

    path: str
    code: str

    def as_json(self) -> dict[str, str]:
        return {"path": self.path, "code": self.code}


@cache
def openapi_document() -> dict[str, Any]:
    text = resources.files("hss_edge.api").joinpath(OPENAPI_FILE).read_text(encoding="utf-8")
    loaded: dict[str, Any] = json.loads(text)
    return loaded


API_VERSION: str = openapi_document()["info"]["version"]


@cache
def validator(name: str) -> Any:
    """Validator of one schema of `components.schemas`. Raises `KeyError` for an unknown name."""
    schemas = openapi_document()["components"]["schemas"]
    if name not in schemas:
        raise KeyError(name)
    # The references of the document (`#/components/schemas/...`) resolve inside this wrapper.
    wrapper = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$ref": f"#/components/schemas/{name}",
        "components": {"schemas": schemas},
    }
    return ContractValidator(wrapper)


def enum_values(name: str) -> list[str]:
    """The values of an enum schema of the document (event types, conditions, camera reasons)."""
    values = openapi_document()["components"]["schemas"][name]["enum"]
    return [str(value) for value in values]


def _leaves(error: ValidationError) -> Iterator[ValidationError]:
    """The errors to report. A failed `anyOf` (a nullable field) reports the errors of its branches, without the
    branches of another type: `/thumbnail/sha256: pattern` says more than `/thumbnail: anyOf`."""
    if error.validator in ("anyOf", "oneOf") and error.context:
        depth = len(error.absolute_path)
        useful = [child for child in error.context if child.validator != "type" or len(child.absolute_path) > depth]
        if useful:
            for child in useful:
                yield from _leaves(child)
            return
    yield error


def _pointer(error: ValidationError) -> str:
    parts: list[str] = []
    for part in error.absolute_path:
        if isinstance(part, int):
            parts.append(str(part))
        else:
            parts.append(part if _PATH_PART.fullmatch(part) is not None else "_")
    return "".join(f"/{part}" for part in parts)


def body_issues(name: str, instance: object) -> list[Issue]:
    """Schema issues of a request body, sorted and capped at `MAX_ISSUES`. Empty when the body is valid."""
    found: set[tuple[str, str]] = set()
    for error in islice(validator(name).iter_errors(instance), MAX_ERRORS_READ):
        for leaf in _leaves(error):
            code = str(leaf.validator)
            found.add((_pointer(leaf), code if _CODE.fullmatch(code) is not None else "invalid"))
    return [Issue(path, code) for path, code in sorted(found)[:MAX_ISSUES]]
