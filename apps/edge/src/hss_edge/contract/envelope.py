"""CloudEvents 1.0 envelope of the contract (`packages/edge-contract/src/envelope.ts`).

Every message is a strict JSON object with the extensions `seq` and `sentat`. The size limit is 64 KiB.
"""

from __future__ import annotations

import json
import re
import uuid
from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Any

from .schema import js_pattern, schema_pattern

MAX_MESSAGE_BYTES = 64 * 1024
MAX_SAFE_INTEGER = 2**53 - 1

MESSAGE_TYPES: Mapping[str, str] = {
    "state": "cl.gchub.edge.state.v1",
    "inventory": "cl.gchub.edge.inventory.v1",
    "obs": "cl.gchub.edge.observations.v1",
    "finding": "cl.gchub.edge.finding.v1",
    "evidence": "cl.gchub.edge.evidence.v1",
    "health": "cl.gchub.edge.health.v1",
    "tel": "cl.gchub.edge.telemetry.v1",
}


def command_type(name: str, direction: str) -> str:
    """CloudEvents `type` of a command request (`req`, from the cloud) or response (`res`, from the edge)."""
    if direction not in ("req", "res"):
        raise ValueError("direction must be req or res")
    side = "cloud" if direction == "req" else "edge"
    return f"cl.gchub.{side}.cmd.{name}.{direction}.v1"


ENVELOPE_KEYS = frozenset({"specversion", "id", "source", "type", "time", "datacontenttype", "seq", "sentat", "data"})
SOURCE = js_pattern(r"^gchub\/(?:edge\/P-\d{2}|cloud)$")
# The same regexes as the `data` schemas (Zod `z.uuid()` and `z.iso.datetime({ offset: true })`).
UUID = js_pattern(schema_pattern("messages", "state", "anyOf", 0, "properties", "bootId", "pattern"))
ISO_TIME = js_pattern(schema_pattern("messages", "health", "properties", "observedAt", "pattern"))
_ISO_PARTS = re.compile(
    r"(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|([+-])(\d{2}):(\d{2}))", re.ASCII
)


class EncodeError(ValueError):
    """The event cannot be encoded as a contract message (not JSON or too large)."""


def iso_now(now: datetime | None = None) -> str:
    """Time in the format of JavaScript `toISOString`: UTC, milliseconds, `Z`."""
    moment = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


def is_iso_time(value: object) -> bool:
    return isinstance(value, str) and len(value) <= 40 and ISO_TIME.search(value) is not None


def iso_to_epoch_ms(value: str) -> int:
    """Epoch milliseconds of a contract time, as JavaScript `Date.parse` gives it (extra digits truncated)."""
    match = _ISO_PARTS.fullmatch(value)
    if match is None or not is_iso_time(value):
        raise ValueError("not a contract time")
    year, month, day, hour, minute, second = (int(match.group(index)) for index in range(1, 7))
    fraction = (match.group(7) or "")[:3].ljust(3, "0")
    base = datetime(year, month, day, hour, minute, second, tzinfo=timezone.utc)
    millis = int(base.timestamp()) * 1000 + int(fraction)
    if match.group(8) is not None:
        offset = (int(match.group(9)) * 60 + int(match.group(10))) * 60_000
        millis = millis - offset if match.group(8) == "+" else millis + offset
    return millis


def make_event(
    *,
    type: str,
    source: str,
    data: object,
    seq: int,
    id: str | None = None,
    time: str | None = None,
    sent_at: str | None = None,
) -> dict[str, Any]:
    now = iso_now()
    return {
        "specversion": "1.0",
        "id": id or str(uuid.uuid4()),
        "source": source,
        "type": type,
        "time": time or now,
        "datacontenttype": "application/json",
        "seq": seq,
        "sentat": sent_at or now,
        "data": data,
    }


def make_will_event(point_id: str) -> dict[str, Any]:
    """Will event of an edge (`makeWillEvent`). Sequence 0 is reserved for it."""
    return make_event(
        type=MESSAGE_TYPES["state"],
        source=f"gchub/edge/{point_id}",
        seq=0,
        data={"online": False, "reason": "connection_lost"},
    )


def _is_int(value: object) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    return isinstance(value, float) and value.is_integer()


def envelope_issues(event: object, expected_type: str) -> list[str]:
    """Issues of the envelope (`eventSchema` of the contract). The `data` is checked apart."""
    if not isinstance(event, dict):
        return ["(root): not an object"]
    issues = [f"{key}: unknown field" for key in sorted(set(event) - ENVELOPE_KEYS)]
    issues += [f"{key}: missing" for key in sorted(ENVELOPE_KEYS - set(event))]
    if issues:
        return issues
    if event["specversion"] != "1.0":
        issues.append("specversion: not 1.0")
    if not isinstance(event["id"], str) or UUID.search(event["id"]) is None:
        issues.append("id: not a UUID")
    source = event["source"]
    if not isinstance(source, str) or len(source) > 32 or SOURCE.search(source) is None:
        issues.append("source: invalid")
    if event["type"] != expected_type:
        issues.append("type: does not match the topic")
    for key in ("time", "sentat"):
        if not is_iso_time(event[key]):
            issues.append(f"{key}: not an ISO time with offset")
    if event["datacontenttype"] != "application/json":
        issues.append("datacontenttype: not application/json")
    seq = event["seq"]
    if not _is_int(seq) or not 0 <= seq <= MAX_SAFE_INTEGER:
        issues.append("seq: not an integer from 0 to 2^53 - 1")
    return issues


def encode_event(event: Mapping[str, Any]) -> bytes:
    """Compact UTF-8 JSON, as JavaScript `JSON.stringify`. Raises `EncodeError` over 64 KiB or on non-JSON data."""
    try:
        text = json.dumps(event, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    except (TypeError, ValueError) as error:
        raise EncodeError("event is not JSON") from error
    payload = text.encode("utf-8")
    if len(payload) > MAX_MESSAGE_BYTES:
        raise EncodeError("event is larger than 64 KiB")
    return payload


def _reject_constant(name: str) -> None:
    raise ValueError(f"{name} is not JSON")


def decode_json(text: str | bytes) -> object:
    """Strict JSON (no NaN or Infinity), as JavaScript `JSON.parse`."""
    result: object = json.loads(text, parse_constant=_reject_constant)
    return result
