"""Source `api`: the backend of the edge input API, called as the server calls it. No network (the HTTP side is in
`test_api_server.py`). Fake clocks, simulated data only."""

from __future__ import annotations

import copy
import hashlib
import io
import json
from pathlib import Path
from typing import Any

import pytest

from hss_edge.agent import Agent
from hss_edge.api import ApiError
from hss_edge.api.mapping import finding_id
from hss_edge.api.schema import Issue, body_issues
from hss_edge.contract import data_check, event_issues
from hss_edge.log import Logger
from hss_edge.mapping import epoch_to_iso
from hss_edge.mapping import finding_id as camera_lab_finding_id
from hss_edge.outbox import Outbox
from hss_edge.sources import api as api_source
from hss_edge.sources.base import CameraStatus, SourceEvent, SourceMetrics

from api_helpers import CAMERA, SECRET_TRACK, START, ZONE, ApiSetup, person, thumbnail_of
from conftest import FakeClock, FakeLink
from fake_bench import FAKE_JPEG

SECOND_CAMERA = "P-11-PAN-2"


@pytest.fixture
def setup(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> ApiSetup:
    return ApiSetup(tmp_path, inventory, log)


def _kinds(events: list[SourceEvent]) -> list[str]:
    return [event.kind for event in events]


def _valid(events: list[SourceEvent]) -> list[SourceEvent]:
    """Every message passes the schema and the rules of the contract, as in the agent."""
    for event in events:
        assert data_check(event.kind, event.data) == [], event.kind
    return events


def _refused(caught: pytest.ExceptionInfo[ApiError]) -> tuple[int, str, list[Issue]]:
    return caught.value.status, caught.value.code, caught.value.issues


def _two_camera_inventory(inventory: dict[str, Any]) -> dict[str, Any]:
    changed = copy.deepcopy(inventory)
    second = {**changed["cameras"][0], "cameraId": SECOND_CAMERA, "code": "PAN-2", "label": "Panorámica 2"}
    changed["cameras"].append(second)
    changed["zones"][0]["cameraIds"] = [CAMERA, SECOND_CAMERA]
    assert data_check("inventory", changed) == []
    return changed


# ---------------------------------------------------------------- events


def test_an_event_becomes_a_finding_of_the_contract(setup: ApiSetup) -> None:
    setup.anonymized()
    event = setup.event(ground={"x": 12.3456, "y": -48.101}, groupSize=2, thumbnail=thumbnail_of())
    assert setup.events(event) == [{"eventId": "evt-1", "result": "accepted", "findingId": finding_id("P-11", "evt-1")}]
    (message,) = _valid(setup.poll())
    assert message.kind == "finding" and message.time == event["capturedAt"]
    assert message.data == {
        "findingId": finding_id("P-11", "evt-1"),
        "eventTypeId": "no_helmet",
        "severity": "critical",
        "pointId": "P-11",
        "cameraId": CAMERA,
        "zoneId": ZONE,
        "capturedAt": event["capturedAt"],
        "confidence": 0.91,
        "condition": "normal",
        "frame": {"width": 1920, "height": 1080},
        "boxes": [{"kind": "person", "bbox": [812, 340, 64, 180]}],
        "anonymized": True,
        "anonymizedAt": "edge",
        "evidence": {"thumbnail": thumbnail_of(), "clip": None},
        "status": "open",
        "closedAt": None,
        "modelVersion": "visionkit-standin-0.2.0",
        "location": {"x": 12.35, "y": -48.1},
        "groupSize": 2,
    }
    # The id is a UUID v5 in a namespace of this source: the same event id of camera-lab gives another finding.
    assert finding_id("P-11", "evt-1") != camera_lab_finding_id("P-11", "evt-1")
    assert finding_id("P-11", "evt-1") != finding_id("P-12", "evt-1")


def test_optional_fields_and_every_event_type(setup: ApiSetup) -> None:
    types = ["no_helmet", "no_vest", "restricted_zone_entry", "person_vehicle_proximity", "phone_in_prohibited_zone",
             "phone_use"]  # fmt: skip
    events = [
        setup.event(
            f"evt-{index}",
            eventType=event_type,
            zoneId=None,
            condition="night",
            modelVersion="ppe-2.3.1",
            boxes=[],
            thumbnail=None,
        )
        for index, event_type in enumerate(types)
    ]
    assert [result["result"] for result in setup.events(*events)] == ["accepted"] * 6
    findings = [message.data for message in _valid(setup.poll())]
    assert [finding["eventTypeId"] for finding in findings] == types
    assert {finding["severity"] for finding in findings} == {"critical", "non_critical"}
    first = findings[0]
    assert (first["zoneId"], first["condition"], first["modelVersion"], first["boxes"]) == (
        None, "night", "ppe-2.3.1", [])  # fmt: skip
    assert first["evidence"] == {"thumbnail": None, "clip": None}
    assert "location" not in first and "groupSize" not in first


def test_a_repeat_is_a_duplicate_and_sends_nothing(setup: ApiSetup) -> None:
    event = setup.event()
    setup.events(event)
    assert _kinds(setup.poll()) == ["finding"]
    assert [result["result"] for result in setup.events(event, event)] == ["duplicate", "duplicate"]
    assert setup.poll() == []


def test_open_then_closed_sends_a_second_finding(setup: ApiSetup) -> None:
    opened = setup.event()
    setup.events(opened)
    setup.poll()
    setup.advance(30)
    closed = setup.event(capturedAt=opened["capturedAt"], status="closed", closedAt=setup.iso(-1))
    (result,) = setup.events(closed)
    assert result == {"eventId": "evt-1", "result": "closed", "findingId": finding_id("P-11", "evt-1")}
    (message,) = _valid(setup.poll())
    assert (message.data["findingId"], message.data["status"], message.data["closedAt"]) == (
        finding_id("P-11", "evt-1"), "closed", closed["closedAt"])  # fmt: skip
    # A repeat of the closed event, and a late `open`, change nothing.
    assert [result["result"] for result in setup.events(closed, opened)] == ["duplicate", "duplicate"]
    assert setup.poll() == []


def test_open_and_closed_in_one_request(setup: ApiSetup) -> None:
    opened = setup.event()
    closed = setup.event(status="closed")
    assert [result["result"] for result in setup.events(opened, closed)] == ["accepted", "closed"]
    assert [message.data["status"] for message in _valid(setup.poll())] == ["open", "closed"]


def test_an_event_may_arrive_already_closed(setup: ApiSetup) -> None:
    assert [result["result"] for result in setup.events(setup.event(status="closed"))] == ["accepted"]
    (message,) = _valid(setup.poll())
    assert message.data["status"] == "closed" and message.data["closedAt"] is not None


def test_an_event_open_for_hours_can_still_close(setup: ApiSetup) -> None:
    opened = setup.event()
    setup.events(opened)
    setup.poll()
    setup.advance(3 * 3600)
    closed = setup.event(capturedAt=opened["capturedAt"], status="closed", closedAt=setup.iso(-1))
    assert [result["result"] for result in setup.events(closed)] == ["closed"]
    # The same old capture time in a new event is refused.
    with pytest.raises(ApiError) as caught:
        setup.events(setup.event("evt-2", capturedAt=opened["capturedAt"]))
    assert _refused(caught) == (422, "time_out_of_range", [Issue("/events/0/capturedAt", "time_out_of_range")])


@pytest.mark.parametrize(
    ("change", "path"),
    [
        ({"eventType": "no_vest"}, "/events/0/eventType"),
        ({"thumbnail": thumbnail_of(b"\xff\xd8\xffother")}, "/events/0/thumbnail"),
    ],
)
def test_a_closed_update_of_another_event_is_a_conflict(setup: ApiSetup, change: dict[str, Any], path: str) -> None:
    setup.anonymized()
    setup.events(setup.event(thumbnail=thumbnail_of()))
    setup.poll()
    with pytest.raises(ApiError) as caught:
        setup.events(setup.event(status="closed", **change))
    assert _refused(caught) == (409, "event_conflict", [Issue(path, "event_conflict")])
    assert setup.poll() == []
    # The event is still open: its true `closed` update passes, with or without the descriptor.
    assert [result["result"] for result in setup.events(setup.event(status="closed"))] == ["closed"]
    assert setup.poll()[0].data["evidence"]["thumbnail"] == thumbnail_of()


def test_the_closed_update_may_announce_the_photo(setup: ApiSetup) -> None:
    setup.anonymized()
    setup.events(setup.event())
    setup.events(setup.event(status="closed", thumbnail=thumbnail_of()))
    assert setup.photo()["result"] == "accepted"
    opened, closed, manifest = _valid(setup.poll())
    assert (opened.kind, closed.kind, manifest.kind) == ("finding", "finding", "evidence")
    assert opened.data["evidence"]["thumbnail"] is None
    assert closed.data["evidence"]["thumbnail"] == thumbnail_of()


def test_the_photo_announced_at_the_close_needs_the_proof_since_the_start_of_the_event(setup: ApiSetup) -> None:
    opened = setup.event()
    setup.events(opened)  # captured before the camera reported its anonymization
    setup.anonymized()
    closed = setup.event(capturedAt=opened["capturedAt"], status="closed", thumbnail=thumbnail_of())
    assert [result["result"] for result in setup.events(closed)] == ["closed"]
    (closing,) = _valid(setup.poll())
    assert (closing.data["status"], closing.data["evidence"]["thumbnail"]) == ("closed", None)
    with pytest.raises(ApiError, match="anonymization_not_active"):
        setup.photo()


def test_semantic_errors_refuse_the_whole_request(setup: ApiSetup) -> None:
    good = setup.event("evt-good")
    bad = [
        (setup.event(cameraId="P-11-PTZ-1"), Issue("/events/1/cameraId", "unknown_camera")),
        (setup.event(cameraId="P-12-PAN-1"), Issue("/events/1/cameraId", "unknown_camera")),
        (setup.event(zoneId="Z-P11-XXX"), Issue("/events/1/zoneId", "unknown_zone")),
        (setup.event(zoneId="Z-P12-MON"), Issue("/events/1/zoneId", "unknown_zone")),
        (
            setup.event(boxes=[{"kind": "person", "bbox": [1900, 0, 21, 10]}]),
            Issue("/events/1/boxes/0/bbox", "box_outside_frame"),
        ),
        (
            setup.event(boxes=[{"kind": "vehicle", "bbox": [0, 1000, 10, 81]}]),
            Issue("/events/1/boxes/0/bbox", "box_outside_frame"),
        ),
        (setup.event(capturedAt=setup.iso(-3601)), Issue("/events/1/capturedAt", "time_out_of_range")),
        (setup.event(capturedAt=setup.iso(301)), Issue("/events/1/capturedAt", "time_out_of_range")),
        (setup.event(capturedAt="0000-01-01T00:00:00Z"), Issue("/events/1/capturedAt", "time_out_of_range")),
        (setup.event(status="closed", closedAt=setup.iso(-3)), Issue("/events/1/closedAt", "closed_before_captured")),
        (setup.event(status="closed", closedAt=setup.iso(301)), Issue("/events/1/closedAt", "time_out_of_range")),
    ]
    for event, issue in bad:
        with pytest.raises(ApiError) as caught:
            setup.events(good, event)
        assert _refused(caught) == (422, issue.code, [issue])
    # Nothing was applied: no message, and the good event is still new.
    assert setup.poll() == []
    assert [result["result"] for result in setup.events(good)] == ["accepted"]
    # The limits of the time window are inside it.
    edge = [setup.event("evt-old", capturedAt=setup.iso(-3600)), setup.event("evt-new", capturedAt=setup.iso(300))]
    assert [result["result"] for result in setup.events(*edge)] == ["accepted", "accepted"]


def test_every_issue_of_a_request_is_reported(setup: ApiSetup) -> None:
    with pytest.raises(ApiError) as caught:
        setup.events(
            setup.event(cameraId="P-11-PTZ-1", zoneId="Z-P11-XXX"), setup.event("evt-2", capturedAt=setup.iso(400))
        )
    assert caught.value.issues == [
        Issue("/events/0/cameraId", "unknown_camera"),
        Issue("/events/0/zoneId", "unknown_zone"),
        Issue("/events/1/capturedAt", "time_out_of_range"),
    ]


def test_without_uploader_the_finding_announces_no_photo(
    tmp_path: Path, inventory: dict[str, Any], log: Logger
) -> None:
    setup = ApiSetup(tmp_path, inventory, log, upload=False)
    setup.events(setup.event(thumbnail=thumbnail_of()))
    (message,) = _valid(setup.poll())
    assert message.data["evidence"] == {"thumbnail": None, "clip": None}
    setup.cameras()
    with pytest.raises(ApiError) as caught:
        setup.photo()
    assert _refused(caught) == (503, "upload_not_configured", [])
    assert setup.source.get_status()["uploadConfigured"] is False


# ---------------------------------------------------------------- photo


def test_the_photo_goes_to_the_upload_queue_and_the_manifest_follows_the_finding(setup: ApiSetup) -> None:
    setup.anonymized()
    event = setup.event(thumbnail=thumbnail_of())
    setup.events(event)
    assert setup.photo() == {"eventId": "evt-1", "result": "accepted", "findingId": finding_id("P-11", "evt-1")}
    finding, manifest = _valid(setup.poll())
    assert (finding.kind, manifest.kind) == ("finding", "evidence")
    digest = hashlib.sha256(FAKE_JPEG).hexdigest()
    assert manifest.data == {
        "findingId": finding_id("P-11", "evt-1"),
        "pointId": "P-11",
        "cameraId": CAMERA,
        "files": [{"kind": "thumbnail", "sha256": digest, "bytes": len(FAKE_JPEG),
                   "capturedAt": event["capturedAt"], "capturedUntil": event["capturedAt"]}],
    }  # fmt: skip
    # The manifest repeats the descriptor of the finding, and the bytes that leave are those bytes.
    assert finding.data["evidence"]["thumbnail"] == {"sha256": digest, "bytes": len(FAKE_JPEG)}
    assert setup.uploader is not None and setup.uploader.pending == 1
    setup.uploader.run_due()
    assert setup.sender.bodies == [FAKE_JPEG]
    assert setup.sender.paths == [f"/api/edge/v1/evidence/{finding_id('P-11', 'evt-1')}/thumbnail"]
    # A repeat of the photo is a duplicate: no second upload and no second manifest.
    assert setup.photo()["result"] == "duplicate"
    assert setup.poll() == [] and setup.uploader.pending == 0


def _photo_refused(setup: ApiSetup) -> None:
    """The photo is refused before it is read (`check_thumbnail`) and again with the photo in hand
    (`put_thumbnail`), and nothing of it is kept."""
    for attempt in (lambda: setup.source.check_thumbnail("evt-1", len(FAKE_JPEG)),
                    lambda: setup.source.put_thumbnail("evt-1", FAKE_JPEG)):  # fmt: skip
        with pytest.raises(ApiError) as caught:
            attempt()
        assert _refused(caught) == (409, "anonymization_not_active", [])
    assert setup.uploader is not None and setup.uploader.pending == 0
    assert list((setup.tmp / "uploads" / "files").iterdir()) == []


@pytest.mark.parametrize("state", ["none", "inactive", "offline", "stale", "other_camera", "report_after_capture"])
def test_an_event_announced_without_active_anonymization_never_gets_its_photo(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, state: str
) -> None:
    setup = ApiSetup(tmp_path, _two_camera_inventory(inventory), log)
    if state in ("inactive", "offline"):
        setup.cameras(setup.report(anonymization="inactive", online=state == "inactive"))
        setup.advance(5)
    elif state == "stale":
        setup.cameras()
        setup.advance(api_source.CAMERA_STALE_SEC + 1)
    elif state == "other_camera":
        setup.cameras(setup.report(cameraId=SECOND_CAMERA))
        setup.advance(5)
    elif state == "report_after_capture":
        setup.advance(5)
        setup.cameras()  # active now, but the event below was captured 2 s ago
    setup.poll()
    # The event is accepted: the finding matters. It announces no photo, so the cloud waits for no file.
    assert [result["result"] for result in setup.events(setup.event(thumbnail=thumbnail_of()))] == ["accepted"]
    (finding,) = _valid([message for message in setup.poll() if message.kind == "finding"])
    assert finding.data["evidence"] == {"thumbnail": None, "clip": None}
    _photo_refused(setup)
    # A report that says `active` after the event does not open the door: now, later, or after many reports.
    for _ in range(4):
        setup.cameras()
        _photo_refused(setup)
        setup.advance(10)
    assert "evidence" not in _kinds(setup.poll())
    # The `closed` update does not announce the photo either, and it cannot renew the proof.
    setup.events(setup.event(status="closed", thumbnail=thumbnail_of()))
    assert [message.data["evidence"]["thumbnail"] for message in setup.poll() if message.kind == "finding"] == [None]
    _photo_refused(setup)
    # An event captured now, with the reports active without a break since before it, gets its photo.
    setup.events(setup.event("evt-ok", thumbnail=thumbnail_of()))
    assert setup.photo("evt-ok")["result"] == "accepted"


@pytest.mark.parametrize("cut", ["inactive", "silence", "refused_inactive", "restart"])
def test_a_break_between_the_event_and_its_photo_refuses_the_photo(setup: ApiSetup, cut: str) -> None:
    setup.anonymized()
    setup.events(setup.event(thumbnail=thumbnail_of()))
    (finding,) = _valid(setup.poll())
    assert finding.data["evidence"]["thumbnail"] == thumbnail_of()  # the proof was complete: the photo is announced
    setup.poll()  # the record of the event is saved
    if cut == "inactive":
        setup.cameras(setup.report(anonymization="inactive"))
    elif cut == "silence":
        setup.advance(api_source.CAMERA_STALE_SEC + 1)  # no report for too long
    elif cut == "refused_inactive":
        # A request the edge refuses still closes the door: its `inactive` counts.
        with pytest.raises(ApiError, match="time_out_of_range"):
            setup.cameras(setup.report(anonymization="inactive", observedAt=setup.iso(-7200)))
    elif cut == "restart":
        setup.new_source()
    _photo_refused(setup)
    for _ in range(3):  # the reports are active again: the break stays
        setup.cameras()
        _photo_refused(setup)
        setup.advance(10)
    assert "evidence" not in _kinds(setup.poll())


def test_reports_without_a_break_keep_the_proof_for_a_late_photo(setup: ApiSetup) -> None:
    setup.anonymized()
    setup.events(setup.event(thumbnail=thumbnail_of()))
    for _ in range(12):  # 2 min of reports every 10 s, online or degraded: none breaks the proof
        setup.advance(10)
        setup.cameras(setup.report(reason="low_fps"))
    setup.advance(api_source.CAMERA_STALE_SEC)  # the last report is still valid, at its limit
    assert setup.photo()["result"] == "accepted"


def test_a_capture_time_ahead_of_the_clock_gets_no_proof_at_the_close_either(setup: ApiSetup) -> None:
    # The camera is not anonymized. The event comes without a photo, with a capture time ahead of the clock.
    setup.cameras(setup.report(anonymization="inactive"))
    captured = setup.iso(20)
    setup.events(setup.event(capturedAt=captured))
    setup.advance(5)
    setup.cameras()  # the anonymization starts after the event arrived, but "before" its capture time
    setup.advance(20)  # the capture time is in the past now, and the report is still fresh
    closed = setup.event(capturedAt=captured, status="closed", closedAt=setup.iso(), thumbnail=thumbnail_of())
    assert [result["result"] for result in setup.events(closed)] == ["closed"]
    findings = [message for message in setup.poll() if message.kind == "finding"]
    assert [finding.data["evidence"]["thumbnail"] for finding in findings] == [None, None]
    with pytest.raises(ApiError, match="anonymization_not_active"):
        setup.photo()


def test_a_step_of_the_wall_clock_breaks_every_proof(setup: ApiSetup) -> None:
    setup.advance(100)
    captured = setup.iso()  # the capture: the camera has not reported its anonymization yet
    setup.advance(10)
    setup.cameras()
    setup.poll()
    # The wall clock goes back 20 s; 11 s later the event arrives, with its true capture time. Without the check the
    # capture looks 1 s old, 10 s after the first `active` report.
    setup.clock.now -= 20
    setup.advance(11)
    setup.events(setup.event(capturedAt=captured, thumbnail=thumbnail_of()))
    (finding,) = [message for message in setup.poll() if message.kind == "finding"]
    assert finding.data["evidence"]["thumbnail"] is None
    with pytest.raises(ApiError, match="anonymization_not_active"):
        setup.photo()
    # A new streak starts with the next report, on the new clock.
    setup.anonymized()
    setup.events(setup.event("evt-2", thumbnail=thumbnail_of()))
    assert setup.photo("evt-2")["result"] == "accepted"
    # A step forward breaks the proof too: the event that had it loses its photo.
    setup.events(setup.event("evt-3", thumbnail=thumbnail_of(b"other photo")))
    setup.clock.now += 20
    setup.cameras()
    with pytest.raises(ApiError, match="anonymization_not_active"):
        setup.photo("evt-3", b"other photo")


def test_a_new_streak_never_fits_an_older_proof(setup: ApiSetup) -> None:
    setup.anonymized()
    setup.events(setup.event(thumbnail=thumbnail_of()))
    setup.cameras(setup.report(anonymization="inactive"))
    # An `active` report whose handler read the clocks before the event was accepted, and got the lock last: its
    # streak starts "before" the capture, but it is a new streak.
    setup.advance(-4)
    setup.cameras()
    setup.advance(4)
    with pytest.raises(ApiError, match="anonymization_not_active"):
        setup.photo()


def test_the_proof_starts_before_the_capture_time_not_before_the_request(setup: ApiSetup) -> None:
    setup.advance(100)
    setup.cameras()
    setup.advance(20)
    # Captured 30 s ago, 10 s before the first `active` report: no proof, although the camera is active now.
    setup.events(setup.event("evt-old", capturedAt=setup.iso(-30), thumbnail=thumbnail_of()))
    # Captured 15 s ago, 5 s after that report: the proof is complete.
    setup.events(setup.event("evt-new", capturedAt=setup.iso(-15), thumbnail=thumbnail_of()))
    # A capture time a little after the clock of the edge counts as now.
    setup.events(setup.event("evt-ahead", capturedAt=setup.iso(api_source.PROOF_FUTURE_SEC), thumbnail=thumbnail_of()))
    # One further ahead gets no proof: after a step back of the wall clock, the capture may be older than the first
    # `active` report (here the clock would have gone back 200 s, and the capture would be 180 s older than it).
    setup.events(setup.event("evt-future", capturedAt=setup.iso(200), thumbnail=thumbnail_of()))
    findings = {m.data["findingId"]: m.data["evidence"]["thumbnail"] for m in setup.poll() if m.kind == "finding"}
    assert findings == {
        finding_id("P-11", "evt-old"): None,
        finding_id("P-11", "evt-new"): thumbnail_of(),
        finding_id("P-11", "evt-ahead"): thumbnail_of(),
        finding_id("P-11", "evt-future"): None,
    }
    for refused in ("evt-old", "evt-future"):
        with pytest.raises(ApiError, match="anonymization_not_active"):
            setup.photo(refused)
    assert setup.photo("evt-new")["result"] == "accepted"
    assert setup.photo("evt-ahead")["result"] == "accepted"


@pytest.mark.parametrize("age", [31.0, 600.0, 3500.0])
def test_a_report_is_as_old_as_its_observation_not_as_its_arrival(setup: ApiSetup, age: float) -> None:
    setup.advance(4000)
    # A report that waited in the sender (a retry queue): it says `active`, but about a time that is too old.
    setup.cameras(setup.report(observedAt=setup.iso(-age)))
    assert setup.source.cameras() == [CameraStatus(CAMERA, False)]
    assert setup.source.get_status()["cameras"][0] == {"cameraId": CAMERA, "online": False, "anonymization": "unknown"}
    setup.advance(5)
    setup.events(setup.event(thumbnail=thumbnail_of()))
    assert [m.data["evidence"]["thumbnail"] for m in setup.poll() if m.kind == "finding"] == [None]
    _photo_refused(setup)


def test_an_old_report_does_not_open_the_door_after_an_inactive_one(setup: ApiSetup) -> None:
    setup.anonymized()
    setup.cameras(setup.report(anonymization="inactive"))
    setup.advance(1)
    setup.cameras(setup.report(observedAt=setup.iso(-600)))  # `active`, observed before the `inactive` one
    setup.advance(5)
    setup.events(setup.event(thumbnail=thumbnail_of()))
    _photo_refused(setup)


def test_a_report_a_few_seconds_old_keeps_the_proof(setup: ApiSetup) -> None:
    setup.cameras(setup.report(observedAt=setup.iso(-3)))
    setup.advance(5)
    setup.events(setup.event(thumbnail=thumbnail_of()))
    for _ in range(4):
        setup.advance(20)
        setup.cameras(setup.report(observedAt=setup.iso(-3)))
    assert setup.photo()["result"] == "accepted"
    # The age counts for the next report too: 28 s after one that was 3 s old is a break.
    setup.events(setup.event("evt-2", thumbnail=thumbnail_of()))
    setup.advance(28)
    setup.cameras()
    with pytest.raises(ApiError, match="anonymization_not_active"):
        setup.photo("evt-2")


def test_a_bucket_never_counts_the_same_seconds_twice() -> None:
    bucket = api_source._Bucket(rate=1.0, burst=100.0, refilled=0.0)
    bucket.tokens = 0.0
    # 2 requests read the clock in one order and take the lock in the other, 50 times in 10 s.
    for step in range(50):
        later, earlier = (step + 1) * 0.2, (step + 0.5) * 0.2
        bucket.refill(later)
        bucket.refill(earlier)
    assert bucket.tokens == pytest.approx(10.0)
    assert bucket.refilled == pytest.approx(10.0)


def test_an_inactive_report_after_an_active_one_closes_the_door_again(setup: ApiSetup) -> None:
    setup.anonymized()
    setup.events(setup.event(thumbnail=thumbnail_of()))
    setup.cameras(setup.report(anonymization="inactive"))
    with pytest.raises(ApiError, match="anonymization_not_active"):
        setup.photo()


def test_a_photo_that_does_not_match_its_announcement_is_refused(setup: ApiSetup) -> None:
    setup.anonymized()
    setup.events(setup.event(thumbnail=thumbnail_of()), setup.event("evt-none"))
    other = FAKE_JPEG[:-1] + b"\x00"
    with pytest.raises(ApiError) as caught:
        setup.photo(content=other)
    assert _refused(caught) == (422, "hash_mismatch", [Issue("/sha256", "hash_mismatch")])
    with pytest.raises(ApiError) as caught:
        setup.photo(content=FAKE_JPEG + b"\x00")
    assert _refused(caught) == (422, "hash_mismatch", [Issue("/bytes", "hash_mismatch")])
    with pytest.raises(ApiError) as caught:
        setup.photo("evt-none")
    assert _refused(caught) == (409, "thumbnail_not_declared", [])
    with pytest.raises(ApiError) as caught:
        setup.photo("evt-unknown")
    assert _refused(caught) == (404, "event_not_found", [])
    assert setup.uploader is not None and setup.uploader.pending == 0
    assert "evidence" not in _kinds(setup.poll())


def test_a_full_upload_queue_refuses_the_photo(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> None:
    setup = ApiSetup(tmp_path, inventory, log, max_jobs=1)
    setup.anonymized()
    setup.events(setup.event(thumbnail=thumbnail_of()), setup.event("evt-2", thumbnail=thumbnail_of()))
    assert setup.photo()["result"] == "accepted"
    with pytest.raises(ApiError) as caught:
        setup.photo("evt-2")
    assert _refused(caught) == (429, "upload_queue_full", [])
    assert caught.value.headers == {"Retry-After": "1"}
    assert _kinds(setup.poll()).count("evidence") == 1
    # When the queue has room again, the sender repeats the photo.
    assert setup.uploader is not None
    setup.uploader.run_due()
    assert setup.photo("evt-2")["result"] == "accepted"


# ---------------------------------------------------------------- restart


def test_a_restart_keeps_the_events(setup: ApiSetup) -> None:
    setup.anonymized()
    opened = setup.event(thumbnail=thumbnail_of())
    setup.events(opened, setup.event("evt-2", status="closed"), setup.event("evt-3", thumbnail=thumbnail_of()))
    assert setup.photo("evt-3")["result"] == "accepted"
    setup.poll()
    setup.poll()  # the agent queued the messages: the records are saved now
    saved = (setup.tmp / "api" / "events.json").read_bytes()
    assert (setup.tmp / "api" / "events.json").stat().st_mode & 0o777 == 0o600
    assert b"proof" not in saved  # the proof of the anonymization lives in memory only
    setup.source.stop()
    setup.new_source()
    assert [result["result"] for result in setup.events(opened, setup.event("evt-2", status="closed"))] == [
        "duplicate", "duplicate"]  # fmt: skip
    assert setup.poll() == []
    # A late photo still finds its event, but the restart broke the proof: new reports do not give it back.
    with pytest.raises(ApiError, match="anonymization_not_active"):
        setup.photo()
    setup.anonymized()
    with pytest.raises(ApiError, match="anonymization_not_active"):
        setup.photo()
    # A photo that was already in the upload queue is still a duplicate.
    assert setup.photo("evt-3")["result"] == "duplicate"
    # The `closed` update of the open event passes too. It announces no photo: the edge will not accept one.
    assert [result["result"] for result in setup.events(setup.event(status="closed"))] == ["closed"]
    (closing,) = _valid(setup.poll())
    assert (closing.kind, closing.data["status"], closing.data["evidence"]["thumbnail"]) == ("finding", "closed", None)
    setup.source.stop()  # `stop` saves what the last poll handed over
    assert (setup.tmp / "api" / "events.json").read_bytes() != saved
    setup.new_source()
    assert [result["result"] for result in setup.events(setup.event(status="closed"))] == ["duplicate"]


def test_a_crash_before_the_outbox_accepts_the_event_again(setup: ApiSetup) -> None:
    event = setup.event()
    setup.events(event)
    first = setup.poll()  # handed to the agent; the process dies before the next poll saves the record
    setup.new_source()
    assert [result["result"] for result in setup.events(event)] == ["accepted"]
    again = setup.poll()
    assert again[0].data["findingId"] == first[0].data["findingId"]


def test_a_photo_queued_before_a_crash_gets_its_manifest_at_the_next_start(setup: ApiSetup) -> None:
    setup.anonymized()
    setup.events(setup.event(thumbnail=thumbnail_of()))
    setup.poll()
    setup.poll()
    assert setup.photo()["result"] == "accepted"  # the file and its job are on disk; the manifest is not sent yet
    setup.new_source()
    (manifest,) = _valid(setup.poll())
    assert manifest.kind == "evidence" and manifest.data["files"][0]["sha256"] == thumbnail_of()["sha256"]
    assert setup.photo()["result"] == "duplicate"
    setup.poll()
    setup.new_source()
    assert setup.poll() == []  # saved as sent: no third manifest


def test_a_corrupt_events_file_starts_empty(setup: ApiSetup, log_stream: io.StringIO) -> None:
    setup.events(setup.event())
    setup.poll()
    setup.poll()
    path = setup.tmp / "api" / "events.json"
    path.write_text("{nope", encoding="utf-8")
    setup.new_source()
    assert '"msg":"api events unreadable: starting empty"' in log_stream.getvalue()
    assert [result["result"] for result in setup.events(setup.event())] == ["accepted"]


def test_bad_records_of_the_events_file_are_skipped(setup: ApiSetup, log_stream: io.StringIO) -> None:
    setup.events(setup.event(thumbnail=thumbnail_of()))
    setup.poll()
    setup.poll()
    path = setup.tmp / "api" / "events.json"
    content = json.loads(path.read_text(encoding="utf-8"))
    (good,) = content["events"]
    content["events"] += [
        {**good, "id": "../../x"},
        {**good, "id": "evt-a", "camera": "P-11-PTZ-9"},
        {**good, "id": "evt-b", "camera": ["P-11-PAN-1"]},
        {**good, "id": "evt-c", "type": {"x": 1}},
        {**good, "id": "evt-d", "status": "done"},
        {**good, "id": "evt-e", "sha256": "zz"},
        {**good, "id": "evt-f", "bytes": True},
        {**good, "id": "evt-g", "sha256": None, "bytes": None, "photo": True},
        {**good, "id": "evt-h", "capturedAt": "yesterday"},
        {**good, "id": "evt-i", "extra": 1},
        "evt-j",
    ]
    path.write_text(json.dumps(content), encoding="utf-8")
    setup.new_source()
    assert '"msg":"api events refused at load","count":11' in log_stream.getvalue()
    assert [result["result"] for result in setup.events(setup.event(thumbnail=thumbnail_of()))] == ["duplicate"]
    assert [result["result"] for result in setup.events(setup.event("evt-a"))] == ["accepted"]
    assert "../../x" not in log_stream.getvalue()


def test_the_event_records_have_a_bound(setup: ApiSetup, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(api_source, "MAX_EVENTS", 3)
    setup.events(*[setup.event(f"evt-{index}") for index in range(5)])
    setup.poll()
    setup.poll()
    saved = json.loads((setup.tmp / "api" / "events.json").read_text(encoding="utf-8"))
    assert [record["id"] for record in saved["events"]] == ["evt-2", "evt-3", "evt-4"]
    # The oldest ids were forgotten: they are new again. The newest are still known.
    results = setup.events(setup.event("evt-4"), setup.event("evt-0"))
    assert [result["result"] for result in results] == ["duplicate", "accepted"]


# ---------------------------------------------------------------- queue


def test_a_full_queue_refuses_the_request_and_applies_nothing(setup: ApiSetup, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(api_source, "MAX_QUEUE", 2)
    setup.anonymized()
    degraded = setup.report(reason="low_fps")
    setup.events(setup.event("evt-1"), setup.event("evt-2", thumbnail=thumbnail_of()))
    for attempt in (lambda: setup.events(setup.event("evt-3")), lambda: setup.cameras(degraded),
                    lambda: setup.frames(setup.frame([]))):  # fmt: skip
        with pytest.raises(ApiError) as caught:
            attempt()
        assert (caught.value.status, caught.value.code, caught.value.headers) == (
            429, "queue_full", {"Retry-After": "1"})  # fmt: skip
    assert _kinds(setup.poll()) == ["finding", "finding"]
    # The agent took the queue: the same requests pass, and the refused event and camera change are new.
    assert [result["result"] for result in setup.events(setup.event("evt-3"))] == ["accepted"]
    setup.cameras(degraded)
    assert _kinds(setup.poll()) == ["finding", "health"]
    setup.events(setup.event("evt-4"), setup.event("evt-5"))
    with pytest.raises(ApiError, match="queue_full"):
        setup.photo("evt-2")
    assert setup.uploader is not None and setup.uploader.pending == 0


def test_messages_of_the_source_over_the_queue_bound_are_dropped_and_counted(
    setup: ApiSetup, monkeypatch: pytest.MonkeyPatch, log_stream: io.StringIO
) -> None:
    monkeypatch.setattr(api_source, "MAX_QUEUE", 1)
    monkeypatch.setattr(api_source, "QUEUE_MARGIN", 0)
    setup.advance(55)  # the first period starts
    setup.frames(setup.frame([person(track=1)]))
    setup.advance(60)
    setup.events(setup.event())  # fills the queue
    setup.source._feed_frame(CAMERA, setup.clock.now, [], [])  # closes the period: its message has no room
    assert setup.source.dropped == 1
    assert '"msg":"api queue full: message dropped","kind":"obs","dropped":1' in log_stream.getvalue()
    # The poll itself adds the `video_loss` of a camera that never reported.
    assert _kinds(setup.poll()) == ["finding", "health"]


def test_after_stop_every_change_is_refused(setup: ApiSetup) -> None:
    setup.events(setup.event())
    setup.poll()
    setup.source.stop()
    for attempt in (lambda: setup.events(setup.event("evt-2")), setup.cameras, setup.photo,
                    lambda: setup.frames(setup.frame([]))):  # fmt: skip
        with pytest.raises(ApiError) as caught:
            attempt()
        assert _refused(caught) == (503, "stopping", [])
    assert json.loads((setup.tmp / "api" / "events.json").read_text(encoding="utf-8"))["events"][0]["id"] == "evt-1"


# ---------------------------------------------------------------- limits on what reaches the outbox


def test_new_events_of_a_camera_have_a_rate_limit(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> None:
    setup = ApiSetup(tmp_path, _two_camera_inventory(inventory), log)
    # A full request of new events of one camera passes.
    burst = [setup.event(f"evt-{index}") for index in range(20)]
    assert [result["result"] for result in setup.events(*burst)] == ["accepted"] * 20
    with pytest.raises(ApiError) as caught:
        setup.events(setup.event("evt-20"))
    assert (caught.value.status, caught.value.code, caught.value.headers) == (429, "rate_limited", {"Retry-After": "1"})
    # A request over the limit is refused as a whole, also its update of a known event.
    with pytest.raises(ApiError) as caught:
        setup.events(setup.event("evt-0", status="closed"), setup.event("evt-21"), setup.event("evt-22"))
    assert (caught.value.code, caught.value.headers) == ("rate_limited", {"Retry-After": "2"})
    # The `closed` update of a known event and a repeat are free.
    results = setup.events(setup.event("evt-0", status="closed"), setup.event("evt-1"))
    assert [result["result"] for result in results] == ["closed", "duplicate"]
    # Every camera has its own limit.
    assert setup.events(setup.event("evt-other", cameraId=SECOND_CAMERA))[0]["result"] == "accepted"
    assert len([message for message in setup.poll() if message.kind == "finding"]) == 22
    # 1 new event per second after the burst. The events refused before are still new.
    setup.advance(1)
    assert setup.events(setup.event("evt-20", capturedAt=setup.iso(-1)))[0]["result"] == "accepted"
    with pytest.raises(ApiError, match="rate_limited"):
        setup.events(setup.event("evt-21", capturedAt=setup.iso(-1)))
    setup.advance(2.5)
    recent = [setup.event(f"evt-{index}", capturedAt=setup.iso(-1)) for index in (21, 22, 23)]
    assert [result["result"] for result in setup.events(*recent[:2])] == ["accepted", "accepted"]
    with pytest.raises(ApiError, match="rate_limited"):
        setup.events(recent[2])
    assert len(setup.poll()) == 3
    # After a long pause the burst is back, and it is not larger than before.
    setup.advance(3600)
    late = [setup.event(f"late-{index}", capturedAt=setup.iso(-1)) for index in range(21)]
    assert [result["result"] for result in setup.events(*late[:20])] == ["accepted"] * 20
    with pytest.raises(ApiError, match="rate_limited"):
        setup.events(late[20])


def test_new_events_wait_while_the_outbox_is_nearly_full(
    tmp_path: Path, inventory: dict[str, Any], log: Logger
) -> None:
    from hss_edge.outbox import DEFAULT_MAX_ITEMS

    assert api_source.MAX_OUTBOX_BACKLOG < DEFAULT_MAX_ITEMS
    pending = [0]
    setup = ApiSetup(tmp_path, inventory, log, backlog=lambda: pending[0])
    setup.events(setup.event("evt-1"))
    pending[0] = api_source.MAX_OUTBOX_BACKLOG
    with pytest.raises(ApiError) as caught:
        setup.events(setup.event("evt-2"))
    assert (caught.value.status, caught.value.code, caught.value.headers) == (429, "queue_full", {"Retry-After": "5"})
    # Updates of known events pass: the sender can close what is open.
    results = setup.events(setup.event("evt-1"), setup.event("evt-1", status="closed"))
    assert [result["result"] for result in results] == ["duplicate", "closed"]
    # What waits in the source counts too: 2 findings wait here.
    pending[0] = api_source.MAX_OUTBOX_BACKLOG - 3
    assert setup.events(setup.event("evt-2"))[0]["result"] == "accepted"
    with pytest.raises(ApiError, match="queue_full"):
        setup.events(setup.event("evt-3"))
    # The refusal took no token of the rate limit and kept no record: the event is new when the outbox drains.
    pending[0] = 0
    assert [r["result"] for r in setup.events(*[setup.event(f"evt-{index}") for index in range(3, 21)])] == [
        "accepted"
    ] * 18
    # Further up the updates wait too: the rest of the outbox stays free for the other classes of message.
    assert api_source.MAX_OUTBOX_BACKLOG < api_source.MAX_CLOSE_BACKLOG < DEFAULT_MAX_ITEMS
    setup.poll()
    setup.advance(5)
    setup.events(setup.event("evt-open"))
    setup.poll()
    pending[0] = api_source.MAX_CLOSE_BACKLOG
    with pytest.raises(ApiError) as caught:
        setup.events(setup.event("evt-open", status="closed"))
    assert (caught.value.status, caught.value.code, caught.value.headers) == (429, "queue_full", {"Retry-After": "5"})
    assert setup.events(setup.event("evt-open"))[0]["result"] == "duplicate"  # a repeat adds nothing: it passes
    pending[0] = api_source.MAX_CLOSE_BACKLOG - 1
    assert setup.events(setup.event("evt-open", status="closed"))[0]["result"] == "closed"
    # Without the callable the source does not look at the outbox.
    assert ApiSetup(tmp_path / "other", inventory, log).events(setup.event("evt-x"))[0]["result"] == "accepted"


def test_state_changes_of_a_camera_have_a_rate_limit(setup: ApiSetup, log_stream: io.StringIO) -> None:
    reasons = [None, "low_fps"]
    for index in range(10):  # 10 changes at once pass
        setup.cameras(setup.report(reason=reasons[index % 2]))
    with pytest.raises(ApiError) as caught:
        setup.cameras(setup.report(reason=None))
    assert (caught.value.status, caught.value.code, caught.value.headers) == (429, "rate_limited", {"Retry-After": "5"})
    assert [message.data["status"] for message in _valid(setup.poll())] == ["ok", "degraded"] * 5
    # A report without a change is free: the sender keeps its camera fresh.
    setup.cameras(setup.report(reason="low_fps"))
    assert setup.poll() == []
    # A change of the anonymization is a change too. It is refused, but `inactive` closes the door at once.
    assert setup.source.get_status()["cameras"][0]["anonymization"] == "active"
    with pytest.raises(ApiError, match="rate_limited"):
        setup.cameras(setup.report(reason="low_fps", anonymization="inactive"))
    assert setup.source.get_status()["cameras"][0]["anonymization"] == "inactive"
    with pytest.raises(ApiError, match="rate_limited"):
        setup.cameras(setup.report(reason="low_fps"))  # back to `active`: one more change, refused
    assert setup.source.get_status()["cameras"][0]["anonymization"] == "inactive"
    # 1 change every 5 s after the burst.
    setup.advance(api_source.CAMERA_CHANGE_SEC)
    setup.cameras(setup.report(reason=None))
    with pytest.raises(ApiError, match="rate_limited"):
        setup.cameras(setup.report(reason="tamper", online=False))
    assert [message.data["status"] for message in setup.poll()] == ["ok"]
    assert setup.source.cameras() == [CameraStatus(CAMERA, True)]
    # The log has one line per change that was applied, not per request.
    lines = [json.loads(line)["msg"] for line in log_stream.getvalue().splitlines()]
    assert lines.count("api camera state") == 11
    assert lines.count("api camera anonymization") == 3  # active, inactive (the refused request), active


def test_the_limit_of_changes_is_per_camera(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> None:
    setup = ApiSetup(tmp_path, _two_camera_inventory(inventory), log)
    reasons = [None, "low_fps"]
    for index in range(10):
        setup.cameras(setup.report(reason=reasons[index % 2]))
    # One camera over its limit refuses the whole request: the other camera keeps its state and its tokens.
    with pytest.raises(ApiError, match="rate_limited"):
        setup.cameras(setup.report(reason=None), setup.report(cameraId=SECOND_CAMERA))
    assert setup.source.cameras() == [CameraStatus(CAMERA, True), CameraStatus(SECOND_CAMERA, False)]
    for index in range(10):
        setup.cameras(setup.report(cameraId=SECOND_CAMERA, reason=reasons[index % 2]))
    assert len(setup.poll()) == 20


# ---------------------------------------------------------------- cameras


def test_cameras_are_offline_until_a_report_says_online(setup: ApiSetup) -> None:
    assert setup.source.cameras() == [CameraStatus(CAMERA, False)]
    assert setup.source.get_status()["cameras"] == [{"cameraId": CAMERA, "online": False, "anonymization": "unknown"}]
    assert setup.poll() == []
    setup.cameras()
    assert setup.source.cameras() == [CameraStatus(CAMERA, True)]
    assert setup.source.get_status()["cameras"] == [{"cameraId": CAMERA, "online": True, "anonymization": "active"}]
    (health,) = _valid(setup.poll())
    assert health.data == {"component": "camera", "cameraId": CAMERA, "status": "ok", "reason": None,
                           "observedAt": setup.iso()}  # fmt: skip


def test_a_health_message_for_every_change_only(setup: ApiSetup) -> None:
    steps: list[tuple[dict[str, Any], tuple[str, str | None] | None, bool]] = [
        ({}, ("ok", None), True),
        ({}, None, True),
        ({"anonymization": "inactive"}, None, True),
        ({"reason": "image_too_dark"}, ("degraded", "image_too_dark"), True),
        ({"reason": "low_fps"}, ("degraded", "low_fps"), True),
        ({"online": False, "reason": "tamper"}, ("down", "tamper"), False),
        ({"online": False}, ("down", "video_loss"), False),
        ({"online": False, "reason": "video_loss"}, None, False),
        ({}, ("ok", None), True),
    ]
    for changes, expected, online in steps:
        setup.advance(5)
        setup.cameras(setup.report(**changes))
        messages = _valid(setup.poll())
        assert [(m.data["status"], m.data["reason"]) for m in messages] == ([] if expected is None else [expected])
        assert setup.source.cameras() == [CameraStatus(CAMERA, online)]


def test_a_silent_sender_leaves_the_cameras_offline_with_video_loss(setup: ApiSetup, log_stream: io.StringIO) -> None:
    setup.cameras()
    setup.poll()
    setup.advance(api_source.CAMERA_STALE_SEC)
    assert setup.source.cameras() == [CameraStatus(CAMERA, True)] and setup.poll() == []
    setup.advance(1)
    assert setup.source.cameras() == [CameraStatus(CAMERA, False)]
    assert setup.source.get_status()["cameras"][0] == {"cameraId": CAMERA, "online": False, "anonymization": "unknown"}
    (health,) = _valid(setup.poll())
    assert (health.data["status"], health.data["reason"], health.data["observedAt"]) == (
        "down",
        "video_loss",
        setup.iso(),
    )
    assert '"msg":"api camera silent"' in log_stream.getvalue()
    setup.advance(60)
    assert setup.poll() == []  # once
    setup.cameras()
    assert [m.data["status"] for m in setup.poll()] == ["ok"]


def test_a_sender_that_never_reports_gives_video_loss_after_the_grace(setup: ApiSetup) -> None:
    setup.advance(api_source.CAMERA_STALE_SEC)
    assert setup.poll() == []
    setup.advance(1)
    assert [(m.kind, m.data["status"], m.data["reason"]) for m in _valid(setup.poll())] == [
        ("health", "down", "video_loss")
    ]


def test_camera_reports_are_checked(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> None:
    setup = ApiSetup(tmp_path, _two_camera_inventory(inventory), log)
    bad = [
        ([setup.report(cameraId="P-11-PTZ-1")], Issue("/cameras/0/cameraId", "unknown_camera")),
        ([setup.report(), setup.report(online=False)], Issue("/cameras/1/cameraId", "duplicate_camera")),
        ([setup.report(observedAt=setup.iso(-3601))], Issue("/cameras/0/observedAt", "time_out_of_range")),
        ([setup.report(), setup.report(cameraId=SECOND_CAMERA, observedAt=setup.iso(301))],
         Issue("/cameras/1/observedAt", "time_out_of_range")),
    ]  # fmt: skip
    for reports, issue in bad:
        with pytest.raises(ApiError) as caught:
            setup.cameras(*reports)
        assert _refused(caught) == (422, issue.code, [issue])
    assert setup.source.cameras() == [CameraStatus(CAMERA, False), CameraStatus(SECOND_CAMERA, False)]
    setup.cameras(setup.report(), setup.report(cameraId=SECOND_CAMERA, online=False, reason="tamper"))
    assert setup.source.cameras() == [CameraStatus(CAMERA, True), CameraStatus(SECOND_CAMERA, False)]
    assert [(m.data["cameraId"], m.data["status"]) for m in _valid(setup.poll())] == [
        (CAMERA, "ok"), (SECOND_CAMERA, "down")]  # fmt: skip


# ---------------------------------------------------------------- frames and observations


def _run_period(setup: ApiSetup, people: list[dict[str, Any]], seconds: range) -> None:
    """One frame per second of the period that starts at START + 60 (the first full period)."""
    for second in seconds:
        setup.clock.now = START + 60 + second
        setup.monotonic.now = 2000.0 + second
        setup.frames(setup.frame(people))


def test_frames_become_observations_of_the_period(setup: ApiSetup) -> None:
    people = [
        person(track=1),
        person(300, 200, track=2, helmet="no"),
        person(500, 200, track=3, helmet="unknown", vest="unknown"),
        person(700, 200),  # no track: it cannot be told apart between frames
    ]
    setup.frames(setup.frame(people))  # before the first full period: not counted
    _run_period(setup, people, range(60))
    assert "obs" not in _kinds(setup.poll())
    _run_period(setup, people[:1], range(60, 61))  # the first frame after the end closes the period
    (observations,) = _valid([m for m in setup.poll() if m.kind == "obs"])
    # The whole message: no `occupancy` (ADR 0034). The movement of the source `api` stays at the edge (ADR 0036).
    assert observations.data == {
        "pointId": "P-11",
        "zoneId": ZONE,
        "periodStart": epoch_to_iso(START + 60),
        "periodEnd": epoch_to_iso(START + 120),
        "condition": "normal",
        "observations": 3,
        "compliant": 1,
        "noHelmet": 1,
        "noVest": 0,
        "dataGap": False,
    }
    assert observations.time == epoch_to_iso(START + 120)


def test_frames_that_stop_close_the_period_with_a_gap(setup: ApiSetup) -> None:
    _run_period(setup, [person(track=1)], range(20))
    setup.clock.now = START + 120 + api_source.CLOSE_GRACE_SEC - 1
    assert "obs" not in _kinds(setup.poll())
    setup.clock.now = START + 120 + api_source.CLOSE_GRACE_SEC
    (observations,) = _valid([m for m in setup.poll() if m.kind == "obs"])
    assert (observations.data["periodStart"], observations.data["observations"], observations.data["dataGap"]) == (
        epoch_to_iso(START + 60), 1, True)  # fmt: skip


def test_no_frame_at_all_gives_an_empty_period_with_a_gap(setup: ApiSetup) -> None:
    setup.clock.now = START + 120 + api_source.CLOSE_GRACE_SEC
    (observations,) = _valid([m for m in setup.poll() if m.kind == "obs"])
    assert (observations.data["observations"], observations.data["dataGap"]) == (0, True)


@pytest.mark.parametrize(
    ("seconds", "gap"),
    [
        (list(range(60)), False),
        ([*range(0, 60, 10), 59], False),  # a frame every 10 s is enough
        ([*range(25), *range(36, 60)], True),  # 11 s without a frame in the middle
        (list(range(11, 60)), True),  # the period starts without frames
        (list(range(49)), True),  # the period ends without frames
    ],
)
def test_a_hole_in_the_frames_marks_the_period(setup: ApiSetup, seconds: list[int], gap: bool) -> None:
    for second in seconds:
        _run_period(setup, [person(track=1)], range(second, second + 1))
    _run_period(setup, [], range(60, 61))
    (observations,) = _valid([m for m in setup.poll() if m.kind == "obs"])
    assert (observations.data["observations"], observations.data["dataGap"]) == (1, gap)


def test_a_zone_is_reported_by_one_camera_only(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> None:
    setup = ApiSetup(tmp_path, _two_camera_inventory(inventory), log)
    for second in range(61):
        setup.clock.now = START + 60 + second
        setup.monotonic.now = 2000.0 + second
        setup.frames(
            setup.frame([person(track=1)]), setup.frame([person(track=2), person(track=3)], cameraId=SECOND_CAMERA)
        )
    observations = [m.data for m in _valid(setup.poll()) if m.kind == "obs"]
    # The cloud keeps one message per zone and period: the zone belongs to the first camera it lists.
    assert [(o["zoneId"], o["observations"]) for o in observations] == [(ZONE, 1)]


def test_frames_are_checked(setup: ApiSetup) -> None:
    outside = {"bbox": [1900, 0, 40, 120], "helmet": "yes", "vest": "yes"}
    bad = [
        (setup.frame([], cameraId="P-11-PTZ-1"), Issue("/frames/1/cameraId", "unknown_camera")),
        (setup.frame([], offset=-61), Issue("/frames/1/capturedAt", "time_out_of_range")),
        (setup.frame([], offset=301), Issue("/frames/1/capturedAt", "time_out_of_range")),
        (setup.frame([person(), outside]), Issue("/frames/1/people/1/bbox", "box_outside_frame")),
        (
            setup.frame([], vehicles=[{"bbox": [0, 1000, 10, 100]}]),
            Issue("/frames/1/vehicles/0/bbox", "box_outside_frame"),
        ),
    ]
    for frame, issue in bad:
        with pytest.raises(ApiError) as caught:
            setup.frames(setup.frame([person(track=1)]), frame)
        assert _refused(caught) == (422, issue.code, [issue])
    assert setup.source.get_movement(None)["periods"] == []  # nothing was applied, and no frame was counted
    vehicle = {"bbox": [0, 0, 10, 10], "ground": {"x": 1, "y": 2}}
    setup.frames(setup.frame([person(phone="yes")], offset=-60, vehicles=[vehicle]), setup.frame([], offset=300))
    assert setup.source.get_movement(None)["periods"][0]["samples"] == 1


def test_the_frames_of_a_camera_have_a_rate_limit(setup: ApiSetup) -> None:
    burst = [setup.frame([]) for _ in range(10)]
    setup.frames(*burst)
    setup.frames(*burst)
    with pytest.raises(ApiError) as caught:
        setup.frames(setup.frame([person(x=1500, ground={"x": 99.5, "y": 99.5})]))
    assert (caught.value.status, caught.value.code, caught.value.headers) == (429, "rate_limited", {"Retry-After": "1"})
    (period,) = setup.source.get_movement(None)["periods"]
    assert (period["samples"], period["cells"]) == (20, [])  # the refused frame was not applied
    setup.advance(1)
    setup.frames(*burst)  # 10 frames per second pass
    with pytest.raises(ApiError, match="rate_limited"):
        setup.frames(setup.frame([]))
    setup.advance(0.5)
    setup.frames(*burst[:5])


def test_the_rate_limit_is_per_camera(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> None:
    setup = ApiSetup(tmp_path, _two_camera_inventory(inventory), log)
    setup.frames(*[setup.frame([]) for _ in range(10)])
    setup.frames(*[setup.frame([]) for _ in range(10)])
    setup.frames(*[setup.frame([], cameraId=SECOND_CAMERA) for _ in range(10)])
    # One camera over its limit refuses the whole request, and the other camera keeps its tokens.
    with pytest.raises(ApiError, match="rate_limited"):
        setup.frames(setup.frame([], cameraId=SECOND_CAMERA), setup.frame([]))
    setup.frames(*[setup.frame([], cameraId=SECOND_CAMERA) for _ in range(10)])


# ---------------------------------------------------------------- movement, metrics and replies


def test_frames_feed_the_movement(setup: ApiSetup, log_stream: io.StringIO) -> None:
    walking = [(10.5, 20.5), (10.7, 20.9), (11.2, 20.9)]
    for second, (x, y) in enumerate(walking):
        setup.clock.now = START + 10 + second
        setup.frames(setup.frame([person(track=4, ground={"x": x, "y": y}), person(960, 420)]))
    movement = setup.source.get_movement(CAMERA)
    assert body_issues("Movement", movement) == []
    assert (movement["cellM"], movement["periodSec"]) == (1.0, 60)
    ground, image = movement["periods"]
    assert (ground["grid"], ground["open"], ground["samples"], ground["periodStart"]) == (
        "ground", True, 3, epoch_to_iso(START))  # fmt: skip
    assert ground["cells"] == [
        {"x": 10.0, "y": 20.0, "presenceSec": 1.0, "entries": 1},
        {"x": 11.0, "y": 20.0, "presenceSec": 1.0, "entries": 1},
    ]
    # Foot point of the box without ground: x = 960 + 20 of 1920, y = 420 + 120 of 1080.
    assert image["cells"] == [{"x": 16, "y": 9, "presenceSec": 2.0, "entries": 0}]
    assert "api movement period closed" not in log_stream.getvalue()
    setup.clock.now = START + 61
    setup.frames(setup.frame([]))
    lines = [json.loads(line) for line in log_stream.getvalue().splitlines() if "movement period closed" in line]
    assert [(line["cameraId"], line["samples"], line["cells"], line["entries"]) for line in lines] == [
        (CAMERA, 3, 3, 2)
    ]
    assert [p["open"] for p in setup.source.get_movement(None)["periods"]] == [False, False, True]


def test_the_movement_of_a_period_without_frames_closes_after_the_grace(setup: ApiSetup) -> None:
    setup.frames(setup.frame([person()]))
    setup.clock.now = START + 60 + api_source.CLOSE_GRACE_SEC - 1
    setup.poll()
    assert setup.source.get_movement(None)["periods"][0]["open"] is True
    setup.clock.now += 1
    setup.poll()
    assert setup.source.get_movement(None)["periods"][0]["open"] is False


def test_the_movement_reply_is_built_outside_the_lock(setup: ApiSetup, monkeypatch: pytest.MonkeyPatch) -> None:
    setup.frames(setup.frame([person(ground={"x": 1.5, "y": 2.5})]))
    aggregator, lock = setup.source._movement, setup.source._lock
    capture, render = aggregator.capture, aggregator.render
    held: list[tuple[str, bool]] = []

    def watched_capture(camera_id: str | None = None) -> Any:
        held.append(("capture", lock.locked()))
        return capture(camera_id)

    def watched_render(captured: Any) -> dict[str, Any]:
        held.append(("render", lock.locked()))
        return render(captured)

    monkeypatch.setattr(aggregator, "capture", watched_capture)
    monkeypatch.setattr(aggregator, "render", watched_render)
    reply = setup.source.get_movement(None)
    # The cells are copied with the lock held; the reply (up to thousands of cells) is built without it.
    assert held == [("capture", True), ("render", False)]
    assert reply["periods"][0]["cells"] == [{"x": 1.0, "y": 2.0, "presenceSec": 0.0, "entries": 0}]


def test_the_movement_of_every_camera_has_the_last_periods_only(setup: ApiSetup) -> None:
    for index in range(6):
        setup.clock.now = START + 60 * index + 5
        setup.monotonic.now = 1000.0 + 60 * index
        setup.frames(setup.frame([person()]))
    assert [p["open"] for p in setup.source.get_movement(None)["periods"]] == [False, False, True]
    assert [p["open"] for p in setup.source.get_movement(CAMERA)["periods"]] == [False] * 5 + [True]


def test_movement_of_an_unknown_camera(setup: ApiSetup) -> None:
    with pytest.raises(ApiError) as caught:
        setup.source.get_movement("P-11-PTZ-1")
    assert _refused(caught) == (422, "unknown_camera", [Issue("/cameraId", "unknown_camera")])


def test_metrics_are_used_while_they_are_fresh(setup: ApiSetup) -> None:
    assert setup.source.metrics() == SourceMetrics()
    assert setup.source.post_metrics({"inferenceFps": 9, "edgeTempC": 61.5, "observedAt": setup.iso()}) == {
        "accepted": 1
    }
    assert setup.source.metrics() == SourceMetrics(inference_fps=9.0, edge_temp_c=61.5)
    setup.advance(api_source.METRICS_STALE_SEC)
    assert setup.source.metrics() == SourceMetrics(inference_fps=9.0, edge_temp_c=61.5)
    setup.advance(1)
    assert setup.source.metrics() == SourceMetrics()
    setup.source.post_metrics({"inferenceFps": None, "edgeTempC": -5, "observedAt": setup.iso()})
    assert setup.source.metrics() == SourceMetrics(inference_fps=None, edge_temp_c=-5.0)
    with pytest.raises(ApiError) as caught:
        setup.source.post_metrics({"inferenceFps": 1, "edgeTempC": 1, "observedAt": setup.iso(301)})
    assert _refused(caught) == (422, "time_out_of_range", [Issue("/observedAt", "time_out_of_range")])


def test_status_and_point_match_the_document(setup: ApiSetup) -> None:
    setup.cameras()
    setup.advance(5)
    setup.events(setup.event(thumbnail=thumbnail_of()))
    setup.photo()
    status = setup.source.get_status()
    assert body_issues("Status", status) == []
    assert status == {
        "apiVersion": "1.0.0-draft",
        "pointId": "P-11",
        "softwareVersion": "hss-edge/0.1.0",
        "observationPeriodSec": 60,
        "movementCellM": 1.0,
        "uploadConfigured": True,
        "cameras": [{"cameraId": CAMERA, "online": True, "anonymization": "active"}],
        "pending": {"events": 3, "uploads": 1},
    }
    point = setup.source.get_point()
    assert body_issues("Point", point) == []
    assert point["pointId"] == "P-11"
    assert point["cameras"] == [{"cameraId": CAMERA, "role": "panoramic", "position": {"x": 0, "y": 0, "heightM": 9},
                                 "panDeg": 0, "tiltDeg": -10, "hfovDeg": 180}]  # fmt: skip
    assert [zone["zoneId"] for zone in point["zones"]] == ["Z-P11-MON", "Z-P11-EXC", "Z-P11-CEL"]
    assert set(point["zones"][0]) == {"zoneId", "kind", "name", "polygon", "cameraIds", "activeEventTypeIds"}
    assert len(point["eventTypes"]) == 6 and "normal" in point["conditions"]
    assert point["healthReasons"] == ["video_loss", "tamper", "image_too_dark", "image_too_blurry", "low_fps"]


# ---------------------------------------------------------------- privacy and the agent


def test_no_track_in_any_message_log_file_or_reply(setup: ApiSetup, log_stream: io.StringIO) -> None:
    people = [
        person(track=SECRET_TRACK, ground={"x": 5.5, "y": 6.5}, helmet="no"),
        person(300, 200, track=SECRET_TRACK - 1),
    ]
    setup.cameras()
    setup.advance(5)
    setup.events(setup.event(thumbnail=thumbnail_of()))
    setup.photo()
    _run_period(setup, people, range(60))
    replies = [setup.source.get_movement(None), setup.source.get_status(), setup.source.get_point()]
    _run_period(setup, people, range(60, 62))
    messages = setup.poll()
    assert {"finding", "evidence", "health", "obs"} <= set(_kinds(messages))
    replies.append(setup.source.get_movement(CAMERA))
    setup.poll()
    setup.source.stop()
    files = [path.read_text(encoding="utf-8") for path in (setup.tmp / "api").iterdir()]
    assert files
    outputs = {
        "messages": json.dumps([[message.kind, message.data, message.time] for message in messages]),
        "replies": json.dumps(replies),
        "log": log_stream.getvalue(),
        "files": "".join(files),
    }
    assert "movement period closed" in outputs["log"]
    for name, text in outputs.items():
        assert str(SECRET_TRACK) not in text and str(SECRET_TRACK - 1) not in text, name
        assert "track" not in text.lower(), name


def test_the_agent_publishes_every_kind_through_the_outbox(setup: ApiSetup) -> None:
    link = FakeLink()
    clock = FakeClock()
    agent = Agent(
        point_id="P-11",
        inventory=setup.inventory,
        heartbeat_sec=60,
        link=link,
        source=setup.source,
        outbox=Outbox(setup.tmp / "outbox", setup.log),
        log=setup.log,
        clock=clock.now,
        monotonic=clock.monotonic,
    )
    agent.start()
    link.connect()
    agent.tick()
    setup.cameras()
    setup.advance(5)
    setup.events(setup.event(thumbnail=thumbnail_of(), ground={"x": 12.4, "y": 48.1}, groupSize=1))
    setup.photo()
    agent.tick()
    people = [person(track=SECRET_TRACK, helmet="no"), person(300, 200, track=2)]
    for second in range(62):
        setup.clock.now = START + 60 + second
        setup.monotonic.now = 2000.0 + second
        setup.frames(setup.frame(people))
        if second % 10 == 0:  # the sender reports the cameras and its metrics every 10 s
            setup.cameras()
            setup.source.post_metrics({"inferenceFps": 9.5, "edgeTempC": 61.5, "observedAt": setup.iso()})
        clock.advance(1)
        agent.tick()
    setup.events(setup.event(status="closed"))
    agent.tick()
    agent.shutdown()
    kinds = link.kinds()
    assert {"state", "inventory", "tel", "evt/health", "evt/finding", "evt/evidence", "obs"} <= set(kinds)
    assert (kinds.count("evt/finding"), kinds.count("evt/evidence"), kinds.count("obs")) == (2, 1, 1)
    # The finding goes before its manifest, and every message passes the contract.
    assert kinds.index("evt/finding") < kinds.index("evt/evidence")
    for topic, event, *_ in link.published:
        assert event_issues(topic, event) == [], topic
    telemetry = [event["data"] for topic, event, *_ in link.published if topic.endswith("/tel")]
    assert (telemetry[0]["inferenceFps"], telemetry[0]["edgeTempC"], telemetry[0]["camerasOnline"]) == (9.5, 61.5, 1)
    state = [event["data"] for topic, event, *_ in link.published if topic.endswith("/state")]
    assert {"cameraId": CAMERA, "online": True} in [camera for item in state for camera in item["cameras"]]
    text = json.dumps([event for _, event, *_ in link.published]).lower()
    assert "track" not in text and str(SECRET_TRACK) not in text
