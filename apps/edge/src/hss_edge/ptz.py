"""PTZ command of the real edge (Fase 6, ADR 0033), port of `ptz` in `apps/simulator/src/edge/commands.ts`.

The Torre de Control sends a signed `ptz` command: `move` (pan and tilt in degrees, tilt positive UP), `zoom` (steps),
`preset` or `home`. The command was already checked (signature, freshness, replay, schema) by `commands.py`. This
handler maps `cameraId` to the PTZ of the camera-lab bench and asks the bench to move it:

    POST http://127.0.0.1:<port>/api/ptz/control      {"action": "move", "pan_delta": 10.0, "tilt_delta": 0.0}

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
from collections.abc import Mapping
from typing import Any, Protocol

from .commands import Outcome
from .log import Logger
from .mapping import PointMap
from .sources.camera_lab import CODE, BenchError

PTZ_PATH = "/api/ptz/control"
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
    def post_json(self, path: str, body: Mapping[str, Any], *, timeout_sec: float) -> tuple[int, object]: ...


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
        try:
            status, reply = self._bench.post_json(PTZ_PATH, body, timeout_sec=self._timeout)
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

    @staticmethod
    def _body(action: str, request: Mapping[str, Any], ptz: Mapping[str, Any]) -> dict[str, Any] | None:
        """The body for the bench, built from the checked request, never from a copy of it. `None`: no such preset."""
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


def _short(value: str) -> str:
    return value if CODE.fullmatch(value) is not None else "other"
