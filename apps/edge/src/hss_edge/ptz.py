"""PTZ command of the real edge (Fase 6, ADR 0033), port of `ptz` in `apps/simulator/src/edge/commands.ts`.

The Torre de Control sends a signed `ptz` command: `move` (pan and tilt in degrees, tilt positive UP), `zoom`
(steps), `preset`, `home` or `aim` (a point of the panoramic frame). The command was already checked (signature,
freshness, replay, schema) by `commands.py`. This handler maps `cameraId` to the PTZ of the camera-lab bench and
asks the bench to move it:

    POST http://127.0.0.1:<port>/api/ptz/control      {"action": "move", "pan_delta": 10.0, "tilt_delta": 0.0}

For `aim` the edge first asks the bench to point through its calibration (`POST /api/mapping/aim`, `{"x", "y"}`)
and then reads the position with a move of 0 degrees. With less than 3 calibration points it answers `not_found`.

The bench clamps the move to the real range of the camera, waits for the PTZ to stop and answers its position in the
units of the contract (`pan` and `tilt` in degrees, `zoom` as magnification). The edge answers that position.

- The camera must be the PTZ one of the inventory and the one the bench serves (`PointMap.role_of_camera`). A
  panoramic camera has no PTZ: `unsupported`.
- A preset must be one of `ptz.presets` of the inventory. `home` goes to `ptz.homePreset` when the inventory has one,
  else to the home of the bench (pan 0, tilt 0, zoom 1 unless the bench has another one set).
- Every request to the bench has a total deadline (`PTZ_TIMEOUT_SEC`, less than the 15 s the app waits): a bench that
  hangs delays the agent loop by that much at most. The reply of the bench is untrusted: a position out of the range
  of the contract or an unknown error code is `failed` / `internal`.
- The log has the camera id, the action and the outcome. It never has the reason of the operator or the bench reply.
"""

from __future__ import annotations

import math
import time
from collections.abc import Mapping
from typing import Any, Protocol

from .commands import Outcome
from .log import Logger
from .mapping import PointMap
from .sources.camera_lab import CODE, REQUEST_TIMEOUT_SEC, BenchError

PTZ_PATH = "/api/ptz/control"
AIM_PATH = "/api/mapping/aim"
MAPPING_PATH = "/api/mapping"
PANORAMA_STATUS_PATH = "/api/status"
MLAC_STATUS_PATH = "/api/mlac/status"
# States of `MLAC_STATUS_PATH` while the calibration moves the PTZ.
RUNNING_STAGES = ("capturing", "matching", "checking")
# All the requests of one command to the bench. With `PROCESS_BUDGET_SEC` it stays under the 15 s the app waits.
COMMAND_DEADLINE_SEC = 12.0
# The bench interpolates between saved calibration points: it needs 3 of them.
MIN_CALIBRATION_POINTS = 3
PTZ_ROLE = "ptz"
# A move ends within the ONVIF deadlines of the bench; the app waits 15 s (`PTZ_TIMEOUT_MS`).
PTZ_TIMEOUT_SEC = 10.0
# Bench error code -> (status, contract error code) of the response.
BENCH_ERRORS: Mapping[str, tuple[str, str]] = {
    "busy": ("rejected", "busy"),
    "not_connected": ("rejected", "camera_offline"),
    "unsupported": ("rejected", "unsupported"),
    "preset_not_found": ("rejected", "unsupported"),
    "camera_error": ("failed", "internal"),
}
POSITION_RANGES = {"pan": (-180.0, 180.0), "tilt": (-90.0, 90.0), "zoom": (1.0, 40.0)}


class PtzBench(Protocol):
    def get_json(self, path: str, *, timeout_sec: float | None = None) -> object: ...

    def post_json(self, path: str, body: Mapping[str, Any], *, timeout_sec: float) -> tuple[int, object]: ...


class DeadlineBench:
    """The bench for one command: all its requests share one deadline. Past it, `BenchError("timeout")`."""

    def __init__(self, bench: PtzBench, seconds: float = COMMAND_DEADLINE_SEC) -> None:
        self._bench = bench
        self._end = time.monotonic() + seconds

    def _left(self, most: float) -> float:
        left = self._end - time.monotonic()
        if left <= 0:
            raise BenchError("timeout")
        return min(left, most)

    def get_json(self, path: str, *, timeout_sec: float | None = None) -> object:
        return self._bench.get_json(path, timeout_sec=self._left(timeout_sec or REQUEST_TIMEOUT_SEC))

    def post_json(self, path: str, body: Mapping[str, Any], *, timeout_sec: float) -> tuple[int, object]:
        return self._bench.post_json(path, body, timeout_sec=self._left(timeout_sec))


def mlac_running(bench: PtzBench, timeout_sec: float = REQUEST_TIMEOUT_SEC) -> bool:
    """A bench without the calibration module (`status`) runs none. Raises `BenchError` when it does not answer."""
    try:
        reply = bench.get_json(MLAC_STATUS_PATH, timeout_sec=timeout_sec)
    except BenchError as error:
        if error.reason == "status":
            return False
        raise
    return isinstance(reply, Mapping) and reply.get("state") in RUNNING_STAGES


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)


def _position(reply: object) -> dict[str, float] | None:
    """The position of a bench reply, or `None` when it is not 3 finite numbers inside the contract ranges."""
    raw = reply.get("position") if isinstance(reply, Mapping) else None
    if not isinstance(raw, Mapping):
        return None
    position: dict[str, float] = {}
    for key, (low, high) in POSITION_RANGES.items():
        value = _number(raw.get(key))
        if value is None or not low <= value <= high:
            return None
        position[key] = round(value, 2)
    return position


class PtzCommands:
    def __init__(
        self, *, inventory: Mapping[str, Any], bench: PtzBench, log: Logger, timeout_sec: float = PTZ_TIMEOUT_SEC
    ) -> None:
        cameras = {camera["cameraId"]: camera for camera in inventory.get("cameras", [])}
        self._cameras = cameras
        self._role_of = PointMap.from_inventory(inventory).role_of_camera
        self._bench = bench
        self._log = log
        self._timeout = timeout_sec

    def control(self, request: Mapping[str, Any]) -> Outcome:
        camera_id: str = request["cameraId"]
        action: str = request["action"]
        outcome = self._run(camera_id, action, request)
        self._log.info(
            "ptz command", cameraId=camera_id, action=action, status=outcome.status, errorCode=outcome.error_code
        )
        return outcome

    def _run(self, camera_id: str, action: str, request: Mapping[str, Any]) -> Outcome:  # noqa: PLR0911 - per check
        camera = self._cameras.get(camera_id)
        if camera is None:
            return Outcome.rejected("unknown_camera")
        if camera.get("role") != PTZ_ROLE or self._role_of.get(camera_id) != PTZ_ROLE:
            return Outcome.rejected("unsupported")  # a panoramic camera has no PTZ
        ptz = camera.get("ptz") or {}
        body = self._body(action, request, ptz)
        if body is None:
            return Outcome.rejected("unsupported")  # a preset the inventory does not declare
        bench = DeadlineBench(self._bench)
        try:
            # The calibration owns the PTZ until it ends: a manual move would ruin it (VIS-04).
            if mlac_running(bench, min(self._timeout, REQUEST_TIMEOUT_SEC)):
                return Outcome.rejected("busy")
            if action == "aim":
                refused = self._aim(bench, camera_id, request)
                if refused is not None:
                    return refused
            status, reply = bench.post_json(PTZ_PATH, body, timeout_sec=self._timeout)
        except BenchError as error:
            self._log.warn("ptz command: the bench did not answer", cameraId=camera_id, reason=_short(error.reason))
            return Outcome.failed("camera_offline" if error.reason == "unreachable" else "internal")
        if status == 200:
            position = _position(reply)
            if position is None:
                self._log.warn("ptz command: the bench answered a position out of the contract", cameraId=camera_id)
                return Outcome.failed("internal")
            return Outcome.ok({"position": position})
        code = reply.get("code") if isinstance(reply, Mapping) else None
        known = BENCH_ERRORS.get(code) if isinstance(code, str) else None
        self._log.warn(
            "ptz command refused by the bench",
            cameraId=camera_id,
            httpStatus=status,
            code=_short(code) if isinstance(code, str) else "none",
        )
        if known is None:
            return Outcome.failed("internal")
        return Outcome(known[0], known[1], None)

    def _aim(self, bench: PtzBench, camera_id: str, request: Mapping[str, Any]) -> Outcome | None:
        """Points the PTZ at a point of the panoramic frame through the calibration of the bench. `None`: it did,
        and the caller reads the position with a move of 0 degrees (it waits for the PTZ to stop). Raises
        `BenchError`."""
        if calibration_points(bench) < MIN_CALIBRATION_POINTS:
            return Outcome.rejected("not_found")  # not calibrated: run MLAC first
        x, y = float(request["x"]), float(request["y"])
        # The Torre shows the frame of the bench, turned 180 degrees for a camera that hangs upside down.
        # The calibration of the bench works on the frame as the camera sends it.
        status_reply = bench.get_json(PANORAMA_STATUS_PATH)
        if isinstance(status_reply, Mapping) and status_reply.get("rotated") is True:
            x, y = 1.0 - x, 1.0 - y
        status, _reply = bench.post_json(AIM_PATH, {"x": x, "y": y}, timeout_sec=self._timeout)
        if status == 200:
            return None
        self._log.warn("ptz aim refused by the bench", cameraId=camera_id, httpStatus=status)
        if status == 404:
            return Outcome.rejected("unsupported")  # the mapping module is off
        return Outcome.rejected("busy") if status == 409 else Outcome.failed("internal")

    @staticmethod
    def _body(action: str, request: Mapping[str, Any], ptz: Mapping[str, Any]) -> dict[str, Any] | None:
        """The body for the bench, built from the checked request, never from a copy of it. `None`: no such preset."""
        if action == "aim":
            return {"action": "move", "pan_delta": 0.0, "tilt_delta": 0.0}
        if action == "move":
            # The contract defaults both deltas to 0: a request may leave one out.
            return {
                "action": "move",
                "pan_delta": float(request.get("panDelta", 0)),
                "tilt_delta": float(request.get("tiltDelta", 0)),
            }
        if action == "zoom":
            return {"action": "zoom", "zoom_delta": int(request["zoomDelta"])}
        declared = {preset["id"] for preset in ptz.get("presets", [])}
        if action == "preset":
            preset_id = int(request["presetId"])
            return {"action": "preset", "preset_id": preset_id} if preset_id in declared else None
        home_preset = ptz.get("homePreset")
        if home_preset is not None and home_preset in declared:
            return {"action": "preset", "preset_id": int(home_preset)}
        return {"action": "home"}


def calibration_points(bench: PtzBench) -> int:
    """Calibration points saved on the bench, 0 when the reply has none. Raises `BenchError`."""
    reply = bench.get_json(MAPPING_PATH)
    points = reply.get("points") if isinstance(reply, Mapping) else None
    return len(points) if isinstance(points, list) else 0


def _short(value: str) -> str:
    return value if CODE.fullmatch(value) is not None else "other"
