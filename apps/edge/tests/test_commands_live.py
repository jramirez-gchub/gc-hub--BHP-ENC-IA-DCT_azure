"""Commands from the cloud (`commands.py`) and live video sessions (`live.py`). No broker, no ffmpeg."""

from __future__ import annotations

import copy
import hashlib
import io
import json
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

from hss_edge.commands import (
    HEADER_B64,
    Commands,
    CommandVerifier,
    Outcome,
    _b64url,
    canonical_json,
    signing_input,
)
from hss_edge.contract import build_topic, encode_event, event_issues, make_event
from hss_edge.contract.envelope import iso_to_epoch_ms
from hss_edge.live import LiveConfig, LiveSessions, publisher_args
from hss_edge.log import Logger
from hss_edge.snapshots import Snapshots
from hss_edge.sources.base import CameraStatus
from hss_edge.sources.fake import FakeSource

from conftest import CONTRACT_DIR, Harness, with_ptz

VECTOR = json.loads((Path(__file__).parent / "fixtures" / "commands" / "signed_live_start.json").read_text("utf-8"))
NOW_MS = iso_to_epoch_ms("2026-12-15T15:00:05.000Z")
TOPIC = build_topic("P-11", "cmd_req", "live.start")


def _verifier() -> CommandVerifier:
    key = load_pem_public_key(VECTOR["publicKeyPem"].encode("ascii"))
    return CommandVerifier(key)  # type: ignore[arg-type]


# ------------------------------------------------------------------ signature (same bytes as TypeScript)


def test_a_command_signed_by_the_typescript_contract_verifies() -> None:
    assert _verifier().verify(VECTOR["event"], VECTOR["jws"], NOW_MS) is None


def test_a_changed_field_breaks_the_signature() -> None:
    event = copy.deepcopy(VECTOR["event"])
    event["data"]["publishPath"] = "live/00000000-0000-4000-8000-000000000000"
    assert _verifier().verify(event, VECTOR["jws"], NOW_MS) == "bad_signature"


def test_the_same_jti_is_refused_the_second_time() -> None:
    verifier = _verifier()
    assert verifier.verify(VECTOR["event"], VECTOR["jws"], NOW_MS) is None
    assert verifier.verify(VECTOR["event"], VECTOR["jws"], NOW_MS) == "replayed"


def test_an_expired_command_is_refused() -> None:
    late = iso_to_epoch_ms("2026-12-15T15:01:00.000Z")
    assert _verifier().verify(VECTOR["event"], VECTOR["jws"], late) == "expired"


@pytest.mark.parametrize("jws", [None, "", "a.b.c", f"{HEADER_B64}.x.sig", f"{HEADER_B64}..short", "x" * 600])
def test_a_malformed_jws_is_refused(jws: object) -> None:
    assert _verifier().verify(VECTOR["event"], jws, NOW_MS) == "malformed"


@pytest.mark.parametrize(
    ("value", "text"),
    [
        ({"b": 1, "a": [True, None, "ñ"]}, '{"a":[true,null,"ñ"],"b":1}'),
        (1.0, "1"),
        (0.5, "0.5"),
        (1e-7, "1e-7"),
        (-12.25, "-12.25"),
    ],
)
def test_canonical_json_matches_javascript(value: object, text: str) -> None:
    assert canonical_json(value) == text


def test_canonical_json_writes_small_numbers_as_the_typescript_contract() -> None:
    vector = json.loads((CONTRACT_DIR / "signing" / "canonical-numbers.json").read_text("utf-8"))
    assert canonical_json(vector["value"]) == vector["canonical"]


def test_process_leaves_the_rest_of_the_queue_when_the_tick_budget_is_spent(log: Logger) -> None:
    clock = [0.0]
    commands = Commands(
        point_id="P-11",
        verifier=_verifier(),
        live=FakeLive(),
        log=log,
        now_ms=lambda: NOW_MS,
        now_iso=lambda: "2026-12-15T15:00:05.000Z",
        monotonic=lambda: clock.pop(0) if len(clock) > 1 else clock[0],
    )
    clock[:] = [0.0, 3.0]  # the budget starts at 0 s and the first command ends at 3 s
    for _ in range(2):
        commands.offer(TOPIC, _payload(VECTOR["event"]), VECTOR["jws"])
    assert len(commands.process()) == 1
    assert len(commands.process()) == 1


# ------------------------------------------------------------------ dispatch and responses


class FakeLive:
    def __init__(self) -> None:
        self.started: list[dict[str, Any]] = []
        self.stopped: list[dict[str, Any]] = []

    def start(self, request: Any) -> Outcome:
        self.started.append(dict(request))
        return Outcome.ok({"sessionId": request["sessionId"]})

    def stop(self, request: Any) -> Outcome:
        self.stopped.append(dict(request))
        return Outcome.ok({"sessionId": request["sessionId"]})


def _commands(live: FakeLive | None, log: Logger) -> Commands:
    return Commands(
        point_id="P-11",
        verifier=_verifier(),
        live=live,
        log=log,
        now_ms=lambda: NOW_MS,
        now_iso=lambda: "2026-12-15T15:00:05.000Z",
    )


def _payload(event: dict[str, Any]) -> bytes:
    return json.dumps(event, ensure_ascii=False).encode("utf-8")


def test_a_valid_live_start_reaches_the_handler_and_gets_ok(log: Logger, log_stream: io.StringIO) -> None:
    live = FakeLive()
    commands = _commands(live, log)
    commands.offer(TOPIC, _payload(VECTOR["event"]), VECTOR["jws"])
    [response] = commands.process()
    assert response.name == "live.start"
    assert response.data["requestId"] == VECTOR["event"]["id"]
    assert response.data["status"] == "ok"
    assert response.data["result"] == {"sessionId": VECTOR["event"]["data"]["sessionId"]}
    assert live.started[0]["publishToken"] == VECTOR["event"]["data"]["publishToken"]
    # The token is a secret: it never reaches a log line.
    assert VECTOR["event"]["data"]["publishToken"] not in log_stream.getvalue()


def test_a_bad_signature_is_answered_rejected_and_never_handled(log: Logger) -> None:
    live = FakeLive()
    commands = _commands(live, log)
    commands.offer(TOPIC, _payload(VECTOR["event"]), f"{HEADER_B64}..{_b64url(bytes(64))}")
    [response] = commands.process()
    assert (response.data["status"], response.data["errorCode"], response.data["result"]) == (
        "rejected",
        "bad_signature",
        None,
    )
    assert live.started == []


def test_another_point_or_an_invalid_envelope_is_ignored(log: Logger) -> None:
    commands = _commands(FakeLive(), log)
    commands.offer(build_topic("P-01", "cmd_req", "live.start"), _payload(VECTOR["event"]), VECTOR["jws"])
    broken = copy.deepcopy(VECTOR["event"])
    broken["source"] = "gchub/edge/P-11"
    commands.offer(TOPIC, _payload(broken), VECTOR["jws"])
    commands.offer(TOPIC, b"{not json", VECTOR["jws"])
    assert commands.process() == []


def test_a_command_this_edge_does_not_implement_gets_unsupported(log: Logger) -> None:
    key = Ed25519PrivateKey.generate()
    data = {
        "cameraId": "P-11-PAN-1",
        "issuedBy": {"sub": "ana", "name": "Ana"},
        "reason": None,
        "expiresAt": "2026-12-15T15:00:30.000Z",
        "jti": "11111111-2222-4333-8444-555555555555",
    }
    event = make_event(
        type="cl.gchub.cloud.cmd.snapshot.req.v1",
        source="gchub/cloud",
        data=data,
        seq=1,
        time="2026-12-15T15:00:00.000Z",
    )
    jws = f"{HEADER_B64}..{_b64url(key.sign(signing_input(event)))}"
    commands = Commands(
        point_id="P-11",
        verifier=CommandVerifier(key.public_key()),
        live=FakeLive(),
        log=log,
        now_ms=lambda: NOW_MS,
        now_iso=lambda: "2026-12-15T15:00:05.000Z",
    )
    commands.offer(build_topic("P-11", "cmd_req", "snapshot"), encode_event(event), jws)
    [response] = commands.process()
    assert (response.name, response.data["status"], response.data["errorCode"]) == (
        "snapshot",
        "rejected",
        "unsupported",
    )


def test_the_agent_publishes_a_valid_response(harness: Harness, log: Logger) -> None:
    commands = _commands(FakeLive(), log)
    harness.agent._commands = commands
    harness.agent.start()
    harness.link.connect()
    commands.offer(TOPIC, _payload(VECTOR["event"]), VECTOR["jws"])
    harness.agent.tick()
    responses = [(topic, event) for topic, event, *_ in harness.link.published if topic.endswith("/res")]
    [(topic, event)] = responses
    assert topic == "gchub/v2/P-11/cmd/live.start/res"
    assert event["type"] == "cl.gchub.edge.cmd.live.start.res.v1"
    assert event_issues(topic, event) == []


def test_a_response_that_breaks_the_contract_rules_is_refused() -> None:
    topic = build_topic("P-11", "cmd_res", "live.start")
    data = {
        "requestId": VECTOR["event"]["id"],
        "status": "rejected",
        "errorCode": None,
        "completedAt": "2026-12-15T15:00:05.000Z",
        "result": None,
    }
    event = make_event(type="cl.gchub.edge.cmd.live.start.res.v1", source="gchub/edge/P-11", data=data, seq=1)
    assert event_issues(topic, event) == ["data.errorCode: set only when status is not ok"]


# ------------------------------------------------------------------ live sessions


class FakeProcess:
    def __init__(self, exit_code: int | None = None) -> None:
        self.code = exit_code
        self.terminated = False

    def poll(self) -> int | None:
        return self.code

    def terminate(self) -> None:
        self.terminated = True
        self.code = -15

    def kill(self) -> None:
        self.code = -9

    def wait(self, timeout: float | None = None) -> int:
        return self.code if self.code is not None else 0


class Spawner:
    def __init__(self, exit_code: int | None = None) -> None:
        self.calls: list[list[str]] = []
        self.processes: list[FakeProcess] = []
        self.exit_code = exit_code

    def __call__(self, args: Sequence[str]) -> FakeProcess:
        self.calls.append(list(args))
        process = FakeProcess(self.exit_code)
        self.processes.append(process)
        return process


CONFIG = LiveConfig("relay.example", 8554, "/opt/ffmpeg", 8765)


def _sessions(
    inventory: dict[str, Any], log: Logger, spawner: Spawner, source: FakeSource
) -> tuple[LiveSessions, list[float]]:
    clock = [1000.0]
    sessions = LiveSessions(
        point_id="P-11",
        config=CONFIG,
        inventory=inventory,
        source=source,
        log=log,
        now_ms=lambda: NOW_MS,
        spawner=spawner,
        monotonic=lambda: clock[0],
        sleep=lambda _: None,
    )
    return sessions, clock


def _request(**changes: Any) -> dict[str, Any]:
    return {**VECTOR["event"]["data"], **changes}


def test_live_start_spawns_one_publisher_and_live_stop_ends_it(
    inventory: dict[str, Any], log: Logger, log_stream: io.StringIO
) -> None:
    spawner = Spawner()
    sessions, _ = _sessions(inventory, log, spawner, FakeSource("P-11"))
    assert sessions.start(_request()) == Outcome.ok({"sessionId": _request()["sessionId"]})
    assert sessions.start(_request()).status == "ok"  # the same session again: no second publisher
    assert len(spawner.calls) == 1
    assert sessions.stop(_request()).status == "ok"
    assert spawner.processes[0].terminated
    assert sessions.active() == 0
    assert _request()["publishToken"] not in log_stream.getvalue()


def test_live_start_refuses_an_offline_camera_or_an_unknown_one(inventory: dict[str, Any], log: Logger) -> None:
    source = FakeSource("P-11")
    source.set_online(False)
    sessions, _ = _sessions(inventory, log, Spawner(), source)
    assert sessions.start(_request()) == Outcome.rejected("camera_offline")
    assert sessions.start(_request(cameraId="P-11-PTZ-9")) == Outcome.rejected("unknown_camera")


def test_live_start_fails_when_ffmpeg_ends_at_once(inventory: dict[str, Any], log: Logger) -> None:
    sessions, _ = _sessions(inventory, log, Spawner(exit_code=1), FakeSource("P-11"))
    assert sessions.start(_request()) == Outcome.failed("internal")
    assert sessions.active() == 0


class TwoCameras:
    """A source with the panorama and the PTZ, each with its own online flag."""

    def __init__(self, panorama: bool = True, ptz: bool = True) -> None:
        self.online = {"P-11-PAN-1": panorama, "P-11-PTZ-1": ptz}

    def cameras(self) -> list[CameraStatus]:
        return [CameraStatus(camera_id, online) for camera_id, online in self.online.items()]


def test_a_ptz_session_publishes_the_preview_of_the_ptz_mount(inventory: dict[str, Any], log: Logger) -> None:
    spawner = Spawner()
    sessions, _ = _sessions(with_ptz(inventory), log, spawner, TwoCameras())  # type: ignore[arg-type]
    assert sessions.start(_request(cameraId="P-11-PTZ-1")).status == "ok"
    assert "http://127.0.0.1:8765/ptz/api/preview.mjpg" in spawner.calls[0]
    other = _request(cameraId="P-11-PAN-1", sessionId="1c7f4d2f-3e5b-4f9c-8d8e-2b3c4d5e6f70")
    assert sessions.start(other).status == "ok"
    assert "http://127.0.0.1:8765/api/preview.mjpg" in spawner.calls[1]


def test_a_ptz_session_needs_the_ptz_online_not_the_panorama(inventory: dict[str, Any], log: Logger) -> None:
    source = TwoCameras(panorama=True, ptz=False)
    sessions, _ = _sessions(with_ptz(inventory), log, Spawner(), source)  # type: ignore[arg-type]
    assert sessions.start(_request(cameraId="P-11-PTZ-1")) == Outcome.rejected("camera_offline")
    source.online = {"P-11-PAN-1": False, "P-11-PTZ-1": True}
    assert sessions.start(_request(cameraId="P-11-PTZ-1")).status == "ok"


def test_a_ptz_session_of_a_point_without_a_ptz_is_an_unknown_camera(inventory: dict[str, Any], log: Logger) -> None:
    sessions, _ = _sessions(inventory, log, Spawner(), FakeSource("P-11"))
    assert sessions.start(_request(cameraId="P-11-PTZ-1")) == Outcome.rejected("unknown_camera")


def test_the_edge_ends_a_session_at_its_expiry_by_itself(inventory: dict[str, Any], log: Logger) -> None:
    spawner = Spawner()
    sessions, clock = _sessions(inventory, log, spawner, FakeSource("P-11"))
    sessions.start(_request())  # the vector expires 295 s after NOW_MS
    clock[0] += 294
    sessions.reap()
    assert sessions.active() == 1
    clock[0] += 2
    sessions.reap()
    assert sessions.active() == 0
    assert spawner.processes[0].terminated


def test_the_publisher_reads_the_bench_and_pushes_to_the_configured_relay_only() -> None:
    args = publisher_args(CONFIG, "P-11", "tok_en-123", "live/0b6f3c1e-2d4a-4e8b-9c7d-1a2b3c4d5e6f")
    assert args[0] == "/opt/ffmpeg"
    assert "http://127.0.0.1:8765/api/preview.mjpg" in args
    assert args[-1] == "rtsp://P-11:tok_en-123@relay.example:8554/live/0b6f3c1e-2d4a-4e8b-9c7d-1a2b3c4d5e6f"
    assert args[args.index("-profile:v") + 1] == "baseline"
    ptz = publisher_args(CONFIG, "P-11", "tok_en-123", "live/0b6f3c1e-2d4a-4e8b-9c7d-1a2b3c4d5e6f", "ptz")
    assert "http://127.0.0.1:8765/ptz/api/preview.mjpg" in ptz
    assert "tok_en-123" not in " ".join(arg for arg in ptz if arg.startswith("http://"))


# ------------------------------------------------------------------ snapshots

JPEG = b"\xff\xd8\xff\xe0" + b"frame" * 100


class FakeBench:
    def __init__(self) -> None:
        self.anonymization: dict[str, Any] = {"source": "visionkit", "state": "activa", "camera_mosaic": None}
        self.health: dict[str, Any] = {
            "camaras": {
                "panorama": {"anonimizada": True, "error_anonimizacion": None},
                "ptz": {"anonimizada": True, "error_anonimizacion": None},
            }
        }
        self.status: dict[str, Any] = {"state": "live", "overlays": False}
        # The PTZ app is mounted at `/ptz`: its own status, with its own drawings switch.
        self.ptz_status: dict[str, Any] = {"state": "live", "overlays": False}
        self.frames = 0
        self.frame_roles: list[str] = []
        self.on_frame: Callable[[], None] | None = None

    def get_json(self, path: str) -> object:
        return {
            "/api/anonimizacion": self.anonymization,
            "/api/health": self.health,
            "/api/status": self.status,
            "/ptz/api/status": self.ptz_status,
        }[path]

    def get_frame(self, role: str) -> bytes:
        self.frames += 1
        self.frame_roles.append(role)
        if self.on_frame is not None:
            self.on_frame()
        return JPEG


class Puts:
    def __init__(self, statuses: list[int]) -> None:
        self.statuses = statuses
        self.calls: list[tuple[str, dict[str, str], bytes]] = []

    def __call__(self, path: str, headers: Any, body: bytes) -> int:
        self.calls.append((path, dict(headers), body))
        return self.statuses.pop(0) if self.statuses else 201


def _snapshots(inventory: dict[str, Any], log: Logger, bench: FakeBench, puts: Puts) -> Snapshots:
    return Snapshots(
        point_id="P-11",
        inventory=inventory,
        bench=bench,
        sender=puts,
        token="t" * 40,
        log=log,
        now_iso=lambda: "2026-12-15T15:00:05.000Z",
        sleep=lambda _: None,
        background=False,
    )


def test_a_snapshot_answers_the_hash_and_uploads_after_the_response(inventory: dict[str, Any], log: Logger) -> None:
    puts = Puts([404, 201])  # 404: the cloud has not applied the response yet
    outcome = _snapshots(inventory, log, FakeBench(), puts).take({"cameraId": "P-11-PAN-1"}, "req-1")
    assert outcome.status == "ok"
    assert outcome.result == {
        "thumbnail": {"sha256": hashlib.sha256(JPEG).hexdigest(), "bytes": len(JPEG)},
        "capturedAt": "2026-12-15T15:00:05.000Z",
        "anonymized": True,
    }
    assert puts.calls == []  # nothing leaves before the response
    assert outcome.after is not None
    outcome.after()
    assert [call[0] for call in puts.calls] == ["/api/edge/v1/snapshots/req-1"] * 2
    assert puts.calls[0][1]["X-Content-SHA256"] == hashlib.sha256(JPEG).hexdigest()


@pytest.mark.parametrize(
    "change",
    [
        lambda b: b.anonymization.update(source="camara"),
        lambda b: b.health["camaras"]["panorama"].update(anonimizada=False),
        lambda b: b.status.update(overlays=True),
        lambda b: b.status.pop("overlays"),
    ],
)
def test_no_snapshot_without_anonymization_and_drawings_off(
    inventory: dict[str, Any], log: Logger, change: Callable[[FakeBench], None]
) -> None:
    bench = FakeBench()
    change(bench)
    puts = Puts([])
    assert _snapshots(inventory, log, bench, puts).take({"cameraId": "P-11-PAN-1"}, "r") == Outcome.rejected(
        "camera_offline"
    )
    assert bench.frames == 0


def test_a_snapshot_is_dropped_when_the_anonymization_stops_during_the_read(
    inventory: dict[str, Any], log: Logger
) -> None:
    bench = FakeBench()
    bench.on_frame = lambda: bench.anonymization.update(state="Error en panorama")
    outcome = _snapshots(inventory, log, bench, Puts([])).take({"cameraId": "P-11-PAN-1"}, "r")
    assert outcome == Outcome.rejected("camera_offline")


def test_a_ptz_snapshot_is_the_frame_of_the_ptz_and_needs_its_own_proof(inventory: dict[str, Any], log: Logger) -> None:
    two = with_ptz(inventory)
    bench = FakeBench()
    puts = Puts([])
    outcome = _snapshots(two, log, bench, puts).take({"cameraId": "P-11-PTZ-1"}, "req-ptz")
    assert outcome.status == "ok" and bench.frame_roles == ["ptz"]
    assert outcome.after is not None
    outcome.after()
    assert [call[0] for call in puts.calls] == ["/api/edge/v1/snapshots/req-ptz"]
    # The panorama snapshot still reads the panorama.
    _snapshots(two, log, bench, puts).take({"cameraId": "P-11-PAN-1"}, "req-pan")
    assert bench.frame_roles == ["ptz", "panorama"]


@pytest.mark.parametrize(
    "change",
    [
        lambda b: b.ptz_status.update(overlays=True),
        lambda b: b.ptz_status.pop("overlays"),
        lambda b: b.ptz_status.update(state="no_signal"),
        lambda b: b.health["camaras"]["ptz"].update(anonimizada=False),
        lambda b: b.health["camaras"].pop("ptz"),
    ],
)
def test_no_ptz_snapshot_without_the_proof_of_the_ptz(
    inventory: dict[str, Any], log: Logger, change: Callable[[FakeBench], None]
) -> None:
    bench = FakeBench()
    change(bench)
    snapshots = _snapshots(with_ptz(inventory), log, bench, Puts([]))
    assert snapshots.take({"cameraId": "P-11-PTZ-1"}, "r") == Outcome.rejected("camera_offline")
    assert bench.frames == 0
    # The panorama is not affected by the PTZ: it has its own proof.
    assert snapshots.take({"cameraId": "P-11-PAN-1"}, "r").status == "ok"


def test_the_drawings_of_the_panorama_do_not_hold_back_the_ptz_snapshot(inventory: dict[str, Any], log: Logger) -> None:
    bench = FakeBench()
    bench.status.update(overlays=True)
    snapshots = _snapshots(with_ptz(inventory), log, bench, Puts([]))
    assert snapshots.take({"cameraId": "P-11-PAN-1"}, "r") == Outcome.rejected("camera_offline")
    assert snapshots.take({"cameraId": "P-11-PTZ-1"}, "r").status == "ok"


def test_a_ptz_snapshot_of_a_point_without_a_ptz_is_an_unknown_camera(inventory: dict[str, Any], log: Logger) -> None:
    assert _snapshots(inventory, log, FakeBench(), Puts([])).take({"cameraId": "P-11-PTZ-1"}, "r") == Outcome.rejected(
        "unknown_camera"
    )


def test_the_agent_uploads_a_snapshot_only_after_publishing_the_response(harness: Harness, log: Logger) -> None:
    key = Ed25519PrivateKey.generate()
    data = {
        "cameraId": "P-11-PAN-1",
        "issuedBy": {"sub": "system:snapshot", "name": "Snapshot periódico"},
        "reason": None,
        "expiresAt": "2026-12-15T15:00:30.000Z",
        "jti": "11111111-2222-4333-8444-555555555556",
    }
    event = make_event(
        type="cl.gchub.cloud.cmd.snapshot.req.v1",
        source="gchub/cloud",
        data=data,
        seq=2,
        time="2026-12-15T15:00:00.000Z",
    )
    puts = Puts([])
    published_before_put: list[int] = []

    def put(path: str, headers: Any, body: bytes) -> int:
        published_before_put.append(sum(1 for topic, *_ in harness.link.published if topic.endswith("/res")))
        return puts(path, headers, body)

    snapshots = _snapshots(harness.agent._inventory, log, FakeBench(), puts)
    snapshots._sender = put
    commands = Commands(
        point_id="P-11",
        verifier=CommandVerifier(key.public_key()),
        live=None,
        snapshots=snapshots,
        log=log,
        now_ms=lambda: NOW_MS,
        now_iso=lambda: "2026-12-15T15:00:05.000Z",
    )
    harness.agent._commands = commands
    harness.agent.start()
    harness.link.connect()
    commands.offer(
        build_topic("P-11", "cmd_req", "snapshot"),
        encode_event(event),
        f"{HEADER_B64}..{_b64url(key.sign(signing_input(event)))}",
    )
    harness.agent.tick()
    [(topic, response)] = [(t, e) for t, e, *_ in harness.link.published if t.endswith("/res")]
    assert response["data"]["status"] == "ok"
    assert event_issues(topic, response) == []
    assert published_before_put == [1]
