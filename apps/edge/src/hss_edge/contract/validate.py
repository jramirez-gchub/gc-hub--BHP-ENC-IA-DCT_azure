"""Full check of one outgoing event: topic, envelope, source, `data` schema, contract rules and size.

The verdict must equal the one of the TypeScript contract (`parseTopic`, `eventSchemaForTopic`, `parseEvent`
and `expectedSource`). The conformance vectors in `packages/edge-contract/vectors/` keep both in step.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from .envelope import MESSAGE_TYPES, EncodeError, command_type, encode_event, envelope_issues
from .rules import rule_issues
from .schema import command_issues, data_issues
from .topics import SENDABLE_KINDS, expected_source, parse_topic

THUMBNAIL_MAX_BYTES = 1_048_576


class ContractError(ValueError):
    """An event breaks the contract. `issues` names paths and rules, never values."""

    def __init__(self, issues: list[str]) -> None:
        super().__init__("; ".join(issues[:5]))
        self.issues = issues


def data_check(kind: str, data: object) -> list[str]:
    """Schema and rule issues of the `data` of one sendable kind."""
    issues = data_issues(kind, data)
    if issues or not isinstance(data, Mapping):
        return issues
    return rule_issues(kind, data)


def response_issues(name: str, data: object) -> list[str]:
    """Schema and `superRefine` rules of a command response (`responseSchema` of the contract)."""
    issues = command_issues("responses", name, data)
    if issues or not isinstance(data, Mapping):
        return issues
    ok = data["status"] == "ok"
    if ok != (data["errorCode"] is None):
        issues.append("data.errorCode: set only when status is not ok")
    if not ok and data["result"] is not None:
        issues.append("data.result: must be null when status is not ok")
    if ok and name == "evidence.fetch":
        issues.extend(_evidence_fetch_issues(data["result"]))
    return issues


def _evidence_fetch_issues(result: Mapping[str, Any]) -> list[str]:
    """`superRefine` of `evidenceFetchResponseSchema`: the JSON Schema does not express them."""
    issues: list[str] = []
    if (result["kind"] == "clip") != ("durationMs" in result):
        issues.append("data.result.durationMs: set only for a clip")
    if result["kind"] == "thumbnail" and result["bytes"] > THUMBNAIL_MAX_BYTES:
        issues.append("data.result.bytes: a thumbnail is at most 1 MiB")
    return issues


def event_issues(topic: str, event: object) -> list[str]:  # noqa: PLR0911 - one return per check, in order
    parsed = parse_topic(topic)
    if parsed is None:
        return ["topic: not a contract topic"]
    if parsed.kind not in SENDABLE_KINDS:
        return ["topic: this edge does not send this kind"]
    command = parsed.command if parsed.kind == "cmd_res" else None
    expected_type = command_type(command, "res") if command is not None else MESSAGE_TYPES[parsed.kind]
    issues = envelope_issues(event, expected_type)
    if issues or not isinstance(event, dict):
        return issues
    if event["source"] != expected_source(parsed):
        return ["source: does not match the topic"]
    issues = response_issues(command, event["data"]) if command is not None else data_check(parsed.kind, event["data"])
    if issues:
        return issues
    try:
        encode_event(event)
    except EncodeError as error:
        return [f"(root): {error}"]
    return []


def require_valid(topic: str, event: Mapping[str, Any]) -> bytes:
    """Validate the event and return its payload. Raises `ContractError`: an invalid event is never sent."""
    issues = event_issues(topic, dict(event))
    if issues:
        raise ContractError(issues)
    return encode_event(event)
