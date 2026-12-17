"""MLAC command of the real edge (contract 2.2, ADR 0037): automatic calibration of the panoramic camera and the PTZ.

The calibration runs in camera-lab (`calibracion_automatica`) and takes minutes. The command only starts it, reads
its state or cancels it:

    POST http://127.0.0.1:<port>/api/mlac/start | /api/mlac/cancel
    GET  http://127.0.0.1:<port>/api/mlac/status
    GET  http://127.0.0.1:<port>/api/mlac/requirements

`start` runs only when every requirement is met. The log names the ones that fail.

The camera checks are the ones of `ptz.py`. The reply of the bench is untrusted: every field is checked and bounded.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from typing import Any

from .commands import Outcome
from .log import Logger
from .mapping import PointMap
from .ptz import (
    MLAC_STATUS_PATH,
    PTZ_ROLE,
    RUNNING_STAGES,
    DeadlineBench,
    PtzBench,
    calibration_points,
)
from .sources.camera_lab import BenchError

START_PATH = "/api/mlac/start"
CANCEL_PATH = "/api/mlac/cancel"
REQUIREMENTS_PATH = "/api/mlac/requirements"
REQUIREMENTS = ("cameras", "panorama_stream", "gpu_matcher", "no_calibration", "no_manual_work", "not_recording")
# The bench has no requirements to report, or reports one this edge does not know: it needs an update.
OLD_BENCH = "box_software"
MLAC_TIMEOUT_SEC = 10.0
FINAL_STATES = ("done", "failed", "cancelled")
MAX_MESSAGE_CHARS = 300
MAX_STAGE = 100_000
MAX_ELAPSED_SEC = 86_400.0


def _count(value: object, limit: int = MAX_STAGE) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        return 0
    return min(max(value, 0), limit)


def _result(reply: object, points: int, requirements: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The result of the contract from a status of the bench, or `None` when the state is unknown."""
    if not isinstance(reply, Mapping):
        return None
    raw = reply.get("state")
    if raw in RUNNING_STAGES:
        state, stage = "running", raw
    elif raw == "idle" or raw in FINAL_STATES:
        state, stage = raw, None
    else:
        return None
    elapsed = reply.get("elapsed_s")
    if isinstance(elapsed, bool) or not isinstance(elapsed, (int, float)) or not math.isfinite(elapsed):
        elapsed = 0.0
    message = reply.get("message")
    return {
        "state": state,
        "stage": stage,
        "stageDone": _count(reply.get("stage_done")),
        "stageTotal": _count(reply.get("stage_total")),
        "elapsedSec": min(max(float(elapsed), 0.0), MAX_ELAPSED_SEC),
        "points": min(points, 10_000),
        "message": message[:MAX_MESSAGE_CHARS] if isinstance(message, str) and message else None,
        "requirements": requirements,
    }


class MlacCommands:
    """Runs one checked `mlac` command against the bench."""

    def __init__(self, *, inventory: Mapping[str, Any], bench: PtzBench, log: Logger) -> None:
        self._cameras = {camera["cameraId"]: camera for camera in inventory["cameras"]}
        self._role_of = PointMap.from_inventory(inventory).role_of_camera
        self._bench = bench
        self._log = log
        self._failed: list[str] = []

    def _requirements(self, bench: PtzBench) -> list[dict[str, Any]]:
        """Fail closed: a requirement that the bench does not report as met is not met. Logs each change."""
        try:
            reply = bench.get_json(REQUIREMENTS_PATH)
        except BenchError as error:
            if error.reason == "unreachable":
                raise
            reply = None
        raw = reply.get("requirements") if isinstance(reply, Mapping) else None
        met = {
            item.get("id"): item.get("ok") is True
            for item in (raw if isinstance(raw, list) else [])
            if isinstance(item, Mapping) and isinstance(item.get("id"), str)
        }
        result = [{"id": name, "ok": met.get(name, False)} for name in REQUIREMENTS if name in met]
        if len(result) != len(REQUIREMENTS) or any(not ok for name, ok in met.items() if name not in REQUIREMENTS):
            result.append({"id": OLD_BENCH, "ok": False})
        failed = [str(item["id"]) for item in result if not item["ok"]]
        if failed != self._failed:  # once per change: the tower asks every few seconds
            self._failed = failed
            if failed:
                self._log.warn("mlac requirements not met", failed=",".join(failed))
        return result

    def control(self, request: Mapping[str, Any]) -> Outcome:
        camera_id: str = request["cameraId"]
        action: str = request["action"]
        outcome = self._run(camera_id, action)
        self._log.info(
            "mlac command", cameraId=camera_id, action=action, status=outcome.status, errorCode=outcome.error_code
        )
        return outcome

    def _run(self, camera_id: str, action: str) -> Outcome:  # noqa: PLR0911 - one return per check, in order
        camera = self._cameras.get(camera_id)
        if camera is None:
            return Outcome.rejected("unknown_camera")
        if camera.get("role") != PTZ_ROLE or self._role_of.get(camera_id) != PTZ_ROLE:
            return Outcome.rejected("unsupported")
        bench = DeadlineBench(self._bench)
        try:
            if action == "start":
                failed = [item["id"] for item in self._requirements(bench) if not item["ok"]]
                if failed:
                    self._log.warn("mlac start refused: requirements not met", failed=",".join(failed))
                    return Outcome.rejected("busy")
            if action != "status":
                path = START_PATH if action == "start" else CANCEL_PATH
                status, _reply = bench.post_json(path, {}, timeout_sec=MLAC_TIMEOUT_SEC)
                if status == 404:
                    return Outcome.rejected("unsupported")  # the calibration module is off
                if status == 409:
                    return Outcome.rejected("busy")  # cameras not connected, or another calibration runs
                if status not in (200, 202):
                    return Outcome.failed("internal")
            reply = bench.get_json(MLAC_STATUS_PATH)
            result = _result(reply, calibration_points(bench), self._requirements(bench))
        except BenchError as error:
            self._log.warn("mlac command: the bench did not answer", cameraId=camera_id)
            return Outcome.failed("camera_offline" if error.reason == "unreachable" else "internal")
        if result is None:
            return Outcome.failed("internal")
        return Outcome.ok(result)
