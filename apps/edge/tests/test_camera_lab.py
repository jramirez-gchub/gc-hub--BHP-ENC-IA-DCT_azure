"""Source `camera-lab` against a local fake of the bench API (127.0.0.1). No network, no camera-lab, no visionkit."""

from __future__ import annotations

import hashlib
import io
import json
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Any

import pytest

from hss_edge.agent import Agent
from hss_edge.contract import data_check, event_issues
from hss_edge.log import Logger
from hss_edge.mapping import finding_id, pixel_box
from hss_edge.sources.base import SourceEvent
from hss_edge.sources.camera_lab import MAX_JSON_BYTES, BenchClient, BenchError, CameraLabSource
from hss_edge.uploader import Uploader

from conftest import FakeClock, FakeLink
from fake_bench import FAKE_JPEG, FakeBench, Reply, fixture, free_port, raw_server, running_bench

EVENTS_PATH = "/api/epp/eventos?limit=100"
BEFORE_EVENTS = 1_797_022_270.0  # 10 s before the first captured event
AFTER_EVENTS = 1_797_022_290.0
TOKEN = "test-token-" + "y" * 32


class Clock:
    def __init__(self, now: float) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


class Sender:
    def __init__(self) -> None:
        self.bodies: list[bytes] = []

    def __call__(self, path: str, headers: Mapping[str, str], body: bytes) -> int:
        self.bodies.append(body)
        return 201


@pytest.fixture
def bench() -> Iterator[FakeBench]:
    with running_bench() as fake:
        yield fake


class Setup:
    def __init__(self, tmp: Path, inventory: dict[str, Any], log: Logger, port: int, *, upload: bool = True,
                 max_jobs: int = 200) -> None:  # fmt: skip
        self.tmp = tmp
        self.inventory = inventory
        self.log = log
        self.port = port
        self.clock = Clock(BEFORE_EVENTS)
        self.monotonic = Clock(1000.0)
        self.sender = Sender()
        self.upload = upload
        self.max_jobs = max_jobs
        self.source = self.new_source()

    def new_source(self) -> CameraLabSource:
        uploader = Uploader(self.tmp / "uploads", "P-11", TOKEN, self.sender, self.log, clock=self.clock,
                            max_jobs=self.max_jobs)  # fmt: skip
        source = CameraLabSource(
            inventory=self.inventory,
            bench=BenchClient(self.port, timeout_sec=0.5),
            data_dir=self.tmp,
            log=self.log,
            uploader=uploader if self.upload else None,
            poll_sec=30,
            observation_period_sec=60,
            clock=self.clock,
            monotonic=self.monotonic,
            background=False,
        )
        source.start()
        return source

    def step(self, at: float) -> list[SourceEvent]:
        self.clock.now = at
        self.source.step()
        return self.source.poll("2026-12-11T20:51:30.000Z")


def _kinds(events: list[SourceEvent]) -> list[str]:
    return [event.kind for event in events]


def _assert_valid(events: list[SourceEvent]) -> None:
    for event in events:
        assert data_check(event.kind, event.data) == [], event.kind


@pytest.fixture
def setup(tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench) -> Setup:
    bench.set_json(EVENTS_PATH, [])
    return Setup(tmp_path, inventory, log, bench.port)


# ---------------------------------------------------------------- bench client


def test_client_reads_json(bench: FakeBench) -> None:
    status = BenchClient(bench.port).get_json("/api/status")
    assert isinstance(status, dict) and status["state"] == "live"


def test_client_bench_down() -> None:
    with pytest.raises(BenchError) as caught:
        BenchClient(free_port(), timeout_sec=0.5).get_json("/api/status")
    assert caught.value.reason == "unreachable"


def test_client_timeout(bench: FakeBench) -> None:
    bench.set("/api/status", Reply(body=b"{}", delay_sec=1.5))
    with pytest.raises(BenchError) as caught:
        BenchClient(bench.port, timeout_sec=0.3).get_json("/api/status")
    assert caught.value.reason == "timeout"


def test_client_total_deadline_against_a_dripping_reply(bench: FakeBench) -> None:
    # Each byte comes before the socket timeout, but the whole reply takes 3 s: the total deadline (0.5 s) wins.
    bench.set("/api/status", Reply(body=b'{"state": "live", "x": 1}', drip_sec=0.12))
    with pytest.raises(BenchError) as caught:
        BenchClient(bench.port, timeout_sec=0.5).get_json("/api/status")
    assert caught.value.reason == "timeout"


def test_client_oversized_reply(bench: FakeBench) -> None:
    bench.set("/api/status", Reply(body=b" " * (MAX_JSON_BYTES + 1)))
    with pytest.raises(BenchError, match="too_large"):
        BenchClient(bench.port).get_json("/api/status")
    bench.set("/api/status", Reply(body=b"{}", length=MAX_JSON_BYTES + 1))
    with pytest.raises(BenchError, match="too_large"):
        BenchClient(bench.port).get_json("/api/status")


@pytest.mark.parametrize("body", [b"{nope", b"[NaN]", b"\xff\xfe", b"[" * 100_000])
def test_client_malformed_json(bench: FakeBench, body: bytes) -> None:
    bench.set("/api/status", Reply(body=body))
    with pytest.raises(BenchError, match="not_json"):
        BenchClient(bench.port).get_json("/api/status")


def test_client_error_status(bench: FakeBench) -> None:
    bench.set_json("/api/status", {"detail": "x"}, status=500)
    with pytest.raises(BenchError, match="status"):
        BenchClient(bench.port).get_json("/api/status")


def test_client_photo(bench: FakeBench) -> None:
    client = BenchClient(bench.port)
    assert client.get_photo("3186f0d3c534") == FAKE_JPEG
    assert client.get_photo("0000000000ff") is None  # 404
    bench.set("/api/epp/eventos/3186f0d3c534.jpg", Reply(body=b"<html>", content_type="text/html"))
    with pytest.raises(BenchError, match="not_jpeg"):
        client.get_photo("3186f0d3c534")
    before = len(bench.requests)
    for bad in ("../status", "3186F0D3C534", "3186f0d3c534/x", "3186f0d3c534.jpg?"):
        with pytest.raises(BenchError, match="bad_event_id"):
            client.get_photo(bad)
    assert len(bench.requests) == before  # a bad id never reaches a request path


# ---------------------------------------------------------------- source


def test_events_become_findings_with_evidence(setup: Setup, bench: FakeBench) -> None:
    first = setup.step(BEFORE_EVENTS)
    assert _kinds(first) == ["health"]
    assert first[0].data["status"] == "ok"
    assert setup.source.cameras()[0].online is True
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    events = setup.step(AFTER_EVENTS)
    _assert_valid(events)
    findings = [e.data for e in events if e.kind == "finding"]
    manifests = [e.data for e in events if e.kind == "evidence"]
    assert len(findings) == 8 and len(manifests) == 8
    # Time order: the bench lists the newest first.
    times = [f["capturedAt"] for f in findings]
    assert times == sorted(times)
    digest = hashlib.sha256(FAKE_JPEG).hexdigest()
    for finding, manifest in zip(findings, manifests, strict=True):
        assert finding["evidence"]["thumbnail"] == {"sha256": digest, "bytes": len(FAKE_JPEG)}
        assert manifest["findingId"] == finding["findingId"]
        assert manifest["files"][0]["sha256"] == digest
    # Every person of the events is still in /api/observations: each finding has its box.
    assert all(len(f["boxes"]) == 1 for f in findings)
    assert {f["findingId"] for f in findings} == {finding_id("P-11", e["id"]) for e in fixture("eventos")}


def test_the_uploaded_bytes_match_the_manifest(setup: Setup, bench: FakeBench) -> None:
    setup.step(BEFORE_EVENTS)
    bench.set_json(EVENTS_PATH, fixture("eventos")[:1])
    events = setup.step(AFTER_EVENTS)
    manifest = next(e.data for e in events if e.kind == "evidence")
    assert setup.source._uploader is not None
    setup.source._uploader.run_due()
    (body,) = setup.sender.bodies
    assert hashlib.sha256(body).hexdigest() == manifest["files"][0]["sha256"]
    assert len(body) == manifest["files"][0]["bytes"]


def test_backlog_at_first_start_goes_without_photo(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    # Anonymization was not seen active before these events: fail closed, no image leaves.
    setup = Setup(tmp_path, inventory, log, bench.port)
    events = setup.step(AFTER_EVENTS)
    findings = [e.data for e in events if e.kind == "finding"]
    assert len(findings) == 8
    assert all(f["evidence"]["thumbnail"] is None for f in findings)
    assert "evidence" not in _kinds(events)
    assert not any(path.endswith(".jpg") for path in bench.requests)


@pytest.mark.parametrize(
    ("path", "reply"),
    [
        ("/api/anonimizacion", {"source": "visionkit", "method": "blur", "state": "Error en panorama: x"}),
        ("/api/health", {**fixture("health"), "camaras": {"panorama": {"anonimizada": False}}}),
        ("/api/health", {"estado": "ok"}),
        # The mosaic of the camera itself: the bench marks it as not verified.
        ("/api/anonimizacion", {"source": "camara", "method": "blur", "state": "activa", "camera_mosaic": "x"}),
        ("/api/anonimizacion", {"source": "camara", "method": "blur", "state": "activa", "camera_mosaic": None}),
        ("/api/anonimizacion", {"source": "visionkit", "method": "blur", "state": "activa", "camera_mosaic": "x"}),
        ("/api/anonimizacion", {"source": "visionkit", "method": "blur", "state": "activa"}),
        # The anonymization filter of the camera fails, or the bench does not say.
        (
            "/api/health",
            {
                **fixture("health"),
                "camaras": {"panorama": {"anonimizada": True, "error_anonimizacion": "Anonimización falló"}},
            },
        ),
        ("/api/health", {**fixture("health"), "camaras": {"panorama": {"anonimizada": True}}}),
    ],
)
def test_anonymization_not_active_withholds_every_image(setup: Setup, bench: FakeBench, path: str,
                                                        reply: dict[str, Any]) -> None:  # fmt: skip
    setup.step(BEFORE_EVENTS)
    bench.set_json(path, reply)
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    before = len(bench.requests)
    events = setup.step(AFTER_EVENTS)
    _assert_valid(events)
    health = [e.data for e in events if e.kind == "health"]
    assert health == [{"component": "camera", "cameraId": "P-11-PAN-1", "status": "down", "reason": "video_loss",
                       "observedAt": health[0]["observedAt"]}]  # fmt: skip
    assert setup.source.cameras()[0].online is False
    assert "evidence" not in _kinds(events)
    assert all(e.data["evidence"]["thumbnail"] is None for e in events if e.kind == "finding")
    assert not any(p.endswith(".jpg") or p == "/api/observations" for p in bench.requests[before:])


def test_bench_down_reports_the_camera_offline_and_recovers(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, log_stream: io.StringIO
) -> None:
    with running_bench() as bench:
        port = bench.port
        bench.set_json(EVENTS_PATH, [])
        setup = Setup(tmp_path, inventory, log, port)
        assert _kinds(setup.step(BEFORE_EVENTS)) == ["health"]
    down = setup.step(BEFORE_EVENTS + 2)
    assert [(e.kind, e.data["status"], e.data["reason"]) for e in down] == [("health", "down", "video_loss")]
    assert setup.source.cameras()[0].online is False
    assert setup.step(BEFORE_EVENTS + 4) == []  # no repeated health while it stays down
    assert '"reason":"bench_unreachable"' in log_stream.getvalue()


def test_no_video_reports_the_camera_offline(setup: Setup, bench: FakeBench, log_stream: io.StringIO) -> None:
    setup.step(BEFORE_EVENTS)
    bench.set_json("/api/status", {"state": "no_signal", "resolution": None})
    events = setup.step(BEFORE_EVENTS + 2)
    assert [(e.data["status"], e.data["reason"]) for e in events] == [("down", "video_loss")]
    assert '"reason":"video_no_signal"' in log_stream.getvalue()
    bench.set_json("/api/status", {"state": "<script>", "resolution": None})
    setup.step(BEFORE_EVENTS + 4)
    assert "<script>" not in log_stream.getvalue()


def test_missing_photo_gives_a_finding_without_evidence(setup: Setup, bench: FakeBench) -> None:
    setup.step(BEFORE_EVENTS)
    event = fixture("eventos")[0]
    bench.replies.pop(f"/api/epp/eventos/{event['id']}.jpg")
    bench.set_json(EVENTS_PATH, [event])
    events = setup.step(AFTER_EVENTS)
    assert _kinds(events) == ["finding"]
    assert events[0].data["evidence"]["thumbnail"] is None


def test_photo_timeout_retries_the_event_later(setup: Setup, bench: FakeBench) -> None:
    setup.step(BEFORE_EVENTS)
    event = fixture("eventos")[0]
    bench.set(f"/api/epp/eventos/{event['id']}.jpg", Reply(body=FAKE_JPEG, content_type="image/jpeg", delay_sec=1.0))
    bench.set_json(EVENTS_PATH, [event])
    assert "finding" not in _kinds(setup.step(AFTER_EVENTS))
    bench.set(f"/api/epp/eventos/{event['id']}.jpg", Reply(body=FAKE_JPEG, content_type="image/jpeg"))
    assert _kinds(setup.step(AFTER_EVENTS + 2)) == ["finding", "evidence"]


def test_malformed_events_are_skipped(setup: Setup, bench: FakeBench, log_stream: io.StringIO) -> None:
    setup.step(BEFORE_EVENTS)
    good = fixture("eventos")[0]
    bench.set_json(EVENTS_PATH, [good, {**good, "id": "../../x"}, {**good, "id": "0123456789ab", "t": "x"}, 7,
                                 {**good, "id": "aaaaaaaaaaaa", "kind": "vehiculo"}])  # fmt: skip
    events = setup.step(AFTER_EVENTS)
    assert [e.data["findingId"] for e in events if e.kind == "finding"] == [finding_id("P-11", good["id"])]
    assert '"msg":"camera-lab events refused","count":3' in log_stream.getvalue()
    assert setup.source.dropped == 1
    assert "../../x" not in log_stream.getvalue()


@pytest.mark.parametrize("reply", [Reply(body=b"{}"), Reply(body=json.dumps([{}] * 101).encode())])
def test_a_bad_event_list_is_refused(setup: Setup, bench: FakeBench, reply: Reply) -> None:
    setup.step(BEFORE_EVENTS)
    bench.set(EVENTS_PATH, reply)
    assert "finding" not in _kinds(setup.step(AFTER_EVENTS))


def test_old_events_are_not_sent(setup: Setup, bench: FakeBench) -> None:
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    assert "finding" not in _kinds(setup.step(AFTER_EVENTS + 3601))


def test_a_restart_does_not_send_an_event_twice(setup: Setup, bench: FakeBench) -> None:
    setup.step(BEFORE_EVENTS)
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    assert len([e for e in setup.step(AFTER_EVENTS) if e.kind == "finding"]) == 8
    setup.source.poll("2026-12-11T20:51:31.000Z")  # the agent queued them: the ids are saved now
    setup.source.stop()
    setup.source = setup.new_source()
    events = setup.step(AFTER_EVENTS + 2)
    assert "finding" not in _kinds(events)


def test_a_crash_before_the_outbox_sends_again_with_the_same_id(setup: Setup, bench: FakeBench) -> None:
    setup.step(BEFORE_EVENTS)
    bench.set_json(EVENTS_PATH, fixture("eventos")[:1])
    setup.clock.now = AFTER_EVENTS
    setup.source.step()  # queued, but never handed to the agent: then the process dies
    setup.source = setup.new_source()
    events = setup.step(AFTER_EVENTS + 2)
    (finding,) = [e.data for e in events if e.kind == "finding"]
    assert finding["findingId"] == finding_id("P-11", fixture("eventos")[0]["id"])


def test_a_corrupt_seen_file_starts_empty(setup: Setup, log_stream: io.StringIO) -> None:
    (setup.tmp / "camera-lab" / "seen.json").write_text("{nope", encoding="utf-8")
    setup.source.stop()
    setup.source = setup.new_source()
    assert "seen ids unreadable" in log_stream.getvalue()


def test_without_uploader_no_photo_is_read(tmp_path: Path, inventory: dict[str, Any], log: Logger,
                                           bench: FakeBench) -> None:  # fmt: skip
    bench.set_json(EVENTS_PATH, [])
    setup = Setup(tmp_path, inventory, log, bench.port, upload=False)
    setup.step(BEFORE_EVENTS)
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    events = setup.step(AFTER_EVENTS)
    assert _kinds(events).count("finding") == 8 and "evidence" not in _kinds(events)
    assert not any(p.endswith(".jpg") for p in bench.requests)


def test_observations_per_period(setup: Setup, bench: FakeBench) -> None:
    boundary = 1_797_022_320.0  # first multiple of 60 s after BEFORE_EVENTS
    setup.step(BEFORE_EVENTS)
    setup.step(boundary)
    setup.step(boundary + 30)
    events = setup.step(boundary + 60)
    (obs,) = [e.data for e in events if e.kind == "obs"]
    assert data_check("obs", obs) == []
    assert (obs["zoneId"], obs["observations"], obs["compliant"], obs["dataGap"]) == ("Z-P11-MON", 4, 1, False)
    bench.set_json("/api/observations", {"people": "x"})
    setup.step(boundary + 90)
    (gap,) = [e.data for e in setup.step(boundary + 120) if e.kind == "obs"]
    assert gap["dataGap"] is True


def test_no_track_number_in_any_message_or_log(setup: Setup, bench: FakeBench, log_stream: io.StringIO) -> None:
    published: list[SourceEvent] = setup.step(BEFORE_EVENTS)
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    published += setup.step(AFTER_EVENTS)
    for at in (1_797_022_320.0, 1_797_022_350.0, 1_797_022_380.0):
        published += setup.step(at)
    assert {"health", "finding", "evidence", "obs"} <= set(_kinds(published))
    text = json.dumps([e.data for e in published]).lower()
    for word in ("track", "personid", "person_id"):
        assert word not in text
        assert word not in log_stream.getvalue().lower()


def test_the_agent_publishes_every_kind_through_the_outbox(setup: Setup, bench: FakeBench) -> None:
    from hss_edge.outbox import Outbox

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
    setup.clock.now = BEFORE_EVENTS
    setup.source.step()
    agent.tick()
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    for at in (AFTER_EVENTS, 1_797_022_320.0, 1_797_022_350.0, 1_797_022_380.0):
        setup.clock.now = at
        setup.source.step()
        clock.advance(1)
        agent.tick()
    agent.shutdown()
    kinds = link.kinds()
    assert {"evt/health", "evt/finding", "evt/evidence", "obs"} <= set(kinds)
    assert kinds.count("evt/finding") == 8 and kinds.count("evt/evidence") == 8
    # The finding goes before its manifest, and every message passes the contract.
    assert kinds.index("evt/finding") < kinds.index("evt/evidence")
    for topic, event, *_ in link.published:
        assert event_issues(topic, event) == [], topic
    state = [event["data"] for topic, event, *_ in link.published if topic.endswith("/state")]
    # The camera is offline until the first bench read. The pending offline `state` is replaced in the outbox by the
    # newer one, so the first `state` sent already shows the camera online.
    assert state[0]["cameras"] == [{"cameraId": "P-11-PAN-1", "online": True}]
    text = json.dumps([event for _, event, *_ in link.published]).lower()
    assert "track" not in text


def test_a_bench_outage_breaks_the_anonymization_proof(setup: Setup, bench: FakeBench) -> None:
    # Anonymization seen active at BEFORE_EVENTS, then the bench stops answering, then it is back with `activa`.
    # An event of the outage may have a photo without anonymization: it goes without image.
    setup.step(BEFORE_EVENTS)
    bench.set_json("/api/status", {"detail": "x"}, status=500)
    setup.step(BEFORE_EVENTS + 2)
    bench.set_json("/api/status", fixture("status"))
    event = {**fixture("eventos")[0], "t": BEFORE_EVENTS + 3}
    bench.set_json(EVENTS_PATH, [event])
    events = setup.step(BEFORE_EVENTS + 4)
    (finding,) = [e.data for e in events if e.kind == "finding"]
    assert finding["evidence"]["thumbnail"] is None
    assert "evidence" not in _kinds(events)
    assert not any(p.endswith(".jpg") for p in bench.requests)
    # An event after the bench came back, with anonymization active since then, gets its photo.
    later = {**fixture("eventos")[1], "t": BEFORE_EVENTS + 5}
    bench.set_json(EVENTS_PATH, [later, event])
    assert _kinds(setup.step(BEFORE_EVENTS + 6)) == ["finding", "evidence"]


def test_the_photo_needs_the_anonymization_of_the_camera_of_the_event(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    # A PTZ camera without anonymization: its photos stay on the edge while the panorama is anonymized.
    inventory["cameras"].append({"cameraId": "P-11-PTZ-1", "role": "ptz"})
    bench.set_json(EVENTS_PATH, [])
    setup = Setup(tmp_path, inventory, log, bench.port)
    setup.step(BEFORE_EVENTS)
    panorama, ptz = fixture("eventos")[0], {**fixture("eventos")[1], "camera": "ptz"}
    bench.set_json(EVENTS_PATH, [ptz, panorama])
    events = setup.step(AFTER_EVENTS)
    findings = {e.data["cameraId"]: e.data for e in events if e.kind == "finding"}
    assert findings["P-11-PTZ-1"]["evidence"]["thumbnail"] is None
    assert findings["P-11-PAN-1"]["evidence"]["thumbnail"] is not None
    assert [e.data["cameraId"] for e in events if e.kind == "evidence"] == ["P-11-PAN-1"]
    assert not any(p == f"/api/epp/eventos/{ptz['id']}.jpg" for p in bench.requests)


# ---------------------------------------------------------------- drawings of the bench (tracking numbers in pixels)


def _photo_requests(bench: FakeBench, since: int = 0) -> list[str]:
    return [p for p in bench.requests[since:] if p.endswith(".jpg")]


@pytest.mark.parametrize("overlays", [True, None, "false", 0, "missing"])
def test_drawings_on_withhold_every_photo(setup: Setup, bench: FakeBench, log_stream: io.StringIO,
                                          overlays: object) -> None:  # fmt: skip
    # With the drawings on, the photo carries the tracking number of each person: it never leaves the edge.
    status = fixture("status")
    if overlays == "missing":
        del status["overlays"]
    else:
        status["overlays"] = overlays
    bench.set_json("/api/status", status)
    setup.step(BEFORE_EVENTS)
    assert setup.source.cameras()[0].online is True  # the drawings do not change the video state
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    events = setup.step(AFTER_EVENTS)
    _assert_valid(events)
    findings = [e.data for e in events if e.kind == "finding"]
    assert len(findings) == 8
    assert all(f["evidence"]["thumbnail"] is None for f in findings)
    assert "evidence" not in _kinds(events)
    assert _photo_requests(bench) == []
    assert '"reason":"drawings_not_confirmed_off","count":8' in log_stream.getvalue()
    assert setup.source.withheld == {"drawings_not_confirmed_off": 8}
    assert list((setup.tmp / "uploads" / "files").iterdir()) == []


def test_drawings_turned_on_between_two_reads_break_the_proof(setup: Setup, bench: FakeBench) -> None:
    setup.step(BEFORE_EVENTS)  # drawings off since BEFORE_EVENTS
    bench.set_json("/api/status", {**fixture("status"), "overlays": True})
    setup.step(BEFORE_EVENTS + 2)
    bench.set_json("/api/status", fixture("status"))  # off again, proof from BEFORE_EVENTS + 4
    during = {**fixture("eventos")[0], "t": BEFORE_EVENTS + 3}
    bench.set_json(EVENTS_PATH, [during])
    events = setup.step(BEFORE_EVENTS + 4)
    (finding,) = [e.data for e in events if e.kind == "finding"]
    assert finding["evidence"]["thumbnail"] is None
    assert _photo_requests(bench) == []
    later = {**fixture("eventos")[1], "t": BEFORE_EVENTS + 5}
    bench.set_json(EVENTS_PATH, [later, during])
    assert _kinds(setup.step(BEFORE_EVENTS + 6)) == ["finding", "evidence"]


def test_a_bench_outage_breaks_the_drawings_proof_too(setup: Setup, bench: FakeBench) -> None:
    setup.step(BEFORE_EVENTS)
    assert set(setup.source._clean_since) == {"panorama"}
    bench.set_json("/api/status", {"detail": "x"}, status=500)
    setup.step(BEFORE_EVENTS + 2)
    assert setup.source._clean_since == {} and setup.source._anonymized_since == {}


def test_only_the_drawings_proof_missing_withholds_the_photo(setup: Setup, bench: FakeBench,
                                                             log_stream: io.StringIO) -> None:  # fmt: skip
    # Anonymization proven since BEFORE_EVENTS, drawings off only since BEFORE_EVENTS + 4.
    bench.set_json("/api/status", {**fixture("status"), "overlays": True})
    setup.step(BEFORE_EVENTS)
    bench.set_json("/api/status", fixture("status"))
    setup.step(BEFORE_EVENTS + 4)
    bench.set_json(EVENTS_PATH, [{**fixture("eventos")[0], "t": BEFORE_EVENTS + 2}])
    events = setup.step(BEFORE_EVENTS + 6)
    assert _kinds(events) == ["finding"] and events[0].data["evidence"]["thumbnail"] is None
    assert '"reason":"drawings_not_confirmed_off"' in log_stream.getvalue()
    assert "anonymization_not_confirmed" not in log_stream.getvalue()


# ---------------------------------------------------------------- timing of the proofs


def test_the_proof_time_is_taken_after_the_last_read(setup: Setup, bench: FakeBench) -> None:
    # The 3 reads take 5 s (the clock moves while the bench answers /api/health). An event of that window cannot be
    # proven: the states were seen only at the end of the reads.
    start = BEFORE_EVENTS

    def slow() -> None:
        setup.clock.now = start + 5

    bench.set("/api/health", Reply(body=json.dumps(fixture("health")).encode(), hook=slow))
    setup.clock.now = start
    setup.source.step()
    setup.source.poll("2026-12-11T20:51:30.000Z")
    bench.set_json("/api/health", fixture("health"))
    inside = {**fixture("eventos")[0], "t": start + 2}
    after = {**fixture("eventos")[1], "t": start + 6}
    bench.set_json(EVENTS_PATH, [after, inside])
    events = setup.step(start + 8)
    thumbnails = {e.data["capturedAt"]: e.data["evidence"]["thumbnail"] for e in events if e.kind == "finding"}
    assert len(thumbnails) == 2
    by_time = [thumbnails[k] for k in sorted(thumbnails)]
    assert by_time[0] is None and by_time[1] is not None


def test_an_event_in_the_future_goes_without_photo(setup: Setup, bench: FakeBench, log_stream: io.StringIO) -> None:
    setup.step(BEFORE_EVENTS)
    future = {**fixture("eventos")[0], "t": BEFORE_EVENTS + 600}
    bench.set_json(EVENTS_PATH, [future])
    events = setup.step(BEFORE_EVENTS + 2)
    (finding,) = [e.data for e in events if e.kind == "finding"]
    # The finding keeps its own capture time: the cloud flags it as a clock skew of the edge.
    assert finding["capturedAt"] == "2026-12-11T21:01:10.000Z"
    assert finding["evidence"]["thumbnail"] is None and "evidence" not in _kinds(events)
    assert _photo_requests(bench) == []
    assert '"reason":"event_after_the_proof"' in log_stream.getvalue()


def test_an_event_after_the_start_of_the_state_reads_goes_without_photo(setup: Setup, bench: FakeBench) -> None:
    # Even 0.5 s later: the drawings may have been turned on between the last state read and the event.
    setup.step(BEFORE_EVENTS)
    bench.set_json(EVENTS_PATH, [{**fixture("eventos")[0], "t": BEFORE_EVENTS + 2.5}])
    assert _kinds(setup.step(BEFORE_EVENTS + 2)) == ["finding"]
    bench.set_json(EVENTS_PATH, [{**fixture("eventos")[1], "t": BEFORE_EVENTS + 2}])
    assert _kinds(setup.step(BEFORE_EVENTS + 4)) == ["finding", "evidence"]


def test_the_event_list_is_read_before_the_states(setup: Setup, bench: FakeBench) -> None:
    setup.step(BEFORE_EVENTS + 2)
    assert bench.requests[-5:] == [EVENTS_PATH, "/api/status", "/api/anonimizacion", "/api/health", "/api/observations"]


def test_the_boxes_in_memory_have_a_bound_and_use_the_monotonic_clock(setup: Setup, bench: FakeBench,
                                                                     log_stream: io.StringIO) -> None:  # fmt: skip
    from hss_edge.sources.camera_lab import MAX_BOXES

    person = fixture("observations")["people"][0]
    for cycle in range(4):
        people = [{**person, "track_id": cycle * 200 + i} for i in range(200)]
        bench.set_json("/api/observations", {"people": people})
        setup.clock.now -= 3600  # the wall clock steps back: no effect on the age of a box
        setup.source.step()
    assert len(setup.source._boxes) == MAX_BOXES
    assert setup.source.boxes_dropped == 400
    assert '"msg":"camera-lab boxes capped","dropped":200' in log_stream.getvalue()
    setup.monotonic.now += 31  # older than 30 s on the monotonic clock: gone at the next sample
    bench.set_json("/api/observations", {"people": []})
    setup.source.step()
    assert setup.source._boxes == {}


def _box_of_event(setup: Setup, bench: FakeBench, samples: list[tuple[float, list[float], float | None]],
                  event_t: float) -> list[Any]:  # fmt: skip
    """Boxes of the finding of one event of track 2, after the reads in `samples`: (read time, bbox, bench time)."""
    person = fixture("observations")["people"][1]
    event = {**fixture("eventos")[1], "t": event_t}
    events: list[SourceEvent] = []
    for index, (at, bbox, taken) in enumerate(samples):
        bench.set_json("/api/observations", {"people": [{**person, "bbox": bbox, "timestamp": taken}]})
        if index == len(samples) - 1:
            bench.set_json(EVENTS_PATH, [event])
        events = setup.step(at)
    findings = [e.data for e in events if e.kind == "finding"]
    assert len(findings) == 1
    _assert_valid(events)
    boxes: list[Any] = findings[0]["boxes"]
    return boxes


def test_the_box_of_a_finding_is_the_box_at_the_event_time(setup: Setup, bench: FakeBench) -> None:
    # The person walks to the right: x 0.10 at t0, 0.30 at t0 + 2. The event is at t0 + 0.5: x 0.15, not 0.30.
    t0 = BEFORE_EVENTS
    samples = [(t0 + 0.1, [0.10, 0.5, 0.1, 0.2], t0), (t0 + 2.1, [0.30, 0.5, 0.1, 0.2], t0 + 2.0)]
    assert _box_of_event(setup, bench, samples, t0 + 0.5) == [pixel_box((0.15, 0.5, 0.1, 0.2), (1280, 720))]


def test_the_box_of_an_event_after_the_last_sample_is_the_last_one(setup: Setup, bench: FakeBench) -> None:
    t0 = BEFORE_EVENTS
    samples = [(t0 + 0.1, [0.10, 0.5, 0.1, 0.2], t0), (t0 + 2.1, [0.30, 0.5, 0.1, 0.2], t0 + 2.0)]
    assert _box_of_event(setup, bench, samples, t0 + 2.05) == [pixel_box((0.30, 0.5, 0.1, 0.2), (1280, 720))]


def test_the_box_of_an_event_before_the_first_sample_is_the_first_one(setup: Setup, bench: FakeBench) -> None:
    t0 = BEFORE_EVENTS
    samples = [(t0 + 1.1, [0.10, 0.5, 0.1, 0.2], t0 + 1.0), (t0 + 2.1, [0.30, 0.5, 0.1, 0.2], t0 + 2.0)]
    assert _box_of_event(setup, bench, samples, t0 + 0.5) == [pixel_box((0.10, 0.5, 0.1, 0.2), (1280, 720))]


def test_a_bench_without_box_times_uses_the_read_times(setup: Setup, bench: FakeBench) -> None:
    t0 = BEFORE_EVENTS
    samples = [(t0, [0.10, 0.5, 0.1, 0.2], None), (t0 + 2, [0.30, 0.5, 0.1, 0.2], None)]
    assert _box_of_event(setup, bench, samples, t0 + 1) == [pixel_box((0.20, 0.5, 0.1, 0.2), (1280, 720))]


def test_the_boxes_of_a_track_have_a_bound_and_ignore_an_older_box(setup: Setup, bench: FakeBench) -> None:
    from hss_edge.sources.camera_lab import BOX_SAMPLES

    person = fixture("observations")["people"][1]
    t0 = BEFORE_EVENTS
    for index in range(BOX_SAMPLES + 4):
        bench.set_json("/api/observations", {"people": [{**person, "timestamp": t0 + index}]})
        setup.step(t0 + index)
    # A box older than the newest one (a bench clock that steps back) is not kept.
    bench.set_json("/api/observations", {"people": [{**person, "timestamp": t0}]})
    setup.step(t0 + 20)
    samples = setup.source._boxes[person["track_id"]][0]
    assert len(samples) == BOX_SAMPLES
    assert [taken for taken, _ in samples] == [t0 + 4 + index for index in range(BOX_SAMPLES)]


# ---------------------------------------------------------------- total deadline of the bench client


@pytest.mark.parametrize(
    "chunks",
    [
        # The status line and the headers, 1 byte every 0.1 s: each byte beats the socket timeout.
        [bytes([b]) for b in b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"],
        # `100 Continue` again and again: http.client skips each one and waits for the next.
        [b"HTTP/1.1 100 Continue\r\n\r\n"] * 60,
    ],
    ids=["dripping-headers", "repeated-100-continue"],
)
def test_client_total_deadline_covers_the_status_line_and_headers(chunks: list[bytes]) -> None:
    import time

    with raw_server(chunks, pause_sec=0.1) as port:
        started = time.monotonic()
        with pytest.raises(BenchError) as caught:
            BenchClient(port, timeout_sec=0.5).get_json("/api/status")
        elapsed = time.monotonic() - started
    assert caught.value.reason == "timeout"
    assert elapsed < 1.5


def test_client_refuses_a_final_interim_reply() -> None:
    reply = b"HTTP/1.1 102 Processing\r\nContent-Length: 2\r\n\r\n{}"
    with raw_server([reply], pause_sec=0.0) as port, pytest.raises(BenchError, match="status"):
        BenchClient(port, timeout_sec=0.5).get_json("/api/status")


def test_a_hung_bench_thread_reports_the_camera_offline(setup: Setup) -> None:
    setup.step(BEFORE_EVENTS)
    assert setup.source.cameras()[0].online is True
    # The source reads every 30 s: stale after 3 periods (90 s) without a finished read.
    setup.monotonic.now += 89
    assert setup.source.cameras()[0].online is True
    setup.monotonic.now += 2
    assert setup.source.cameras()[0].online is False
    setup.step(BEFORE_EVENTS + 2)
    assert setup.source.cameras()[0].online is True


# ---------------------------------------------------------------- bound of the upload queue


def test_a_full_upload_queue_sends_the_finding_without_thumbnail(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench, log_stream: io.StringIO
) -> None:
    bench.set_json(EVENTS_PATH, [])
    setup = Setup(tmp_path, inventory, log, bench.port, max_jobs=3)
    setup.step(BEFORE_EVENTS)
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    events = setup.step(AFTER_EVENTS)
    _assert_valid(events)
    findings = [e.data for e in events if e.kind == "finding"]
    assert len(findings) == 8
    assert sum(1 for f in findings if f["evidence"]["thumbnail"] is not None) == 3
    assert _kinds(events).count("evidence") == 3
    assert setup.source.withheld == {"upload_queue_full": 5}
    assert '"reason":"upload_queue_full","count":5' in log_stream.getvalue()
