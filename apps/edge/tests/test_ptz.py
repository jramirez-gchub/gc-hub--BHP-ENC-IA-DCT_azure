"""The `ptz` command (`ptz.py`) against the local fake of the bench (127.0.0.1). No camera, no camera-lab."""

from __future__ import annotations

import io
import json
import time
from collections.abc import Iterator
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from hss_edge.commands import HEADER_B64, Commands, CommandVerifier, Outcome, _b64url, signing_input
from hss_edge.contract import build_topic, encode_event, event_issues, make_event
from hss_edge.contract.envelope import iso_to_epoch_ms
from hss_edge.log import Logger
from hss_edge.ptz import PTZ_PATH, PtzCommands
from hss_edge.sources.camera_lab import BenchClient, BenchError

from conftest import with_ptz
from fake_bench import FakeBench, Reply, free_port, raw_server, running_bench

POSITION = {"pan": 12.5, "tilt": -20.25, "zoom": 3.1}
BENCH_ANSWER = {
    "position": POSITION,
    "limits": {"pan": [-170, 170], "tilt": [-70, 10], "zoom": [1, 25]},
    "manual_hold": {"active": True, "remaining_s": 60.0},
}
NOW_MS = iso_to_epoch_ms("2026-12-15T15:00:05.000Z")
KEY = Ed25519PrivateKey.generate()
REASON = "reason-text-only-for-the-audit-of-the-tower"


@pytest.fixture
def bench() -> Iterator[FakeBench]:
    with running_bench() as fake:
        fake.set_post(PTZ_PATH, BENCH_ANSWER)
        yield fake


def _inventory(
    inventory: dict[str, Any], *, presets: list[int] | None = None, home: int | None = None
) -> dict[str, Any]:
    two = with_ptz(inventory)
    block = two["cameras"][-1]["ptz"]
    block["presets"] = [{"id": preset, "name": f"Preset {preset}"} for preset in presets or []]
    block["homePreset"] = home
    return two


def _handler(inventory: dict[str, Any], port: int, log: Logger, timeout: float = 2.0) -> PtzCommands:
    return PtzCommands(inventory=inventory, bench=BenchClient(port), log=log, timeout_sec=timeout)


def _request(action: str = "move", camera: str = "P-11-PTZ-1", **fields: Any) -> dict[str, Any]:
    return {"cameraId": camera, "action": action, "reason": REASON, **fields}


def test_move_posts_the_deltas_to_the_bench_and_answers_its_position(
    inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    outcome = _handler(with_ptz(inventory), bench.port, log).control(_request(panDelta=10, tiltDelta=-5))
    assert outcome == Outcome.ok({"position": POSITION})  # the result has only `position`: the contract is strict
    [post] = bench.posts
    assert post.path == "/api/ptz/control"
    assert post.body == {"action": "move", "pan_delta": 10.0, "tilt_delta": -5.0}
    assert post.headers["content-type"] == "application/json"
    assert post.headers["origin"] == f"http://127.0.0.1:{bench.port}"  # the bench refuses a POST without it


def test_a_move_without_one_delta_uses_zero(inventory: dict[str, Any], log: Logger, bench: FakeBench) -> None:
    _handler(with_ptz(inventory), bench.port, log).control(_request(panDelta=-45))
    assert bench.posts[0].body == {"action": "move", "pan_delta": -45.0, "tilt_delta": 0.0}


def test_zoom_and_home(inventory: dict[str, Any], log: Logger, bench: FakeBench) -> None:
    handler = _handler(with_ptz(inventory), bench.port, log)
    assert handler.control(_request("zoom", zoomDelta=-3)).status == "ok"
    assert handler.control(_request("home")).status == "ok"
    assert [post.body for post in bench.posts] == [{"action": "zoom", "zoom_delta": -3}, {"action": "home"}]


def test_a_preset_the_inventory_declares_goes_to_the_bench(
    inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    handler = _handler(_inventory(inventory, presets=[2, 5]), bench.port, log)
    assert handler.control(_request("preset", presetId=5)) == Outcome.ok({"position": POSITION})
    assert bench.posts[0].body == {"action": "preset", "preset_id": 5}


def test_a_preset_the_inventory_does_not_declare_is_unsupported_and_never_reaches_the_camera(
    inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    assert _handler(with_ptz(inventory), bench.port, log).control(_request("preset", presetId=1)) == Outcome.rejected(
        "unsupported"
    )
    assert _handler(_inventory(inventory, presets=[2]), bench.port, log).control(
        _request("preset", presetId=3)
    ) == Outcome.rejected("unsupported")
    assert bench.posts == []


def test_home_goes_to_the_home_preset_of_the_inventory_when_it_has_one(
    inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    _handler(_inventory(inventory, presets=[4], home=4), bench.port, log).control(_request("home"))
    assert bench.posts[0].body == {"action": "preset", "preset_id": 4}


def test_an_unknown_camera_and_a_camera_without_ptz(inventory: dict[str, Any], log: Logger, bench: FakeBench) -> None:
    handler = _handler(with_ptz(inventory), bench.port, log)
    assert handler.control(_request(camera="P-11-PTZ-2", panDelta=1)) == Outcome.rejected("unknown_camera")
    assert handler.control(_request(camera="P-11-PAN-1", panDelta=1)) == Outcome.rejected("unsupported")
    # An inventory without the PTZ camera (the panorama alone) has nothing to move.
    assert _handler(inventory, bench.port, log).control(_request(panDelta=1)) == Outcome.rejected("unknown_camera")
    assert bench.posts == []


@pytest.mark.parametrize(
    ("status", "code", "expected"),
    [
        (409, "busy", Outcome.rejected("busy")),
        (409, "not_connected", Outcome.rejected("camera_offline")),
        (409, "unsupported", Outcome.rejected("unsupported")),
        (404, "preset_not_found", Outcome.rejected("unsupported")),
        (502, "camera_error", Outcome.failed("internal")),
        (422, "invalid", Outcome.failed("internal")),
        (500, "something_new", Outcome.failed("internal")),
        (403, None, Outcome.failed("internal")),
    ],
)
def test_the_error_codes_of_the_bench_become_contract_error_codes(
    inventory: dict[str, Any], log: Logger, bench: FakeBench, *, status: int, code: str | None, expected: Outcome
) -> None:
    bench.set_post(PTZ_PATH, {"detail": "texto", **({"code": code} if code else {})}, status)
    assert _handler(with_ptz(inventory), bench.port, log).control(_request(panDelta=1)) == expected


@pytest.mark.parametrize(
    "reply",
    [
        {},
        {"position": None},
        {"position": {"pan": 1, "tilt": 1}},
        {"position": {"pan": "1", "tilt": 1, "zoom": 1}},
        {"position": {"pan": True, "tilt": 1, "zoom": 1}},
        {"position": {"pan": 181, "tilt": 0, "zoom": 1}},
        {"position": {"pan": 0, "tilt": -91, "zoom": 1}},
        {"position": {"pan": 0, "tilt": 0, "zoom": 0.5}},
        {"position": {"pan": 0, "tilt": 0, "zoom": 41}},
        [1, 2],
    ],
)
def test_a_position_outside_the_contract_is_failed_not_published(
    inventory: dict[str, Any], log: Logger, bench: FakeBench, reply: Any
) -> None:
    bench.set_post(PTZ_PATH, reply)
    assert _handler(with_ptz(inventory), bench.port, log).control(_request(panDelta=1)) == Outcome.failed("internal")


def test_a_reply_that_is_not_json_is_failed(inventory: dict[str, Any], log: Logger, bench: FakeBench) -> None:
    bench.post_replies[PTZ_PATH] = Reply(body=b"<html>no</html>", content_type="text/html")
    assert _handler(with_ptz(inventory), bench.port, log).control(_request(panDelta=1)) == Outcome.failed("internal")


def test_a_bench_that_is_down_is_camera_offline(inventory: dict[str, Any], log: Logger) -> None:
    assert _handler(with_ptz(inventory), free_port(), log).control(_request(panDelta=1)) == Outcome.failed(
        "camera_offline"
    )


def test_a_bench_that_hangs_ends_at_the_deadline(inventory: dict[str, Any], log: Logger, bench: FakeBench) -> None:
    bench.post_replies[PTZ_PATH] = Reply(body=json.dumps(BENCH_ANSWER).encode(), delay_sec=3.0)
    started = time.monotonic()
    outcome = _handler(with_ptz(inventory), bench.port, log, timeout=0.4).control(_request(panDelta=1))
    assert outcome == Outcome.failed("internal")
    assert time.monotonic() - started < 2.0


def test_a_bench_that_drips_its_reply_ends_at_the_deadline(inventory: dict[str, Any], log: Logger) -> None:
    head = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n"
    with raw_server([head] + [b"x"] * 50, 0.2) as port:
        started = time.monotonic()
        outcome = _handler(with_ptz(inventory), port, log, timeout=0.5).control(_request(panDelta=1))
    assert outcome == Outcome.failed("internal") and time.monotonic() - started < 2.0


def test_a_reply_bigger_than_the_bound_is_refused(bench: FakeBench) -> None:
    bench.post_replies[PTZ_PATH] = Reply(body=b"[" + b"1," * 200_000 + b"1]")
    with pytest.raises(BenchError) as error:
        BenchClient(bench.port).post_json(PTZ_PATH, {"action": "home"}, timeout_sec=2.0)
    assert error.value.reason == "too_large"


def test_a_post_without_the_origin_of_the_bench_is_refused_by_the_bench(bench: FakeBench) -> None:
    """The fake enforces the rule of the real bench: this guards the Origin header of `post_json`."""
    import http.client

    connection = http.client.HTTPConnection("127.0.0.1", bench.port, timeout=2)
    connection.request("POST", PTZ_PATH, body=b"{}", headers={"Content-Type": "application/json"})
    assert connection.getresponse().status == 403
    connection.close()


def test_the_log_has_the_camera_and_the_action_but_not_the_reason_or_the_bench_reply(
    inventory: dict[str, Any], log: Logger, log_stream: io.StringIO, bench: FakeBench
) -> None:
    bench.set_post(PTZ_PATH, {"detail": "password=SECRET 192.168.5.191", "code": "camera_error"}, 502)
    _handler(with_ptz(inventory), bench.port, log).control(_request(panDelta=1))
    text = log_stream.getvalue()
    assert '"cameraId":"P-11-PTZ-1"' in text and '"action":"move"' in text and '"errorCode":"internal"' in text
    assert REASON not in text and "SECRET" not in text and "192.168" not in text


# ------------------------------------------------------------------ signed command, end to end


def _signed(action: str, data: dict[str, Any]) -> tuple[bytes, str]:
    payload = {
        "cameraId": "P-11-PTZ-1",
        "action": action,
        "issuedBy": {"sub": "ana", "name": "Ana"},
        "reason": REASON,
        "expiresAt": "2026-12-15T15:00:30.000Z",
        "jti": "11111111-2222-4333-8444-555555555555",
        **data,
    }
    event = make_event(
        type="cl.gchub.cloud.cmd.ptz.req.v1", source="gchub/cloud", data=payload, seq=1, time="2026-12-15T15:00:00.000Z"
    )
    return encode_event(event), f"{HEADER_B64}..{_b64url(KEY.sign(signing_input(event)))}"


def _commands(log: Logger, ptz: PtzCommands | None) -> Commands:
    return Commands(
        point_id="P-11",
        verifier=CommandVerifier(KEY.public_key()),
        live=None,
        ptz=ptz,
        log=log,
        now_ms=lambda: NOW_MS,
        now_iso=lambda: "2026-12-15T15:00:05.000Z",
    )


def test_a_signed_ptz_command_moves_the_camera_and_the_response_is_valid(
    inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    commands = _commands(log, _handler(with_ptz(inventory), bench.port, log))
    payload, jws = _signed("move", {"panDelta": 10, "tiltDelta": 5})
    commands.offer(build_topic("P-11", "cmd_req", "ptz"), payload, jws)
    [response] = commands.process()
    assert (response.name, response.data["status"], response.data["errorCode"]) == ("ptz", "ok", None)
    assert response.data["result"] == {"position": POSITION}
    assert bench.posts[0].body == {"action": "move", "pan_delta": 10.0, "tilt_delta": 5.0}
    event = make_event(type="cl.gchub.edge.cmd.ptz.res.v1", source="gchub/edge/P-11", data=dict(response.data), seq=2)
    assert event_issues(build_topic("P-11", "cmd_res", "ptz"), event) == []


def test_a_ptz_command_with_a_bad_signature_never_reaches_the_bench(
    inventory: dict[str, Any], log: Logger, bench: FakeBench
) -> None:
    commands = _commands(log, _handler(with_ptz(inventory), bench.port, log))
    payload, _ = _signed("move", {"panDelta": 10})
    commands.offer(build_topic("P-11", "cmd_req", "ptz"), payload, f"{HEADER_B64}..{_b64url(bytes(64))}")
    [response] = commands.process()
    assert (response.data["status"], response.data["errorCode"]) == ("rejected", "bad_signature")
    assert bench.posts == []


def test_a_replayed_ptz_command_is_refused(inventory: dict[str, Any], log: Logger, bench: FakeBench) -> None:
    commands = _commands(log, _handler(with_ptz(inventory), bench.port, log))
    payload, jws = _signed("home", {})
    for _ in range(2):
        commands.offer(build_topic("P-11", "cmd_req", "ptz"), payload, jws)
    first, second = commands.process()
    assert first.data["status"] == "ok"
    assert (second.data["status"], second.data["errorCode"]) == ("rejected", "replayed")
    assert len(bench.posts) == 1


def test_an_edge_without_the_ptz_handler_answers_unsupported(log: Logger) -> None:
    commands = _commands(log, None)
    payload, jws = _signed("home", {})
    commands.offer(build_topic("P-11", "cmd_req", "ptz"), payload, jws)
    [response] = commands.process()
    assert (response.data["status"], response.data["errorCode"]) == ("rejected", "unsupported")
