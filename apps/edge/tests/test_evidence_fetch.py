"""Command `evidence.fetch` (`evidence_fetch.py`): the JPEG frame reader, the handler and the whole path from a signed
command to the upload. No broker, no network: the bench is the local fake of `fake_bench.py`."""

from __future__ import annotations

import hashlib
import io
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from hss_edge.commands import HEADER_B64, Commands, CommandVerifier, Outcome, _b64url, signing_input
from hss_edge.contract import build_topic, encode_event, event_issues, make_event
from hss_edge.contract.envelope import command_type, iso_to_epoch_ms
from hss_edge.contract.validate import response_issues
from hss_edge.evidence_fetch import MAX_JPEG_SEGMENTS, EvidenceFetch, jpeg_frame
from hss_edge.log import Logger
from hss_edge.mapping import finding_id
from hss_edge.sources.camera_lab import BenchError
from test_camera_lab import AFTER_EVENTS, BEFORE_EVENTS, EVENTS_PATH, Setup

from conftest import Harness
from fake_bench import FakeBench, Reply, fixture, running_bench

NOW_MS = iso_to_epoch_ms("2026-12-15T15:00:05.000Z")
FINDING = "0b6f3c1e-2d4a-4e8b-9c7d-1a2b3c4d5e6f"
JTI = "11111111-2222-4333-8444-555555555557"


# ------------------------------------------------------------------ JPEG builder


def _segment(marker: int, body: bytes) -> bytes:
    return bytes([0xFF, marker]) + (len(body) + 2).to_bytes(2, "big") + body


def _sof_body(width: int, height: int, components: int = 3, precision: int = 8) -> bytes:
    table = b"".join(bytes([index + 1, 0x11, 0]) for index in range(components))
    return bytes([precision]) + height.to_bytes(2, "big") + width.to_bytes(2, "big") + bytes([components]) + table


def make_jpeg(width: int, height: int, *, sof: int = 0xC0, before: bytes = b"", components: int = 3) -> bytes:
    """A small JPEG skeleton: the markers of a real file, an entropy stream of filler. Not an image of anything."""
    scan = _segment(0xDA, bytes([components]) + b"\x01\x00" * components + b"\x00\x3f\x00")
    return (
        b"\xff\xd8"
        + _segment(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
        + before
        + _segment(sof, _sof_body(width, height, components))
        + scan
        + b"simulated-entropy-stream"
        + b"\xff\xd9"
    )


# ------------------------------------------------------------------ the frame of a JPEG


@pytest.mark.parametrize("sof", [0xC0, 0xC1, 0xC2])
def test_the_frame_comes_from_the_first_sof_marker(sof: int) -> None:
    assert jpeg_frame(make_jpeg(1920, 1080, sof=sof)) == (1920, 1080)


@pytest.mark.parametrize(
    ("data", "frame"),
    [
        (make_jpeg(640, 480, components=1), (640, 480)),
        (make_jpeg(16384, 16384), (16384, 16384)),
        (make_jpeg(1, 1), (1, 1)),
        # Segments before the frame header: DQT, COM, a second APPn.
        (make_jpeg(800, 600, before=_segment(0xDB, b"\x00" * 65) + _segment(0xFE, b"x" * 300)), (800, 600)),
        # Fill bytes before a marker, and a marker without length (TEM).
        (make_jpeg(800, 600, before=b"\xff\xff\xff\xe1\x00\x04ab\xff\x01"), (800, 600)),
    ],
)
def test_the_frame_of_other_valid_files(data: bytes, frame: tuple[int, int]) -> None:
    assert jpeg_frame(data) == frame


def test_the_first_frame_header_wins() -> None:
    other = _segment(0xC0, _sof_body(10, 20))
    assert jpeg_frame(make_jpeg(1280, 720, before=other)) == (10, 20)


def _truncated_at(length: int) -> bytes:
    return make_jpeg(1920, 1080)[:length]


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"\xff",
        b"\xff\xd8",
        b"GIF89a" + b"\x00" * 40,
        b"\xd8\xff" + b"\x00" * 40,  # no SOI
        b"\xff\xd8\xff\xe0\x00",  # the length is cut
        _truncated_at(30),  # inside the frame header
        _segment(0xC0, _sof_body(1, 1)),  # no SOI
        # A scan or the end of the image before any frame header.
        b"\xff\xd8" + _segment(0xDA, b"\x01\x01\x00\x00\x3f\x00") + _segment(0xC0, _sof_body(1, 1)),
        b"\xff\xd8\xff\xd9" + _segment(0xC0, _sof_body(1, 1)),
        # A byte that is not a marker where a marker must be.
        b"\xff\xd8" + b"\x00\x01\x02" + _segment(0xC0, _sof_body(1, 1)),
        b"\xff\xd8\xff\x00" + _segment(0xC0, _sof_body(1, 1)),
        # A segment longer than the file, or shorter than its own length field.
        b"\xff\xd8\xff\xe0\x7f\xff" + b"x" * 20,
        b"\xff\xd8\xff\xe0\x00\x01" + _segment(0xC0, _sof_body(1, 1)),
        # Lossless (SOF3) and arithmetic (SOF9) are not read.
        make_jpeg(100, 100, sof=0xC3),
        make_jpeg(100, 100, sof=0xC9),
        # Sides out of range, 0 and over the contract limit.
        make_jpeg(0, 100),
        make_jpeg(100, 0),
        make_jpeg(16385, 100),
        make_jpeg(100, 16385),
        make_jpeg(65535, 65535),
    ],
)
def test_bytes_without_a_valid_frame_header_have_no_frame(data: bytes) -> None:
    assert jpeg_frame(data) is None


@pytest.mark.parametrize(
    "body",
    [
        _sof_body(100, 100, precision=16),
        _sof_body(100, 100, components=3)[:-1],  # a component table that is cut
        _sof_body(100, 100, components=3) + b"\x00",  # more bytes than the components say
        _sof_body(100, 100, components=2),
        _sof_body(100, 100, components=1)[:5],
        b"",
    ],
)
def test_a_malformed_frame_header_has_no_frame(body: bytes) -> None:
    assert jpeg_frame(b"\xff\xd8" + _segment(0xC0, body) + b"\xff\xd9") is None


def test_a_file_with_too_many_segments_before_the_frame_is_refused() -> None:
    filler = _segment(0xFE, b"x") * MAX_JPEG_SEGMENTS
    assert jpeg_frame(make_jpeg(100, 100, before=filler)) is None
    assert jpeg_frame(make_jpeg(100, 100, before=_segment(0xFE, b"x") * 100)) == (100, 100)


# ------------------------------------------------------------------ the handler


class Photos:
    def __init__(self, photos: dict[str, bytes] | None = None, error: BenchError | None = None) -> None:
        self.photos = photos or {}
        self.error = error
        self.asked: list[str] = []

    def cleared_photo(self, fid: str) -> bytes | None:
        self.asked.append(fid)
        if self.error is not None:
            raise self.error
        return self.photos.get(fid)


class Queue:
    def __init__(self, full: bool = False) -> None:
        self.full = full
        self.files: list[tuple[str, bytes]] = []

    def enqueue(self, finding_id: str, content: bytes) -> tuple[str, int] | None:
        if self.full:
            return None
        self.files.append((finding_id, content))
        return hashlib.sha256(content).hexdigest(), len(content)


def _handler(photos: Photos, queue: Queue, log: Logger) -> EvidenceFetch:
    return EvidenceFetch(photos=photos, queue=queue, log=log)


def _request(kind: str = "thumbnail", finding: str = FINDING) -> dict[str, Any]:
    return {"findingId": finding, "kind": kind}


PHOTO = make_jpeg(1920, 1080)


def test_a_cleared_photo_answers_its_hash_size_and_frame_and_uploads_after_the_response(log: Logger) -> None:
    queue = Queue()
    outcome = _handler(Photos({FINDING: PHOTO}), queue, log).fetch(_request(), "req-1")
    assert (outcome.status, outcome.error_code) == ("ok", None)
    assert outcome.result == {
        "kind": "thumbnail",
        "sha256": hashlib.sha256(PHOTO).hexdigest(),
        "bytes": len(PHOTO),
        "frame": {"width": 1920, "height": 1080},
    }
    assert queue.files == []  # nothing is queued before the response is published
    assert outcome.after is not None
    outcome.after()
    assert queue.files == [(FINDING, PHOTO)]


def test_the_response_has_no_boxes_and_no_duration(log: Logger) -> None:
    outcome = _handler(Photos({FINDING: PHOTO}), Queue(), log).fetch(_request(), "req-1")
    assert outcome.result is not None
    assert set(outcome.result) == {"kind", "sha256", "bytes", "frame"}


def test_a_clip_is_unsupported_and_reads_nothing(log: Logger) -> None:
    photos = Photos({FINDING: PHOTO})
    assert _handler(photos, Queue(), log).fetch(_request("clip"), "r") == Outcome.rejected("unsupported")
    assert photos.asked == []


def test_a_photo_that_was_not_cleared_is_not_found(log: Logger) -> None:
    queue = Queue()
    assert _handler(Photos(), queue, log).fetch(_request(), "r") == Outcome.rejected("not_found")
    assert queue.files == []


@pytest.mark.parametrize("data", [b"", b"not a jpeg", make_jpeg(0, 10), PHOTO[:25]])
def test_a_photo_without_a_readable_frame_is_not_found(log: Logger, data: bytes) -> None:
    outcome = _handler(Photos({FINDING: data}), Queue(), log).fetch(_request(), "r")
    assert outcome == Outcome.rejected("not_found")
    assert outcome.after is None


@pytest.mark.parametrize("reason", ["unreachable", "timeout", "status"])
def test_a_bench_that_does_not_answer_fails_with_camera_offline(
    log: Logger, log_stream: io.StringIO, reason: str
) -> None:
    outcome = _handler(Photos(error=BenchError(reason)), Queue(), log).fetch(_request(), "r")
    assert outcome == Outcome.failed("camera_offline")
    assert f'"reason":"{reason}"' in log_stream.getvalue()


def test_a_full_upload_queue_is_logged_and_never_raises(log: Logger, log_stream: io.StringIO) -> None:
    outcome = _handler(Photos({FINDING: PHOTO}), Queue(full=True), log).fetch(_request(), "r")
    assert outcome.after is not None
    outcome.after()
    assert "upload queue full" in log_stream.getvalue()
    assert FINDING in log_stream.getvalue()


def test_the_log_names_the_finding_and_never_the_file(log: Logger, log_stream: io.StringIO) -> None:
    outcome = _handler(Photos({FINDING: PHOTO}), Queue(full=True), log).fetch(_request(), "r")
    assert outcome.after is not None
    outcome.after()
    _handler(Photos({FINDING: b"junk" * 10}), Queue(), log).fetch(_request(), "r")
    text = log_stream.getvalue()
    assert text != ""
    assert "simulated-entropy-stream" not in text and "junk" not in text
    assert hashlib.sha256(PHOTO).hexdigest() not in text


# ------------------------------------------------------------------ signed commands


KEY = Ed25519PrivateKey.generate()


def _signed(kind: str = "thumbnail", finding: str = FINDING, jti: str = JTI) -> tuple[str, bytes, str]:
    data = {
        "issuedBy": {"sub": "ana", "name": "Ana"},
        "reason": None,
        "expiresAt": "2026-12-15T15:00:30.000Z",
        "jti": jti,
        "findingId": finding,
        "kind": kind,
    }
    event = make_event(
        type=command_type("evidence.fetch", "req"),
        source="gchub/cloud",
        data=data,
        seq=3,
        time="2026-12-15T15:00:00.000Z",
    )
    jws = f"{HEADER_B64}..{_b64url(KEY.sign(signing_input(event)))}"
    return build_topic("P-11", "cmd_req", "evidence.fetch"), encode_event(event), jws


def _commands(log: Logger, evidence: EvidenceFetch | None) -> Commands:
    return Commands(
        point_id="P-11",
        verifier=CommandVerifier(KEY.public_key()),
        live=None,
        evidence=evidence,
        log=log,
        now_ms=lambda: NOW_MS,
        now_iso=lambda: "2026-12-15T15:00:05.000Z",
    )


def test_an_edge_without_the_handler_answers_unsupported(log: Logger) -> None:
    commands = _commands(log, None)
    commands.offer(*_signed())
    [response] = commands.process()
    assert (response.name, response.data["status"], response.data["errorCode"]) == (
        "evidence.fetch",
        "rejected",
        "unsupported",
    )


def test_the_agent_publishes_a_valid_response_and_queues_the_upload_only_after_it(
    harness: Harness, log: Logger
) -> None:
    queue = Queue()
    published_before_enqueue: list[int] = []

    class Spy(Queue):
        def enqueue(self, finding_id: str, content: bytes) -> tuple[str, int] | None:
            published_before_enqueue.append(sum(1 for topic, *_ in harness.link.published if topic.endswith("/res")))
            return queue.enqueue(finding_id, content)

    commands = _commands(log, _handler(Photos({FINDING: PHOTO}), Spy(), log))
    harness.agent._commands = commands
    harness.agent.start()
    harness.link.connect()
    commands.offer(*_signed())
    harness.agent.tick()
    [(topic, response)] = [(t, e) for t, e, *_ in harness.link.published if t.endswith("/res")]
    assert topic == "gchub/v2/P-11/cmd/evidence.fetch/res"
    assert response["type"] == "cl.gchub.edge.cmd.evidence.fetch.res.v1"
    assert response["data"]["status"] == "ok"
    assert event_issues(topic, response) == []
    assert response["data"]["result"]["frame"] == {"width": 1920, "height": 1080}
    assert published_before_enqueue == [1]
    assert queue.files == [(FINDING, PHOTO)]


@pytest.mark.parametrize(
    ("kind", "photos", "refusal"),
    [
        ("clip", Photos({FINDING: PHOTO}), ("rejected", "unsupported")),
        ("thumbnail", Photos(), ("rejected", "not_found")),
        ("thumbnail", Photos(error=BenchError("unreachable")), ("failed", "camera_offline")),
    ],
)
def test_every_refusal_is_a_valid_response_without_upload(
    harness: Harness, log: Logger, kind: str, photos: Photos, refusal: tuple[str, str]
) -> None:
    queue = Queue()
    commands = _commands(log, _handler(photos, queue, log))
    harness.agent._commands = commands
    harness.agent.start()
    harness.link.connect()
    commands.offer(*_signed(kind))
    harness.agent.tick()
    [(topic, response)] = [(t, e) for t, e, *_ in harness.link.published if t.endswith("/res")]
    assert (response["data"]["status"], response["data"]["errorCode"], response["data"]["result"]) == (*refusal, None)
    assert event_issues(topic, response) == []
    assert queue.files == []


def _result(**changes: Any) -> dict[str, Any]:
    return {
        "requestId": "0b6f3c1e-2d4a-4e8b-9c7d-1a2b3c4d5e70",
        "status": "ok",
        "errorCode": None,
        "completedAt": "2026-12-15T15:00:05.000Z",
        "result": {
            "kind": "thumbnail",
            "sha256": "a" * 64,
            "bytes": 1000,
            "frame": {"width": 10, "height": 10},
            **changes,
        },
    }


def test_the_response_rules_of_the_contract_are_checked() -> None:
    assert response_issues("evidence.fetch", _result()) == []
    assert response_issues("evidence.fetch", _result(bytes=1_048_576)) == []
    assert response_issues("evidence.fetch", _result(kind="clip", durationMs=2000)) == []
    assert response_issues("evidence.fetch", _result(bytes=1_048_577)) == [
        "data.result.bytes: a thumbnail is at most 1 MiB"
    ]
    assert response_issues("evidence.fetch", _result(durationMs=2000)) == [
        "data.result.durationMs: set only for a clip"
    ]
    assert response_issues("evidence.fetch", _result(kind="clip")) == ["data.result.durationMs: set only for a clip"]


# ------------------------------------------------------------------ the whole path, with the real source


@pytest.fixture
def bench() -> Iterator[FakeBench]:
    with running_bench() as fake:
        yield fake


def _serve_photos(bench: FakeBench, photo: bytes) -> list[str]:
    ids: list[str] = []
    for event in fixture("eventos"):
        bench.set(f"/api/epp/eventos/{event['id']}.jpg", Reply(body=photo, content_type="image/jpeg"))
        ids.append(finding_id("P-11", event["id"]))
    return ids


def _cleared_setup(tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench) -> tuple[Setup, list[str]]:
    bench.set_json(EVENTS_PATH, [])
    setup = Setup(tmp_path, inventory, log, bench.port)
    setup.step(BEFORE_EVENTS)
    ids = _serve_photos(bench, PHOTO)
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    setup.step(AFTER_EVENTS)
    return setup, ids


def _fetch(setup: Setup, log: Logger, fid: str, kind: str = "thumbnail") -> Outcome:
    assert setup.source.uploader is not None
    return EvidenceFetch(photos=setup.source, queue=setup.source.uploader, log=log).fetch(_request(kind, fid), "r")


def test_a_cleared_finding_uploads_the_exact_bytes_after_the_response(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    setup, ids = _cleared_setup(tmp_path, inventory, log, bench)
    assert setup.source.uploader is not None
    setup.source.uploader.run_due()  # the live upload of the 8 findings
    setup.sender.bodies.clear()
    outcome = _fetch(setup, log, ids[0])
    assert outcome.status == "ok"
    assert outcome.result == {
        "kind": "thumbnail",
        "sha256": hashlib.sha256(PHOTO).hexdigest(),
        "bytes": len(PHOTO),
        "frame": {"width": 1920, "height": 1080},
    }
    assert setup.sender.bodies == []
    assert outcome.after is not None
    outcome.after()
    setup.source.uploader.run_due()
    assert setup.sender.bodies == [PHOTO]


def test_a_finding_whose_photo_was_withheld_is_not_found(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    # The first read happens after the events: anonymization was not seen before them, so no photo is cleared.
    bench.set_json(EVENTS_PATH, fixture("eventos"))
    setup = Setup(tmp_path, inventory, log, bench.port)
    ids = _serve_photos(bench, PHOTO)
    setup.step(AFTER_EVENTS)
    assert _fetch(setup, log, ids[0]) == Outcome.rejected("not_found")
    assert not any(path.endswith(".jpg") for path in bench.requests)


def test_a_photo_that_changed_on_the_bench_is_not_found(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench, log_stream: io.StringIO
) -> None:
    setup, ids = _cleared_setup(tmp_path, inventory, log, bench)
    changed = make_jpeg(1920, 1080, before=_segment(0xFE, b"drawn on"))
    _serve_photos(bench, changed)
    outcome = _fetch(setup, log, ids[0])
    assert outcome == Outcome.rejected("not_found")
    assert outcome.after is None
    assert "cleared photo changed" in log_stream.getvalue()


def test_a_photo_that_is_gone_from_the_bench_is_not_found(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    setup, ids = _cleared_setup(tmp_path, inventory, log, bench)
    bench.replies.pop(f"/api/epp/eventos/{fixture('eventos')[0]['id']}.jpg")
    assert _fetch(setup, log, ids[0]) == Outcome.rejected("not_found")


def test_a_bench_that_is_down_fails_the_command(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    setup, ids = _cleared_setup(tmp_path, inventory, log, bench)
    bench.set(f"/api/epp/eventos/{fixture('eventos')[0]['id']}.jpg", Reply(body=b"x", delay_sec=1.5))
    assert _fetch(setup, log, ids[0]) == Outcome.failed("camera_offline")
    bench.set(f"/api/epp/eventos/{fixture('eventos')[0]['id']}.jpg", Reply(status=500, body=b"oops"))
    assert _fetch(setup, log, ids[0]) == Outcome.failed("camera_offline")


def test_a_clip_is_unsupported_for_a_cleared_finding(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    setup, ids = _cleared_setup(tmp_path, inventory, log, bench)
    assert _fetch(setup, log, ids[0], "clip") == Outcome.rejected("unsupported")


def test_a_cleared_finding_survives_a_restart(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    setup, ids = _cleared_setup(tmp_path, inventory, log, bench)
    setup.source.poll("2026-12-11T20:51:31.000Z")
    setup.source.stop()
    setup.source = setup.new_source()
    outcome = _fetch(setup, log, ids[0])
    assert outcome.status == "ok"
    assert outcome.result is not None and outcome.result["sha256"] == hashlib.sha256(PHOTO).hexdigest()


def test_the_commands_answer_with_the_same_contract_check_the_agent_uses(
    tmp_path: Path, inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    setup, ids = _cleared_setup(tmp_path, inventory, log, bench)
    assert setup.source.uploader is not None
    commands = _commands(log, EvidenceFetch(photos=setup.source, queue=setup.source.uploader, log=log))
    commands.offer(*_signed(finding=ids[1]))
    [response] = commands.process()
    event = make_event(
        type=command_type("evidence.fetch", "res"), source="gchub/edge/P-11", data=dict(response.data), seq=4
    )
    assert event_issues(build_topic("P-11", "cmd_res", "evidence.fetch"), event) == []
    assert json.dumps(response.data["result"])  # plain data only
    assert callable(response.after)
