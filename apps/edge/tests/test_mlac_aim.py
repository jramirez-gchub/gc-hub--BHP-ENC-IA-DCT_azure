"""`ptz aim` and the `mlac` command (contract 2.2) against a fake bench."""

from __future__ import annotations

import io
from collections.abc import Mapping
from typing import Any

import pytest

from hss_edge.commands import Outcome, canonical_json
from hss_edge.contract.validate import response_issues
from hss_edge.log import Logger
from hss_edge.mlac import REQUIREMENTS, MlacCommands
from hss_edge.ptz import DeadlineBench, PtzCommands
from hss_edge.sources.camera_lab import BenchError

PTZ_ID = "P-11-PTZ-1"
POSITION = {"pan": 10.0, "tilt": -5.0, "zoom": 1.0}


class Bench:
    def __init__(self) -> None:
        self.points = 4
        self.rotated = False
        self.failing: list[str] = []
        self.status: dict[str, Any] = {"state": "idle", "stage_done": 0, "stage_total": 0, "elapsed_s": 0.0}
        self.replies: dict[str, int] = {}
        self.posts: list[tuple[str, dict[str, Any]]] = []
        self.down = False

    def get_json(self, path: str, *, timeout_sec: float | None = None) -> object:
        if self.down:
            raise BenchError("unreachable")
        replies = {
            "/api/mapping": {"points": [{}] * self.points},
            "/api/mlac/status": self.status,
            "/api/status": {"rotated": self.rotated},
            "/api/mlac/requirements": {
                "requirements": [{"id": name, "ok": name not in self.failing} for name in REQUIREMENTS]
            },
        }
        return replies[path]

    def post_json(self, path: str, body: Mapping[str, Any], *, timeout_sec: float) -> tuple[int, object]:
        self.posts.append((path, dict(body)))
        status = self.replies.get(path, 200)
        return status, {"position": POSITION} if status == 200 else {"detail": "no"}


@pytest.fixture
def bench() -> Bench:
    return Bench()


def _log() -> Logger:
    return Logger(io.StringIO())


def _aim(inventory: dict[str, Any], bench: Bench) -> Outcome:
    commands = PtzCommands(inventory=inventory, bench=bench, log=_log())
    return commands.control({"cameraId": PTZ_ID, "action": "aim", "x": 0.25, "y": 0.75})


def _mlac(inventory: dict[str, Any], bench: Bench, action: str) -> Outcome:
    return MlacCommands(inventory=inventory, bench=bench, log=_log()).control({"cameraId": PTZ_ID, "action": action})


def test_aim_points_through_the_calibration_and_reads_the_position(inventory_ptz: dict[str, Any], bench: Bench) -> None:
    assert _aim(inventory_ptz, bench) == Outcome.ok({"position": POSITION})
    assert bench.posts == [
        ("/api/mapping/aim", {"x": 0.25, "y": 0.75}),
        ("/api/ptz/control", {"action": "move", "pan_delta": 0.0, "tilt_delta": 0.0}),
    ]


def test_aim_on_a_turned_panorama_sends_the_point_of_the_unturned_frame(
    inventory_ptz: dict[str, Any], bench: Bench
) -> None:
    bench.rotated = True
    assert _aim(inventory_ptz, bench).status == "ok"
    assert bench.posts[0] == ("/api/mapping/aim", {"x": 0.75, "y": 0.25})


def test_aim_without_calibration_moves_nothing(inventory_ptz: dict[str, Any], bench: Bench) -> None:
    bench.points = 2
    assert _aim(inventory_ptz, bench) == Outcome.rejected("not_found")
    assert bench.posts == []


def test_aim_refused_by_the_bench_is_busy(inventory_ptz: dict[str, Any], bench: Bench) -> None:
    bench.replies["/api/mapping/aim"] = 409
    assert _aim(inventory_ptz, bench) == Outcome.rejected("busy")


@pytest.mark.parametrize(
    ("lab_state", "state", "stage"),
    [("idle", "idle", None), ("matching", "running", "matching"), ("failed", "failed", None)],
)
def test_mlac_status_is_a_valid_response(
    inventory_ptz: dict[str, Any], bench: Bench, lab_state: str, state: str, stage: str | None
) -> None:
    bench.status = {
        "state": lab_state,
        "stage_done": 3,
        "stage_total": 12,
        "elapsed_s": 90.5,
        "message": "pocos puntos" * 100,
    }
    outcome = _mlac(inventory_ptz, bench, "status")
    assert outcome.status == "ok"
    assert outcome.result is not None
    assert (outcome.result["state"], outcome.result["stage"], outcome.result["points"]) == (state, stage, 4)
    assert bench.posts == []
    data = {
        "requestId": "0b6f1e1e-3f0a-4b8e-9d3c-2f1a7c9e5d10",
        "status": "ok",
        "errorCode": None,
        "completedAt": "2026-12-16T10:00:00-03:00",
        "result": dict(outcome.result),
    }
    assert response_issues("mlac", data) == []


def test_mlac_start_and_cancel_reach_the_bench(inventory_ptz: dict[str, Any], bench: Bench) -> None:
    bench.replies["/api/mlac/start"] = 202
    assert _mlac(inventory_ptz, bench, "start").status == "ok"
    assert _mlac(inventory_ptz, bench, "cancel").status == "ok"
    assert [path for path, _ in bench.posts] == ["/api/mlac/start", "/api/mlac/cancel"]


@pytest.mark.parametrize(("reply", "code"), [(409, "busy"), (404, "unsupported")])
def test_mlac_refused_by_the_bench(inventory_ptz: dict[str, Any], bench: Bench, reply: int, code: str) -> None:
    bench.replies["/api/mlac/start"] = reply
    assert _mlac(inventory_ptz, bench, "start") == Outcome.rejected(code)


def test_mlac_does_not_start_without_its_requirements(inventory_ptz: dict[str, Any], bench: Bench) -> None:
    bench.failing = ["gpu_matcher"]
    stream = io.StringIO()
    commands = MlacCommands(inventory=inventory_ptz, bench=bench, log=Logger(stream))
    assert commands.control({"cameraId": PTZ_ID, "action": "start"}) == Outcome.rejected("busy")
    assert bench.posts == []
    assert "gpu_matcher" in stream.getvalue()
    status = commands.control({"cameraId": PTZ_ID, "action": "status"})
    assert status.result is not None
    assert {"id": "gpu_matcher", "ok": False} in status.result["requirements"]


def test_a_bench_without_requirements_does_not_start(inventory_ptz: dict[str, Any], bench: Bench) -> None:
    def old(path: str, *, timeout_sec: float | None = None) -> object:
        raise BenchError("status")

    bench.get_json = old  # type: ignore[method-assign]
    assert _mlac(inventory_ptz, bench, "start") == Outcome.rejected("busy")
    assert bench.posts == []


def test_mlac_without_bench_or_ptz(inventory: dict[str, Any], inventory_ptz: dict[str, Any], bench: Bench) -> None:
    bench.down = True
    assert _mlac(inventory_ptz, bench, "status") == Outcome.failed("camera_offline")
    other = MlacCommands(inventory=inventory_ptz, bench=bench, log=_log())
    assert other.control({"cameraId": "P-11-PTZ-9", "action": "start"}) == Outcome.rejected("unknown_camera")


@pytest.mark.parametrize("action", ["aim", "move"])
def test_the_ptz_is_busy_while_mlac_runs(inventory_ptz: dict[str, Any], bench: Bench, action: str) -> None:
    bench.status = {"state": "matching"}
    commands = PtzCommands(inventory=inventory_ptz, bench=bench, log=_log())
    request = {"cameraId": PTZ_ID, "action": action, "x": 0.5, "y": 0.5, "panDelta": 5}
    assert commands.control(request) == Outcome.rejected("busy")
    assert bench.posts == []


def test_a_bench_without_calibration_module_moves_the_ptz(inventory_ptz: dict[str, Any], bench: Bench) -> None:
    reply = bench.get_json

    def without_mlac(path: str, *, timeout_sec: float | None = None) -> object:
        if path == "/api/mlac/status":
            raise BenchError("status")
        return reply(path)

    bench.get_json = without_mlac  # type: ignore[method-assign]
    assert _aim(inventory_ptz, bench).status == "ok"


def test_the_requests_of_one_command_share_its_deadline(bench: Bench) -> None:
    with pytest.raises(BenchError, match="timeout"):
        DeadlineBench(bench, seconds=0).get_json("/api/mapping")


def test_small_coordinates_are_signed_as_javascript_writes_them() -> None:
    assert canonical_json({"x": 0.00001, "y": 1e-7, "z": 0.0000015}) == '{"x":0.00001,"y":1e-7,"z":0.0000015}'
