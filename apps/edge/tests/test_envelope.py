from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any

import pytest

from hss_edge.contract import MAX_MESSAGE_BYTES, build_topic, encode_event, make_event, make_will_event, require_valid
from hss_edge.contract.envelope import (
    MESSAGE_TYPES,
    EncodeError,
    decode_json,
    envelope_issues,
    is_iso_time,
    iso_now,
    iso_to_epoch_ms,
)
from hss_edge.contract.validate import ContractError

TYPE = MESSAGE_TYPES["state"]
WILL = {"online": False, "reason": "connection_lost"}


def _event(**overrides: Any) -> dict[str, Any]:
    event = make_event(type=TYPE, source="gchub/edge/P-11", data=WILL, seq=3)
    event.update(overrides)
    return event


def test_make_event_builds_a_valid_envelope() -> None:
    event = _event()
    assert envelope_issues(event, TYPE) == []
    assert event["specversion"] == "1.0"
    assert event["datacontenttype"] == "application/json"
    assert event["time"] == event["sentat"]


def test_make_event_keeps_an_explicit_id_and_time() -> None:
    event = make_event(type=TYPE, source="s", data={}, seq=1, id="i", time="t", sent_at="u")
    assert (event["id"], event["time"], event["sentat"]) == ("i", "t", "u")


def test_ids_are_random_uuid4() -> None:
    ids = {make_event(type=TYPE, source="s", data={}, seq=1)["id"] for _ in range(50)}
    assert len(ids) == 50
    assert all(re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", i) for i in ids)


def test_will_event_uses_seq_0_and_the_state_type() -> None:
    will = make_will_event("P-11")
    assert will["seq"] == 0
    assert will["data"] == WILL
    assert will["source"] == "gchub/edge/P-11"
    require_valid(build_topic("P-11", "state"), will)


def test_iso_now_has_the_format_of_javascript() -> None:
    moment = datetime(2026, 12, 11, 13, 4, 5, 678_901, tzinfo=timezone.utc)
    assert iso_now(moment) == "2026-12-11T13:04:05.678Z"
    assert is_iso_time(iso_now())


@pytest.mark.parametrize(
    "value",
    ["2026-12-11T10:00:00", "2026-12-11 10:00:00Z", "2026-13-01T10:00:00Z", "2026-02-29T10:00:00Z", "x", 5, None],
)
def test_is_iso_time_rejects_bad_times(value: object) -> None:
    assert not is_iso_time(value)


def test_is_iso_time_accepts_a_leap_day_and_offsets() -> None:
    assert is_iso_time("2028-02-29T10:00:00Z")
    assert is_iso_time("2026-12-11T10:00:00.123456-03:00")


def test_iso_to_epoch_ms_handles_offsets_and_fractions() -> None:
    assert iso_to_epoch_ms("1970-01-01T00:00:00Z") == 0
    assert iso_to_epoch_ms("1970-01-01T00:00:01.2345Z") == 1234
    assert iso_to_epoch_ms("2026-12-11T07:00:00-03:00") == iso_to_epoch_ms("2026-12-11T10:00:00Z")
    assert iso_to_epoch_ms("2026-12-11T12:00:00+02:00") == iso_to_epoch_ms("2026-12-11T10:00:00Z")
    with pytest.raises(ValueError, match="contract time"):
        iso_to_epoch_ms("2026-12-11T10:00:00")


@pytest.mark.parametrize(
    ("overrides", "issue"),
    [
        ({"specversion": "0.3"}, "specversion"),
        ({"id": "abc"}, "id"),
        ({"source": "gchub/edge/P-1"}, "source"),
        ({"source": "gchub/edge/P-11\n"}, "source"),
        ({"type": "cl.gchub.edge.telemetry.v1"}, "type"),
        ({"time": "yesterday"}, "time"),
        ({"sentat": None}, "sentat"),
        ({"datacontenttype": "text/plain"}, "datacontenttype"),
        ({"seq": -1}, "seq"),
        ({"seq": 1.5}, "seq"),
        ({"seq": True}, "seq"),
        ({"seq": 2**53}, "seq"),
        ({"extra": 1}, "extra"),
    ],
)
def test_envelope_issues_names_each_bad_field(overrides: dict[str, Any], issue: str) -> None:
    issues = envelope_issues(_event(**overrides), TYPE)
    assert any(item.startswith(issue) for item in issues), issues


def test_envelope_issues_rejects_a_missing_field_and_a_non_object() -> None:
    event = _event()
    del event["data"]
    assert envelope_issues(event, TYPE) == ["data: missing"]
    assert envelope_issues([], TYPE) == ["(root): not an object"]


def test_seq_may_be_an_integral_float() -> None:
    assert envelope_issues(_event(seq=4.0), TYPE) == []


def test_encode_event_is_compact_utf8() -> None:
    payload = encode_event({"a": "é", "b": [1, 2]})
    assert payload == '{"a":"é","b":[1,2]}'.encode()


def test_encode_event_refuses_nan_and_non_json_and_too_large() -> None:
    with pytest.raises(EncodeError):
        encode_event({"a": float("nan")})
    with pytest.raises(EncodeError):
        encode_event({"a": object()})
    with pytest.raises(EncodeError, match="64 KiB"):
        encode_event({"a": "x" * MAX_MESSAGE_BYTES})


def test_require_valid_refuses_an_oversize_event() -> None:
    event = _event(data={**WILL, "pad": "x" * MAX_MESSAGE_BYTES})
    with pytest.raises(ContractError):
        require_valid(build_topic("P-11", "state"), event)


def test_decode_json_rejects_nan_and_infinity() -> None:
    for text in ("NaN", '{"a": Infinity}', "[-Infinity]"):
        with pytest.raises(ValueError, match="not JSON"):
            decode_json(text)
    assert decode_json('{"a": 1.5}') == {"a": 1.5}
