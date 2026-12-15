"""camera-lab bench data -> contract `finding` and `evidence` (mapping.py). Fixtures: real bench replies, simulated."""

from __future__ import annotations

import hashlib
import json
import math
from typing import Any

import pytest

from hss_edge.contract import data_check
from hss_edge.mapping import (
    CONFIDENCE,
    BenchDataError,
    PointMap,
    build_finding,
    build_manifest,
    finding_id,
    parse_event,
    parse_people,
    pixel_box,
)

from fake_bench import FAKE_JPEG, fixture

FRAME = (1280, 720)


@pytest.fixture
def point(inventory: dict[str, Any]) -> PointMap:
    return PointMap.from_inventory(inventory)


def test_every_captured_event_gives_a_valid_finding(point: PointMap) -> None:
    people = {p.track_id: p for p in parse_people(fixture("observations"))}
    findings = []
    for raw in fixture("eventos"):
        event = parse_event(raw)
        person = people.get(event.track_id)
        finding = build_finding(event, point, FRAME, None if person is None else person.bbox, None)
        assert finding is not None
        assert data_check("finding", finding) == [], raw["kind"]
        findings.append(finding)
    assert {f["eventTypeId"] for f in findings} == {"phone_in_prohibited_zone", "no_helmet", "no_vest",
                                                     "restricted_zone_entry"}  # fmt: skip
    assert all(f["confidence"] == CONFIDENCE == 0.5 for f in findings)
    assert all(f["status"] == "closed" and f["closedAt"] == f["capturedAt"] for f in findings)
    assert all(f["modelVersion"] == "visionkit-standin-0.2.0" for f in findings)
    assert all(f["cameraId"] == "P-11-PAN-1" and f["condition"] == "normal" for f in findings)


def test_a_finding_of_an_episode_is_open_without_closed_at(point: PointMap) -> None:
    event = parse_event(fixture("eventos")[1])
    opened = build_finding(event, point, FRAME, (0.15, 0.6, 0.06, 0.3), None, episode=True)
    assert opened is not None and data_check("finding", opened) == []
    assert (opened["status"], opened["closedAt"]) == ("open", None)
    closed = build_finding(event, point, FRAME, (0.15, 0.6, 0.06, 0.3), None)
    assert closed is not None and {k: v for k, v in closed.items() if k not in ("status", "closedAt")} == {
        k: v for k, v in opened.items() if k not in ("status", "closedAt")
    }


def test_finding_id_is_stable_and_depends_on_point_and_event() -> None:
    first = finding_id("P-11", "3186f0d3c534")
    assert first == finding_id("P-11", "3186f0d3c534")
    assert first != finding_id("P-12", "3186f0d3c534")
    assert first != finding_id("P-11", "b42739b61d6f")
    assert first[14] == "5"  # UUID version 5


def test_no_track_number_in_any_finding(point: PointMap) -> None:
    for raw in fixture("eventos"):
        event = parse_event(raw)
        assert "track" not in repr(event).lower()
        finding = build_finding(event, point, FRAME, (0.1, 0.5, 0.06, 0.3), None)
        text = json.dumps(finding).lower()
        assert "track" not in text and "person_id" not in text and "personid" not in text


def test_box_is_joined_in_pixels_and_clamped(point: PointMap) -> None:
    event = parse_event(fixture("eventos")[1])
    finding = build_finding(event, point, FRAME, (0.1512, 0.6, 0.06, 0.3), None)
    assert finding is not None
    assert finding["boxes"] == [{"kind": "person", "bbox": [194, 432, 77, 216]}]
    assert pixel_box((0.98, 0.9, 0.06, 0.3), FRAME) == {"kind": "person", "bbox": [1254, 648, 26, 72]}
    assert pixel_box((1.0, 0.5, 0.1, 0.1), FRAME) is None
    without = build_finding(event, point, FRAME, None, None)
    assert without is not None and without["boxes"] == []


def test_event_types_and_cameras_without_a_contract_value_give_nothing(point: PointMap) -> None:
    base = fixture("eventos")[0]
    assert build_finding(parse_event({**base, "kind": "vehiculo"}), point, FRAME, None, None) is None
    # P-11 has no PTZ camera in its inventory.
    assert build_finding(parse_event({**base, "camera": "ptz"}), point, FRAME, None, None) is None


def test_zone_is_known_by_zone_id_or_zone_name_only(point: PointMap) -> None:
    base = fixture("eventos")[0]
    for zone, expected in (("Mitad inferior", None), ("Z-P11-MON", "Z-P11-MON"),
                           ("Cuadro completo de la panorámica", "Z-P11-MON"), (None, None)):  # fmt: skip
        finding = build_finding(parse_event({**base, "zone": zone}), point, FRAME, None, None)
        assert finding is not None and finding["zoneId"] == expected


def test_finding_with_thumbnail_and_its_manifest_are_valid(point: PointMap) -> None:
    digest = hashlib.sha256(FAKE_JPEG).hexdigest()
    finding = build_finding(parse_event(fixture("eventos")[0]), point, FRAME, None,
                            {"sha256": digest, "bytes": len(FAKE_JPEG)})  # fmt: skip
    assert finding is not None and data_check("finding", finding) == []
    manifest = build_manifest(finding, digest, len(FAKE_JPEG))
    assert data_check("evidence", manifest) == []
    assert manifest["files"][0]["sha256"] == finding["evidence"]["thumbnail"]["sha256"]


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"id": "../../etc/x"}, "bad event id"),
        ({"id": "ABCDEF123456"}, "bad event id"),
        ({"id": "3186f0d3c5345"}, "bad event id"),
        ({"id": "3186f0d3c53\n"}, "bad event id"),
        ({"id": 12}, "bad event id"),
        ({"kind": 3}, "bad kind"),
        ({"kind": "x" * 101}, "bad kind"),
        ({"camera": None}, "bad camera"),
        ({"t": "1797022280"}, "bad number"),
        ({"t": math.nan}, "bad number"),
        ({"t": True}, "bad number"),
        ({"t": 10.0}, "bad time"),
        ({"track_id": True}, "bad track"),
        ({"track_id": -1}, "bad track"),
        ({"track_id": 2**40}, "bad track"),
        ({"zone": ""}, "bad text"),
        ({"zone": ["a"]}, "bad text"),
    ],
)
def test_malformed_events_are_refused(change: dict[str, Any], reason: str) -> None:
    with pytest.raises(BenchDataError, match=reason):
        parse_event({**fixture("eventos")[0], **change})


def test_an_event_must_be_an_object() -> None:
    with pytest.raises(BenchDataError, match="not an object"):
        parse_event(["3186f0d3c534"])


def test_people_skip_malformed_items_and_bound_the_list() -> None:
    reply = fixture("observations")
    people = parse_people(reply)
    assert [(p.helmet, p.vest) for p in people] == [("yes", "yes"), ("no", "yes"), ("yes", "no"), ("no", "no")]
    bad = {"people": [{"bbox": [0.1, 0.1, 0.0, 0.2]}, {"bbox": [0.1, 0.1, 0.1]}, {"bbox": [2, 0, 0.1, 0.1]}, "x",
                      {"bbox": [0.1, 0.1, 0.1, 0.1], "helmet": "unknown", "vest": None, "track_id": None}]}  # fmt: skip
    (only,) = parse_people(bad)
    assert (only.helmet, only.vest, only.track_id) == (None, None, None)
    with pytest.raises(BenchDataError, match="too many"):
        parse_people({"people": [reply["people"][0]] * 201})
    for wrong in ([], {"people": {}}, {"timestamp": 1}):
        with pytest.raises(BenchDataError):
            parse_people(wrong)
