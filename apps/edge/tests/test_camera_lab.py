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
from hss_edge.contract import MESSAGE_TYPES, build_topic, data_check, edge_source, event_issues, make_event
from hss_edge.log import Logger
from hss_edge.mapping import finding_id, pixel_box
from hss_edge.sources.base import SourceEvent
from hss_edge.sources.camera_lab import MAX_JSON_BYTES, BenchClient, BenchError, CameraLabSource
from hss_edge.uploader import Uploader

from conftest import PUBLISHED, FakeClock, FakeLink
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
        if "path" in event.data or "occupancy" in event.data:
            # With HSS_EDGE_DUMP_DIR set, the session also writes these messages for the TypeScript validator
            # (`validate-events.ts`): the episode closes with a path, the observations with an occupancy grid.
            envelope = make_event(type=MESSAGE_TYPES[event.kind], source=edge_source("P-11"), data=event.data, seq=1)
            PUBLISHED.append((build_topic("P-11", event.kind), json.dumps(envelope, ensure_ascii=False)))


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
    # No event is sent as a new finding. The episodes the first run left open resume or close (restart safety):
    # only `closed` messages of findings already sent come out.
    findings = [e.data for e in events if e.kind == "finding"]
    assert {f["status"] for f in findings} == {"closed"}
    assert "evidence" not in _kinds(events)
    assert len(findings) == 3  # 4 episodes were open: the one seen 12 s ago resumes, the others were seen 17 s ago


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
    assert bench.requests[-5:] == [EVENTS_PATH, "/api/anonimizacion", "/api/health", "/api/status", "/api/observations"]


def test_the_boxes_in_memory_have_a_bound_and_use_the_monotonic_clock(setup: Setup, bench: FakeBench,
                                                                     log_stream: io.StringIO) -> None:  # fmt: skip
    from hss_edge.sources.camera_lab import MAX_BOXES

    person = fixture("observations")["people"][0]
    for cycle in range(4):
        people = [{**person, "track_id": cycle * 200 + i} for i in range(200)]
        bench.set_json("/api/observations", {"people": people})
        setup.clock.now -= 3600  # the wall clock steps back: no effect on the age of a box
        setup.source.step()
    assert len(setup.source._cams["panorama"].boxes) == MAX_BOXES
    assert setup.source.boxes_dropped == 400
    assert '"msg":"camera-lab boxes capped","cameraId":"P-11-PAN-1","dropped":200' in log_stream.getvalue()
    setup.monotonic.now += 31  # older than 30 s on the monotonic clock: gone at the next sample
    bench.set_json("/api/observations", {"people": []})
    setup.source.step()
    assert setup.source._cams["panorama"].boxes == {}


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
    samples = setup.source._cams["panorama"].boxes[person["track_id"]][0]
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


# ---------------------------------------------------------------- cleared photos (evidence.fetch)


def _cleared_file(setup: Setup) -> Path:
    return setup.tmp / "camera-lab" / "cleared.json"


def _send_all(setup: Setup, bench: FakeBench) -> list[SourceEvent]:
    setup.step(BEFORE_EVENTS)
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    return setup.step(AFTER_EVENTS)


def test_a_finding_sent_with_its_thumbnail_is_cleared_and_saved(setup: Setup, bench: FakeBench) -> None:
    events = _send_all(setup, bench)
    findings = [e.data for e in events if e.kind == "finding"]
    assert len(findings) == 8
    digest = hashlib.sha256(FAKE_JPEG).hexdigest()
    saved = json.loads(_cleared_file(setup).read_text(encoding="utf-8"))
    assert saved["version"] == 1
    assert {entry["findingId"] for entry in saved["entries"]} == {f["findingId"] for f in findings}
    assert {(e["sha256"], e["bytes"]) for e in saved["entries"]} == {(digest, len(FAKE_JPEG))}
    assert all(setup.source.cleared_photo(f["findingId"]) == FAKE_JPEG for f in findings)
    # The file keeps hashes and ids, never a photo.
    assert FAKE_JPEG not in _cleared_file(setup).read_bytes()


def test_the_cleared_photos_are_loaded_again_after_a_restart(setup: Setup, bench: FakeBench) -> None:
    events = _send_all(setup, bench)
    fid = next(e.data["findingId"] for e in events if e.kind == "finding")
    setup.source.poll("2026-12-11T20:51:31.000Z")
    setup.source.stop()
    setup.source = setup.new_source()
    assert setup.source.cleared_photo(fid) == FAKE_JPEG
    assert setup.source.cleared_photo("0b6f3c1e-2d4a-4e8b-9c7d-1a2b3c4d5e6f") is None


def test_a_finding_without_a_proof_is_never_cleared(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    setup = Setup(tmp_path, inventory, log, bench.port)  # the events are listed before any proof
    events = setup.step(AFTER_EVENTS)
    findings = [e.data for e in events if e.kind == "finding"]
    assert len(findings) == 8
    assert all(setup.source.cleared_photo(f["findingId"]) is None for f in findings)
    assert not _cleared_file(setup).exists()
    assert not any(path.endswith(".jpg") for path in bench.requests)


def test_a_finding_without_a_photo_or_a_free_place_is_never_cleared(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    bench.set_json(EVENTS_PATH, [])
    setup = Setup(tmp_path, inventory, log, bench.port, max_jobs=3)
    setup.step(BEFORE_EVENTS)
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    bench.replies.pop(f"/api/epp/eventos/{fixture('eventos')[0]['id']}.jpg")
    events = setup.step(AFTER_EVENTS)
    findings = [e.data for e in events if e.kind == "finding"]
    saved = json.loads(_cleared_file(setup).read_text(encoding="utf-8"))["entries"]
    assert len(saved) == 3  # 8 findings: 1 without photo, 3 sent with it, 4 refused by the full queue
    sent = {f["findingId"] for f in findings if f["evidence"]["thumbnail"] is not None}
    assert {entry["findingId"] for entry in saved} == sent


def test_only_the_cleared_bytes_leave(setup: Setup, bench: FakeBench, log_stream: io.StringIO) -> None:
    events = _send_all(setup, bench)
    finding = next(e.data for e in events if e.kind == "finding")
    path = f"/api/epp/eventos/{fixture('eventos')[0]['id']}.jpg"
    fid = finding_id("P-11", fixture("eventos")[0]["id"])
    # Same size, other bytes (the bench drew on it, or the photo was replaced).
    bench.set(path, Reply(body=b"\xff\xd8\xff\xe0" + b"X" * (len(FAKE_JPEG) - 4), content_type="image/jpeg"))
    assert len(bench.replies[path].body) == len(FAKE_JPEG)
    assert setup.source.cleared_photo(fid) is None
    # Other size.
    bench.set(path, Reply(body=FAKE_JPEG + b"\x00", content_type="image/jpeg"))
    assert setup.source.cleared_photo(fid) is None
    # Not a JPEG, no photo any more.
    bench.set(path, Reply(body=b"<html>", content_type="text/html"))
    assert setup.source.cleared_photo(fid) is None
    bench.set(path, Reply(status=404, body=b"{}"))
    assert setup.source.cleared_photo(fid) is None
    assert log_stream.getvalue().count("cleared photo") >= 4
    assert finding["findingId"]
    # The bench is back with the cleared bytes.
    bench.set(path, Reply(body=FAKE_JPEG, content_type="image/jpeg"))
    assert setup.source.cleared_photo(fid) == FAKE_JPEG


@pytest.mark.parametrize("reply", [Reply(body=b"x", delay_sec=1.5), Reply(status=500, body=b"x")])
def test_a_bench_that_does_not_answer_raises(setup: Setup, bench: FakeBench, reply: Reply) -> None:
    _send_all(setup, bench)
    bench.set(f"/api/epp/eventos/{fixture('eventos')[0]['id']}.jpg", reply)
    with pytest.raises(BenchError):
        setup.source.cleared_photo(finding_id("P-11", fixture("eventos")[0]["id"]))


def test_a_bench_that_is_down_raises(setup: Setup, bench: FakeBench) -> None:
    _send_all(setup, bench)
    setup.port = free_port()
    setup.source = setup.new_source()
    with pytest.raises(BenchError) as caught:
        setup.source.cleared_photo(finding_id("P-11", fixture("eventos")[0]["id"]))
    assert caught.value.reason == "unreachable"


def test_a_corrupt_cleared_file_starts_empty(setup: Setup, bench: FakeBench, log_stream: io.StringIO) -> None:
    events = _send_all(setup, bench)
    fid = next(e.data["findingId"] for e in events if e.kind == "finding")
    _cleared_file(setup).write_text("{nope", encoding="utf-8")
    setup.source.stop()
    setup.source = setup.new_source()
    assert "cleared photos unreadable" in log_stream.getvalue()
    assert setup.source.cleared_photo(fid) is None


def _entry(index: int = 0, **changes: Any) -> dict[str, Any]:
    event_id = fixture("eventos")[index]["id"]
    return {
        "findingId": finding_id("P-11", event_id),
        "eventId": event_id,
        "sha256": hashlib.sha256(FAKE_JPEG).hexdigest(),
        "bytes": len(FAKE_JPEG),
        **changes,
    }


@pytest.mark.parametrize(
    "content",
    [
        [],
        {"version": 2, "entries": [_entry()]},
        {"version": 1, "entries": "x"},
        {"version": 1, "entries": [5]},
        {
            "version": 1,
            "entries": [_entry(findingId="0b6f3c1e-2d4a-4e8b-9c7d-1a2b3c4d5e6f")],
        },  # not derived from the event
        {"version": 1, "entries": [_entry(eventId="../../etc")]},
        {"version": 1, "entries": [_entry(sha256="A" * 64)]},
        {"version": 1, "entries": [_entry(sha256="a" * 63)]},
        {"version": 1, "entries": [_entry(bytes=0)]},
        {"version": 1, "entries": [_entry(bytes=1_048_577)]},
        {"version": 1, "entries": [_entry(bytes=True)]},
        {"version": 1, "entries": [_entry(bytes="9")]},
        {"version": 1, "entries": [_entry(), {"findingId": 1}]},  # a good entry beside a bad one: the file is refused
    ],
)
def test_a_cleared_file_with_a_bad_content_starts_empty(
    setup: Setup, bench: FakeBench, log_stream: io.StringIO, content: object
) -> None:
    _cleared_file(setup).write_text(json.dumps(content), encoding="utf-8")
    setup.source.stop()
    setup.source = setup.new_source()
    assert "cleared photos unreadable" in log_stream.getvalue()
    assert setup.source.cleared_photo(_entry()["findingId"]) is None
    assert not any(path.endswith(".jpg") for path in bench.requests)


def test_a_valid_cleared_file_is_loaded(setup: Setup, bench: FakeBench) -> None:
    _cleared_file(setup).write_text(json.dumps({"version": 1, "entries": [_entry(0), _entry(1)]}), encoding="utf-8")
    setup.source.stop()
    setup.source = setup.new_source()
    assert setup.source.cleared_photo(_entry(1)["findingId"]) == FAKE_JPEG


def test_the_cleared_photos_keep_only_the_newest(
    setup: Setup, bench: FakeBench, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("hss_edge.sources.camera_lab.MAX_SEEN", 3)
    events = _send_all(setup, bench)
    findings = [e.data["findingId"] for e in events if e.kind == "finding"]  # in time order, newest last
    saved = [entry["findingId"] for entry in json.loads(_cleared_file(setup).read_text(encoding="utf-8"))["entries"]]
    assert saved == findings[-3:]
    assert setup.source.cleared_photo(findings[0]) is None
    assert setup.source.cleared_photo(findings[-1]) == FAKE_JPEG
    # The bound also applies at load.
    _cleared_file(setup).write_text(
        json.dumps({"version": 1, "entries": [_entry(i) for i in range(5)]}), encoding="utf-8"
    )
    setup.source.stop()
    setup.source = setup.new_source()
    assert setup.source.cleared_photo(_entry(0)["findingId"]) is None
    assert setup.source.cleared_photo(_entry(4)["findingId"]) == FAKE_JPEG


def test_the_cleared_file_is_saved_before_the_event_ids(setup: Setup, bench: FakeBench) -> None:
    _send_all(setup, bench)  # no `poll()` after the cycle: `seen.json` does not exist yet
    assert _cleared_file(setup).exists()
    assert not (setup.tmp / "camera-lab" / "seen.json").exists()


# ---------------------------------------------------------------- episodes (ADR 0034)


def alarm(number: int, track: int | None, at: float, kind: str = "casco", camera: str = "panorama") -> dict[str, Any]:
    """A bench event as `/api/epp/eventos` lists it. The bench re-arms an alarm every second or so."""
    return {"id": f"{number:012x}", "kind": kind, "camera": camera, "track_id": track, "zone": None, "t": at,
            "wall_time": "2026-12-11T20:51:20+00:00", "vehicle_id": None, "distance": None}  # fmt: skip


def crowd(bench: FakeBench, people: dict[int, tuple[float, float, str]], vest: str = "yes",
          path: str = "/api/observations") -> None:  # fmt: skip
    """`/api/observations` (or the `path` of another camera) with people `track -> (x, y, helmet)`. Boxes are 0.06 x
    0.3 of the frame."""
    items = [{"track_id": track, "bbox": [x, y, 0.06, 0.3], "helmet": helmet, "vest": vest}
             for track, (x, y, helmet) in people.items()]  # fmt: skip
    bench.set_json(path, {"timestamp": 0, "people": items})


class Alarms:
    """The event list of the bench: new alarms go first, at most 100 are listed."""

    def __init__(self, bench: FakeBench) -> None:
        self.bench = bench
        self.count = 0
        self.listed: list[dict[str, Any]] = []

    def raise_for(self, tracks: list[int], at: float, kind: str = "casco") -> None:
        for track in tracks:
            self.count += 1
            self.listed.insert(0, alarm(self.count, track, at, kind))
        self.listed = self.listed[:100]
        self.bench.set_json(EVENTS_PATH, self.listed)


def findings_of(events: list[SourceEvent]) -> list[dict[str, Any]]:
    return [e.data for e in events if e.kind == "finding"]


@pytest.fixture
def lone(tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench) -> Setup:
    """A source without uploader: the episodes do not depend on the photo."""
    bench.set_json(EVENTS_PATH, [])
    crowd(bench, {})
    return Setup(tmp_path, inventory, log, bench.port, upload=False)


def test_six_people_without_helmets_are_six_findings_not_one_per_alarm(lone: Setup, bench: FakeBench) -> None:
    lone.step(BEFORE_EVENTS)
    people = {track: (0.1 + 0.13 * track, 0.5, "no") for track in range(1, 7)}
    crowd(bench, people)
    alarms = Alarms(bench)
    opened: list[dict[str, Any]] = []
    for cycle in range(20):  # 40 s, an alarm for each person every cycle
        at = AFTER_EVENTS + 2 * cycle
        alarms.raise_for(list(people), at - 1)
        events = lone.step(at)
        _assert_valid(events)
        opened += findings_of(events)
    assert len(opened) == 6
    assert {f["status"] for f in opened} == {"open"} and {f["closedAt"] for f in opened} == {None}
    assert len({f["findingId"] for f in opened}) == 6
    # Everybody leaves: 6 closed messages, the same findings, 15 s after the last sighting.
    crowd(bench, {})
    closed: list[dict[str, Any]] = []
    for cycle in range(12):
        closed += findings_of(lone.step(AFTER_EVENTS + 40 + 2 * cycle))
    assert sorted(f["findingId"] for f in closed) == sorted(f["findingId"] for f in opened)
    assert {f["status"] for f in closed} == {"closed"}
    last_seen = AFTER_EVENTS + 38
    assert {f["closedAt"] for f in closed} == {mapping_iso(last_seen)}
    assert all(len(f["path"]) == 1 for f in closed)  # nobody moved: the start point only
    # The closed message is the open one again: nothing else changes.
    by_id = {f["findingId"]: f for f in opened}
    for finding in closed:
        original = by_id[finding["findingId"]]
        assert {k: v for k, v in finding.items() if k not in ("status", "closedAt", "path")} == {
            k: v for k, v in original.items() if k not in ("status", "closedAt")
        }


def mapping_iso(at: float) -> str:
    from hss_edge.mapping import epoch_to_iso

    return epoch_to_iso(at)


def test_a_renumbered_person_stays_in_its_episode_and_the_path_is_continuous(lone: Setup, bench: FakeBench) -> None:
    lone.step(BEFORE_EVENTS)
    alarms = Alarms(bench)
    track = 1
    sent: list[dict[str, Any]] = []
    for cycle in range(12):
        at = AFTER_EVENTS + 2 * cycle
        if cycle == 5:
            track = 9  # the tracker gives the person another number
        crowd(bench, {track: (0.2 + 0.03 * cycle, 0.5, "no")})
        alarms.raise_for([track], at - 1)
        sent += findings_of(lone.step(at))
    assert [f["status"] for f in sent] == ["open"]
    # The person puts the helmet on: one closed message with the whole route, 2 tracks long.
    for cycle in range(12, 18):
        crowd(bench, {track: (0.2 + 0.03 * cycle, 0.5, "yes")})
        sent += findings_of(lone.step(AFTER_EVENTS + 2 * cycle))
    assert [f["status"] for f in sent] == ["open", "closed"]
    closed = sent[1]
    assert closed["findingId"] == sent[0]["findingId"]
    xs = [p["x"] for p in closed["path"]]
    assert len(xs) >= 10 and xs == sorted(xs)
    assert closed["closedAt"] == mapping_iso(AFTER_EVENTS + 24)  # the first sample with the helmet
    _assert_valid([SourceEvent("finding", closed, closed["closedAt"])])


def test_the_same_person_without_the_helmet_again_is_a_new_finding(lone: Setup, bench: FakeBench) -> None:
    lone.step(BEFORE_EVENTS)
    alarms = Alarms(bench)
    sent: list[dict[str, Any]] = []
    for cycle, helmet in enumerate(["no"] * 3 + ["yes"] * 5 + ["no"] * 4):
        at = AFTER_EVENTS + 2 * cycle
        crowd(bench, {3: (0.4, 0.5, helmet)})
        if helmet == "no":
            alarms.raise_for([3], at - 0.5)
        sent += findings_of(lone.step(at))
    assert [f["status"] for f in sent] == ["open", "closed", "open"]
    assert sent[0]["findingId"] != sent[2]["findingId"]


def test_the_bench_alarms_older_than_the_end_of_the_episode_do_not_reopen_it(lone: Setup, bench: FakeBench) -> None:
    lone.step(BEFORE_EVENTS)
    alarms = Alarms(bench)
    sent: list[dict[str, Any]] = []
    for cycle in range(9):
        at = AFTER_EVENTS + 2 * cycle
        crowd(bench, {3: (0.4, 0.5, "no" if cycle < 2 else "yes")})
        if cycle < 2:
            alarms.raise_for([3], at - 0.5)
        sent += findings_of(lone.step(at))
    assert [f["status"] for f in sent] == ["open", "closed"]
    # An alarm of before the helmet shows up late in the list (a restart of the bench, a slow read): stale.
    alarms.raise_for([3], AFTER_EVENTS + 1)
    assert findings_of(lone.step(AFTER_EVENTS + 18)) == []


def test_other_kinds_and_events_without_a_track_are_still_one_closed_finding_each(
    lone: Setup, bench: FakeBench
) -> None:
    lone.step(BEFORE_EVENTS)
    bench.set_json(EVENTS_PATH, [*fixture("eventos"), alarm(0xAB, None, AFTER_EVENTS - 3)])
    sent = findings_of(lone.step(AFTER_EVENTS))
    by_type = {}
    for finding in sent:
        by_type.setdefault(finding["eventTypeId"], []).append(finding["status"])
    assert by_type["restricted_zone_entry"] == ["closed"] * 3
    assert by_type["phone_in_prohibited_zone"] == ["closed"]
    assert sorted(by_type["no_helmet"]) == ["closed", "open", "open"]  # the one without a track is closed
    assert sorted(by_type["no_vest"]) == ["open", "open"]
    assert all(f["closedAt"] == f["capturedAt"] for f in sent if f["status"] == "closed")


def test_the_episodes_are_saved_and_a_restart_resumes_them(lone: Setup, bench: FakeBench) -> None:
    lone.step(BEFORE_EVENTS)
    alarms = Alarms(bench)
    crowd(bench, {5: (0.4, 0.5, "no")})
    alarms.raise_for([5], AFTER_EVENTS - 1)
    (opened,) = findings_of(lone.step(AFTER_EVENTS))
    lone.source.stop()
    saved = (lone.tmp / "camera-lab" / "episodes.json").read_text(encoding="utf-8")
    assert opened["findingId"] in saved and "track" not in saved.lower()
    # Restart 4 s later: the episode resumes and the person comes back with another number.
    lone.clock.now = AFTER_EVENTS + 4
    lone.source = lone.new_source()
    crowd(bench, {8: (0.41, 0.5, "no")})
    alarms.raise_for([8], AFTER_EVENTS + 4)
    assert findings_of(lone.step(AFTER_EVENTS + 6)) == []
    for cycle in range(4):
        crowd(bench, {8: (0.41, 0.5, "yes")})
        sent = findings_of(lone.step(AFTER_EVENTS + 8 + 2 * cycle))
    assert [(f["findingId"], f["status"]) for f in sent] == [(opened["findingId"], "closed")]


def test_a_restart_after_the_exit_time_closes_the_episode_at_once(lone: Setup, bench: FakeBench) -> None:
    lone.step(BEFORE_EVENTS)
    crowd(bench, {5: (0.4, 0.5, "no")})
    Alarms(bench).raise_for([5], AFTER_EVENTS - 1)
    (opened,) = findings_of(lone.step(AFTER_EVENTS))
    lone.source.stop()
    lone.clock.now = AFTER_EVENTS + 120
    lone.source = lone.new_source()
    (closed,) = findings_of(lone.source.poll("2026-12-11T20:53:30.000Z"))
    assert (closed["findingId"], closed["status"]) == (opened["findingId"], "closed")
    assert closed["closedAt"] == opened["capturedAt"]  # last seen when the event was handled
    # Closed and handed to the agent: a second restart does not send it again.
    lone.source.poll("2026-12-11T20:53:31.000Z")
    lone.source.step()
    lone.source.stop()
    lone.source = lone.new_source()
    assert findings_of(lone.source.poll("2026-12-11T20:53:32.000Z")) == []


def test_a_closed_message_not_taken_by_the_agent_is_sent_again_after_a_restart(lone: Setup, bench: FakeBench) -> None:
    lone.step(BEFORE_EVENTS)
    crowd(bench, {5: (0.4, 0.5, "no")})
    Alarms(bench).raise_for([5], AFTER_EVENTS - 1)
    lone.step(AFTER_EVENTS)
    crowd(bench, {})
    lone.clock.now = AFTER_EVENTS + 20
    lone.source.step()  # the episode closes; the process dies before `poll`
    lone.source.stop()
    lone.source = lone.new_source()
    (closed,) = findings_of(lone.source.poll("2026-12-11T20:53:30.000Z"))
    assert closed["status"] == "closed"


def test_a_corrupt_episodes_file_starts_empty(setup: Setup, log_stream: io.StringIO) -> None:
    setup.source.stop()  # `stop` saves the episodes: write the bad file after it
    (setup.tmp / "camera-lab" / "episodes.json").write_text('{"version":1,"episodes":[7]}', encoding="utf-8")
    setup.source = setup.new_source()
    assert "episodes unreadable" in log_stream.getvalue()
    assert findings_of(setup.source.poll("2026-12-11T20:53:30.000Z")) == []


def test_without_a_usable_proof_the_observations_are_not_read_and_the_episodes_close(
    lone: Setup, bench: FakeBench
) -> None:
    lone.step(BEFORE_EVENTS)
    crowd(bench, {5: (0.4, 0.5, "no")})
    Alarms(bench).raise_for([5], AFTER_EVENTS - 1)
    (opened,) = findings_of(lone.step(AFTER_EVENTS))
    bench.set_json("/api/anonimizacion", {"source": "visionkit", "method": "blur", "state": "Error en panorama: x"})
    before = len(bench.requests)
    sent: list[dict[str, Any]] = []
    for cycle in range(1, 9):
        sent += findings_of(lone.step(AFTER_EVENTS + 2 * cycle))
    assert "/api/observations" not in bench.requests[before:]
    assert [(f["findingId"], f["status"]) for f in sent] == [(opened["findingId"], "closed")]


def test_a_bench_that_is_down_closes_the_episodes_too(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> None:
    with running_bench() as bench:
        bench.set_json(EVENTS_PATH, [])
        crowd(bench, {5: (0.4, 0.5, "no")})
        lone = Setup(tmp_path, inventory, log, bench.port, upload=False)
        lone.step(BEFORE_EVENTS)
        Alarms(bench).raise_for([5], AFTER_EVENTS - 1)
        (opened,) = findings_of(lone.step(AFTER_EVENTS))
    sent = findings_of(lone.step(AFTER_EVENTS + 20))
    assert [(f["findingId"], f["status"]) for f in sent] == [(opened["findingId"], "closed")]


def test_no_person_number_in_the_episodes_messages_or_logs(
    lone: Setup, bench: FakeBench, log_stream: io.StringIO
) -> None:
    lone.step(BEFORE_EVENTS)
    alarms = Alarms(bench)
    published: list[SourceEvent] = []
    for cycle in range(14):
        at = AFTER_EVENTS + 2 * cycle
        crowd(bench, {4242: (0.2 + 0.02 * cycle, 0.5, "no" if cycle < 8 else "yes")})
        if cycle < 8:
            alarms.raise_for([4242], at - 1)
        published += lone.step(at)
    assert [f["status"] for f in findings_of(published)] == ["open", "closed"]
    text = json.dumps([e.data for e in published]) + log_stream.getvalue()
    assert "4242" not in text
    assert "4242" not in (lone.tmp / "camera-lab" / "episodes.json").read_text(encoding="utf-8")
    _assert_valid(published)


def test_an_open_finding_keeps_its_photo_and_the_cleared_photo_can_be_fetched(setup: Setup, bench: FakeBench) -> None:
    setup.step(BEFORE_EVENTS)
    crowd(bench, {2: (0.1512, 0.6, "no")})
    bench.set_json(EVENTS_PATH, [fixture("eventos")[1]])  # casco, track 2
    events = setup.step(AFTER_EVENTS)
    (finding,) = findings_of(events)
    assert finding["status"] == "open" and finding["evidence"]["thumbnail"] is not None
    assert _kinds(events) == ["finding", "evidence"]
    assert setup.source.cleared_photo(finding["findingId"]) == FAKE_JPEG


def test_the_observations_carry_the_anonymous_occupancy_of_the_period(setup: Setup, bench: FakeBench) -> None:
    boundary = 1_797_022_320.0
    setup.step(BEFORE_EVENTS)
    setup.step(boundary)
    setup.step(boundary + 30)
    events = setup.step(boundary + 60)
    (obs,) = [e.data for e in events if e.kind == "obs"]
    assert data_check("obs", obs) == []
    occupancy = obs["occupancy"]
    assert (occupancy["cameraId"], occupancy["cols"], occupancy["rows"]) == ("P-11-PAN-1", 32, 10)
    assert occupancy["frame"] == {"width": 1280, "height": 720}
    # 4 people in 3 samples. The first person has its feet at (0.7276, 0.85): column 23, row 8.
    assert sum(occupancy["cells"]) == 12
    assert occupancy["cells"][8 * 32 + 23] == 3
    # The next period starts from zero.
    setup.step(boundary + 90)
    (next_obs,) = [e.data for e in setup.step(boundary + 120) if e.kind == "obs"]
    assert sum(next_obs["occupancy"]["cells"]) == 8


# ---------------------------------------------------------------- 2 cameras: the panorama and the PTZ

PTZ_OBSERVATIONS = "/ptz/api/observations"
PTZ_STATUS = "/ptz/api/status"


@pytest.fixture
def duo(tmp_path: Path, inventory_ptz: dict[str, Any], log: Logger, bench: FakeBench) -> Setup:
    """A point with the panorama and a PTZ, against a bench with both. No events yet."""
    bench.enable_ptz()
    bench.set_json(EVENTS_PATH, [])
    return Setup(tmp_path, inventory_ptz, log, bench.port)


def _list(bench: FakeBench, events: list[dict[str, Any]]) -> None:
    """The event list of the bench, with a photo for each event (the fake bench only has the ones of the fixture)."""
    for event in events:
        bench.replies.setdefault(
            f"/api/epp/eventos/{event['id']}.jpg", Reply(body=FAKE_JPEG, content_type="image/jpeg")
        )
    bench.set_json(EVENTS_PATH, events)


def _ptz_event(number: int = 0x200, track: int | None = 7, at: float = AFTER_EVENTS - 3, kind: str = "casco") -> Any:
    return alarm(number, track, at, kind, camera="ptz")


def test_both_cameras_are_reported_online_with_their_own_health_event(duo: Setup) -> None:
    events = duo.step(BEFORE_EVENTS)
    assert sorted((e.data["cameraId"], e.data["status"]) for e in events if e.kind == "health") == [
        ("P-11-PAN-1", "ok"),
        ("P-11-PTZ-1", "ok"),
    ]
    _assert_valid(events)
    assert [(c.camera_id, c.online) for c in duo.source.cameras()] == [("P-11-PAN-1", True), ("P-11-PTZ-1", True)]


def test_the_ptz_is_read_from_its_own_mount_of_the_bench(duo: Setup, bench: FakeBench) -> None:
    duo.step(BEFORE_EVENTS)
    assert PTZ_STATUS in bench.requests and PTZ_OBSERVATIONS in bench.requests
    # The PTZ app has no anonymization route: the global states are read once for both cameras.
    assert "/ptz/api/anonimizacion" not in bench.requests and "/ptz/api/health" not in bench.requests
    assert bench.requests.count("/api/anonimizacion") == 1 and bench.requests.count("/api/health") == 1


def test_a_point_without_a_ptz_never_reads_the_ptz_mount(setup: Setup, bench: FakeBench) -> None:
    bench.enable_ptz()
    setup.step(BEFORE_EVENTS)
    bench.set_json(EVENTS_PATH, [_ptz_event()])
    assert [e for e in setup.step(AFTER_EVENTS) if e.kind == "finding"] == []
    assert setup.source.dropped == 1
    assert not any(path.startswith("/ptz") for path in bench.requests)
    assert [c.camera_id for c in setup.source.cameras()] == ["P-11-PAN-1"]


def test_a_ptz_event_is_a_finding_of_the_ptz_with_its_own_frame_and_photo(duo: Setup, bench: FakeBench) -> None:
    duo.step(BEFORE_EVENTS)
    crowd(bench, {7: (0.5, 0.4, "no")}, path=PTZ_OBSERVATIONS)
    event = _ptz_event()
    _list(bench, [event])
    events = duo.step(AFTER_EVENTS)
    _assert_valid(events)
    (finding,) = findings_of(events)
    assert (finding["cameraId"], finding["eventTypeId"], finding["status"]) == ("P-11-PTZ-1", "no_helmet", "open")
    assert finding["frame"] == {"width": 2592, "height": 1944}
    assert finding["boxes"] == [{"kind": "person", "bbox": [1296, 778, 156, 583]}]
    assert finding["evidence"]["thumbnail"] is not None
    (manifest,) = [e.data for e in events if e.kind == "evidence"]
    assert manifest["cameraId"] == "P-11-PTZ-1" and manifest["findingId"] == finding["findingId"]
    # The photo of an event is global (`/api/epp/eventos/{id}.jpg`): the PTZ one too.
    assert f"/api/epp/eventos/{event['id']}.jpg" in bench.requests


def test_the_photo_needs_the_anonymization_of_the_camera_of_the_event(duo: Setup, bench: FakeBench) -> None:
    duo.step(BEFORE_EVENTS)
    health = fixture("health")
    health["camaras"]["ptz"] = {"anonimizada": False, "error_anonimizacion": None}
    bench.set_json("/api/health", health)
    panorama, ptz = fixture("eventos")[0], _ptz_event()
    _list(bench, [ptz, panorama])
    events = duo.step(AFTER_EVENTS)
    # The PTZ goes offline (no video leaves it) and its photo stays on the edge; the panorama is not affected.
    assert [(e.data["cameraId"], e.data["status"]) for e in events if e.kind == "health"] == [("P-11-PTZ-1", "down")]
    findings = {f["cameraId"]: f for f in findings_of(events)}
    assert findings["P-11-PTZ-1"]["evidence"]["thumbnail"] is None
    assert findings["P-11-PAN-1"]["evidence"]["thumbnail"] is not None
    assert [e.data["cameraId"] for e in events if e.kind == "evidence"] == ["P-11-PAN-1"]
    assert not any(p == f"/api/epp/eventos/{ptz['id']}.jpg" for p in bench.requests)
    assert duo.source.withheld == {"anonymization_not_confirmed": 1}


@pytest.mark.parametrize("drawings_on", ["ptz", "panorama"])
def test_each_camera_has_its_own_drawings_switch(duo: Setup, bench: FakeBench, drawings_on: str) -> None:
    duo.step(BEFORE_EVENTS)
    path = PTZ_STATUS if drawings_on == "ptz" else "/api/status"
    bench.set_json(path, {**fixture("status"), "overlays": True})
    panorama, ptz = fixture("eventos")[0], _ptz_event()
    _list(bench, [ptz, panorama])
    events = duo.step(AFTER_EVENTS)
    findings = {f["cameraId"]: f for f in findings_of(events)}
    with_drawings, clean = ("P-11-PTZ-1", "P-11-PAN-1") if drawings_on == "ptz" else ("P-11-PAN-1", "P-11-PTZ-1")
    assert findings[with_drawings]["evidence"]["thumbnail"] is None
    assert findings[clean]["evidence"]["thumbnail"] is not None
    assert duo.source.withheld == {"drawings_not_confirmed_off": 1}
    assert [e.data["cameraId"] for e in events if e.kind == "evidence"] == [clean]


def test_the_ptz_drawings_proof_is_not_the_one_of_the_panorama(duo: Setup, bench: FakeBench) -> None:
    # The drawings of the PTZ turned on and off again between 2 reads: its proof restarts, the panorama keeps its own.
    duo.step(BEFORE_EVENTS)
    bench.set_json(PTZ_STATUS, {**fixture("status"), "overlays": True})
    duo.step(BEFORE_EVENTS + 2)
    bench.set_json(PTZ_STATUS, {**fixture("status"), "overlays": False})
    panorama = {**fixture("eventos")[1], "t": BEFORE_EVENTS + 3}
    _list(bench, [_ptz_event(at=BEFORE_EVENTS + 3), panorama])
    events = duo.step(BEFORE_EVENTS + 4)
    findings = {f["cameraId"]: f for f in findings_of(events)}
    assert findings["P-11-PTZ-1"]["evidence"]["thumbnail"] is None
    assert findings["P-11-PAN-1"]["evidence"]["thumbnail"] is not None
    assert set(duo.source._clean_since) == {"panorama", "ptz"}


def test_the_ptz_that_does_not_answer_is_the_only_camera_offline(
    duo: Setup, bench: FakeBench, log_stream: io.StringIO
) -> None:
    duo.step(BEFORE_EVENTS)
    bench.set_json(PTZ_STATUS, {"detail": "Not Found"}, status=404)
    down = duo.step(BEFORE_EVENTS + 2)
    assert [(e.data["cameraId"], e.data["status"], e.data["reason"]) for e in down if e.kind == "health"] == [
        ("P-11-PTZ-1", "down", "video_loss")
    ]
    assert [(c.camera_id, c.online) for c in duo.source.cameras()] == [("P-11-PAN-1", True), ("P-11-PTZ-1", False)]
    assert set(duo.source._anonymized_since) == {"panorama"} and set(duo.source._clean_since) == {"panorama"}
    assert '"reason":"bench_status"' in log_stream.getvalue()
    assert duo.step(BEFORE_EVENTS + 4) == []  # no repeated health while it stays down
    bench.set_json(PTZ_STATUS, {**fixture("status"), "resolution": [2592, 1944]})
    up = duo.step(BEFORE_EVENTS + 6)
    assert [(e.data["cameraId"], e.data["status"]) for e in up if e.kind == "health"] == [("P-11-PTZ-1", "ok")]


def test_no_video_of_the_ptz_reports_only_the_ptz_offline(
    duo: Setup, bench: FakeBench, log_stream: io.StringIO
) -> None:
    duo.step(BEFORE_EVENTS)
    bench.set_json(PTZ_STATUS, {"state": "no_signal", "resolution": None})
    events = duo.step(BEFORE_EVENTS + 2)
    assert [(e.data["cameraId"], e.data["status"]) for e in events if e.kind == "health"] == [("P-11-PTZ-1", "down")]
    assert '"reason":"video_no_signal"' in log_stream.getvalue()


def test_a_bench_that_is_down_reports_both_cameras_offline(
    tmp_path: Path, inventory_ptz: dict[str, Any], log: Logger
) -> None:
    with running_bench() as bench:
        bench.enable_ptz()
        bench.set_json(EVENTS_PATH, [])
        duo = Setup(tmp_path, inventory_ptz, log, bench.port)
        assert len([e for e in duo.step(BEFORE_EVENTS) if e.kind == "health"]) == 2
    down = duo.step(BEFORE_EVENTS + 2)
    assert sorted((e.data["cameraId"], e.data["status"]) for e in down) == [
        ("P-11-PAN-1", "down"),
        ("P-11-PTZ-1", "down"),
    ]
    assert [c.online for c in duo.source.cameras()] == [False, False]
    assert duo.source._anonymized_since == {} and duo.source._clean_since == {}


def test_each_camera_sends_the_observations_and_the_occupancy_of_its_own_zone(duo: Setup, bench: FakeBench) -> None:
    boundary = 1_797_022_320.0
    crowd(bench, {9: (0.5, 0.4, "no")}, vest="yes", path=PTZ_OBSERVATIONS)
    duo.step(BEFORE_EVENTS)
    duo.step(boundary)
    duo.step(boundary + 30)
    events = duo.step(boundary + 60)
    _assert_valid(events)
    by_zone = {e.data["zoneId"]: e.data for e in events if e.kind == "obs"}
    assert set(by_zone) == {"Z-P11-MON", "Z-P11-PTZ"}
    pan, ptz = by_zone["Z-P11-MON"], by_zone["Z-P11-PTZ"]
    assert (pan["observations"], pan["occupancy"]["cameraId"]) == (4, "P-11-PAN-1")
    assert pan["occupancy"]["frame"] == {"width": 1280, "height": 720}
    # The PTZ counts its own person only: nothing of the panorama enters its zone or its grid.
    assert (ptz["observations"], ptz["noHelmet"], ptz["compliant"], ptz["dataGap"]) == (1, 1, 0, False)
    assert ptz["occupancy"]["cameraId"] == "P-11-PTZ-1"
    assert ptz["occupancy"]["frame"] == {"width": 2592, "height": 1944}
    # The feet at (0.53, 0.7): column 16, row 7. 3 samples.
    assert sum(ptz["occupancy"]["cells"]) == 3 and ptz["occupancy"]["cells"][7 * 32 + 16] == 3


def test_a_zone_of_both_cameras_is_observed_once(
    tmp_path: Path, inventory_ptz: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    boundary = 1_797_022_320.0
    inventory_ptz["zones"] = [z for z in inventory_ptz["zones"] if z["zoneId"] != "Z-P11-PTZ"]
    inventory_ptz["zones"][0]["cameraIds"] = ["P-11-PAN-1", "P-11-PTZ-1"]
    bench.enable_ptz()
    bench.set_json(EVENTS_PATH, [])
    duo = Setup(tmp_path, inventory_ptz, log, bench.port)
    duo.step(BEFORE_EVENTS)
    duo.step(boundary)
    duo.step(boundary + 30)
    obs = [e.data for e in duo.step(boundary + 60) if e.kind == "obs"]
    assert [(o["zoneId"], o["occupancy"]["cameraId"]) for o in obs] == [("Z-P11-MON", "P-11-PAN-1")]


def test_each_camera_has_its_own_episodes_and_the_same_track_number_never_joins_them(
    duo: Setup, bench: FakeBench, log_stream: io.StringIO
) -> None:
    duo.step(BEFORE_EVENTS)
    # The track number 3 exists on both cameras: they are different people in different spaces.
    crowd(bench, {3: (0.4, 0.5, "no")})
    crowd(bench, {3: (0.2, 0.5, "no")}, path=PTZ_OBSERVATIONS)
    bench.set_json(EVENTS_PATH, [alarm(0x202, 3, AFTER_EVENTS - 1, camera="ptz"), alarm(0x101, 3, AFTER_EVENTS - 1)])
    opened = findings_of(duo.step(AFTER_EVENTS))
    assert {f["cameraId"]: (f["status"], f["frame"]["width"]) for f in opened} == {
        "P-11-PAN-1": ("open", 1280),
        "P-11-PTZ-1": ("open", 2592),
    }
    assert len({f["findingId"] for f in opened}) == 2
    # The person of the panorama puts the helmet on; the one of the PTZ does not: only the panorama episode closes.
    sent: list[dict[str, Any]] = []
    for cycle in range(5):
        crowd(bench, {3: (0.4, 0.5, "yes")})
        sent += findings_of(duo.step(AFTER_EVENTS + 2 + 2 * cycle))
    assert [(f["cameraId"], f["status"]) for f in sent] == [("P-11-PAN-1", "closed")]
    assert len(duo.source._cams["panorama"].episodes) == 0 and len(duo.source._cams["ptz"].episodes) == 1
    # A person without the item on the PTZ stays in the PTZ episode: it never makes a second finding.
    assert findings_of(duo.step(AFTER_EVENTS + 14)) == []
    assert all(data_check("finding", f) == [] for f in sent)


def test_the_episodes_of_each_camera_are_saved_in_their_own_file_without_any_track_number(
    duo: Setup, bench: FakeBench, log_stream: io.StringIO
) -> None:
    duo.step(BEFORE_EVENTS)
    crowd(bench, {4242: (0.4, 0.5, "no")})
    crowd(bench, {4343: (0.2, 0.5, "no")}, path=PTZ_OBSERVATIONS)
    bench.set_json(
        EVENTS_PATH, [alarm(0x302, 4343, AFTER_EVENTS - 1, camera="ptz"), alarm(0x301, 4242, AFTER_EVENTS - 1)]
    )
    opened = {f["cameraId"]: f for f in findings_of(duo.step(AFTER_EVENTS))}
    duo.source.stop()
    folder = duo.tmp / "camera-lab"
    pan_file = (folder / "episodes.json").read_text(encoding="utf-8")
    ptz_file = (folder / "episodes-ptz.json").read_text(encoding="utf-8")
    assert opened["P-11-PAN-1"]["findingId"] in pan_file and opened["P-11-PTZ-1"]["findingId"] not in pan_file
    assert opened["P-11-PTZ-1"]["findingId"] in ptz_file and opened["P-11-PAN-1"]["findingId"] not in ptz_file
    assert not any(number in pan_file + ptz_file + log_stream.getvalue() for number in ("4242", "4343"))
    # A restart resumes each camera with its own episode, and closes both once nobody is seen any more.
    duo.clock.now = AFTER_EVENTS + 120
    duo.source = duo.new_source()
    closed = findings_of(duo.source.poll("2026-12-11T20:53:30.000Z"))
    assert sorted((f["cameraId"], f["status"]) for f in closed) == [("P-11-PAN-1", "closed"), ("P-11-PTZ-1", "closed")]


def test_a_panorama_only_point_keeps_the_panorama_file_name_of_the_episodes(lone: Setup, bench: FakeBench) -> None:
    lone.step(BEFORE_EVENTS)
    crowd(bench, {5: (0.4, 0.5, "no")})
    Alarms(bench).raise_for([5], AFTER_EVENTS - 1)
    findings_of(lone.step(AFTER_EVENTS))
    lone.source.stop()
    assert (lone.tmp / "camera-lab" / "episodes.json").exists()
    assert not (lone.tmp / "camera-lab" / "episodes-ptz.json").exists()


def test_the_agent_publishes_both_cameras_with_valid_messages(duo: Setup, bench: FakeBench) -> None:
    from hss_edge.outbox import Outbox

    link = FakeLink()
    clock = FakeClock()
    agent = Agent(
        point_id="P-11",
        inventory=duo.inventory,
        heartbeat_sec=60,
        link=link,
        source=duo.source,
        outbox=Outbox(duo.tmp / "outbox", duo.log),
        log=duo.log,
        clock=clock.now,
        monotonic=clock.monotonic,
    )
    agent.start()
    link.connect()
    duo.clock.now = BEFORE_EVENTS
    duo.source.step()
    agent.tick()
    crowd(bench, {7: (0.5, 0.4, "no")}, path=PTZ_OBSERVATIONS)
    _list(bench, [_ptz_event(), *fixture("eventos")])
    for at in (AFTER_EVENTS, 1_797_022_320.0, 1_797_022_350.0, 1_797_022_380.0):
        duo.clock.now = at
        duo.source.step()
        clock.advance(1)
        agent.tick()
    agent.shutdown()
    for topic, event, *_ in link.published:
        assert event_issues(topic, event) == [], topic
    state = [event["data"] for topic, event, *_ in link.published if topic.endswith("/state")]
    assert state[0]["cameras"] == [
        {"cameraId": "P-11-PAN-1", "online": True},
        {"cameraId": "P-11-PTZ-1", "online": True},
    ]
    findings = [event["data"] for topic, event, *_ in link.published if topic.endswith("/evt/finding")]
    assert {f["cameraId"] for f in findings} == {"P-11-PAN-1", "P-11-PTZ-1"}
    obs = [event["data"] for topic, event, *_ in link.published if topic.endswith("/obs")]
    assert {o["occupancy"]["cameraId"] for o in obs if "occupancy" in o} == {"P-11-PAN-1", "P-11-PTZ-1"}
    assert "track" not in json.dumps([event for _, event, *_ in link.published]).lower()
