"""Live video of the real edge (ADR 0019), port of `apps/simulator/src/edge/live.ts`.

`live.start` starts one publisher per session: ffmpeg reads the ANONYMIZED video of the camera of the session in the
camera-lab bench (`/api/preview.mjpg` of the panorama, `/ptz/api/preview.mjpg` of the PTZ, after the visionkit frame
filter), encodes H.264 Constrained Baseline (WebRTC plays it) and
pushes it to the cloud media relay at `<relay>/live/<sessionId>`, with the point id as user and the one-time token
of the command as password. The relay asks the cloud for every publish.

- The relay host comes from the edge configuration. A command never chooses where the video goes.
- The source is never the raw camera stream: only the bench output, the same frames the bench anonymizes.
- A publisher stops on `live.stop`, at `sessionExpiresAt` (the edge enforces it by itself), when ffmpeg exits and on
  shutdown.
- ffmpeg gets no shell. Its output is discarded: its errors may print the publish URL, which carries the token.
- Never log the token or the publish URL.
"""

from __future__ import annotations

import subprocess
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Protocol
from urllib.parse import quote

from .commands import Outcome
from .contract.envelope import iso_to_epoch_ms
from .log import Logger
from .mapping import PointMap
from .sources.base import Source
from .sources.camera_lab import PANORAMA_ROLE, bench_path

MAX_LIVE_SESSIONS = 2
START_CHECK_SEC = 1.0
STOP_GRACE_SEC = 3.0


@dataclass(frozen=True)
class LiveConfig:
    relay_host: str
    relay_port: int
    ffmpeg: str
    bench_port: int
    width: int = 1280


class Process(Protocol):
    def poll(self) -> int | None: ...

    def terminate(self) -> None: ...

    def kill(self) -> None: ...

    def wait(self, timeout: float | None = None) -> int: ...


Spawner = Callable[[Sequence[str]], Process]


def spawn(args: Sequence[str]) -> Process:
    return subprocess.Popen(  # noqa: S603 - fixed program from the configuration, argument list, no shell
        list(args), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True
    )


def publisher_args(config: LiveConfig, point_id: str, token: str, path: str, role: str = PANORAMA_ROLE) -> list[str]:
    """ffmpeg arguments: MJPEG of the camera of the bench role in, H.264 out over RTSP/TCP. The token goes only into
    the output URL."""
    source = f"http://127.0.0.1:{config.bench_port}{bench_path(role, '/api/preview.mjpg')}"
    output = f"rtsp://{quote(point_id, safe='')}:{quote(token, safe='')}@{config.relay_host}:{config.relay_port}/{path}"
    return [
        config.ffmpeg,
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-f",
        "mpjpeg",
        "-use_wallclock_as_timestamps",
        "1",
        "-i",
        source,
        "-an",
        "-vf",
        f"scale={config.width}:-2",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-tune",
        "zerolatency",
        "-profile:v",
        "baseline",
        "-pix_fmt",
        "yuv420p",
        "-g",
        "20",
        "-f",
        "rtsp",
        "-rtsp_transport",
        "tcp",
        output,
    ]


@dataclass
class _Session:
    camera_id: str
    process: Process
    expires_at: float  # monotonic


class LiveSessions:
    def __init__(
        self,
        *,
        point_id: str,
        config: LiveConfig,
        inventory: Mapping[str, Any],
        source: Source,
        log: Logger,
        now_ms: Callable[[], int],
        spawner: Spawner = spawn,
        monotonic: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
        max_sessions: int = MAX_LIVE_SESSIONS,
    ) -> None:
        self._point_id = point_id
        self._config = config
        # Camera id -> bench role of the cameras the bench serves (the panoramic and the PTZ one).
        self._role_of = PointMap.from_inventory(inventory).role_of_camera
        self._known_cameras = {camera["cameraId"] for camera in inventory.get("cameras", [])}
        self._source = source
        self._log = log
        self._now_ms = now_ms
        self._spawner = spawner
        self._monotonic = monotonic
        self._sleep = sleep
        self._max = max_sessions
        self._sessions: dict[str, _Session] = {}
        self._lock = threading.Lock()

    def start(self, request: Mapping[str, Any]) -> Outcome:  # noqa: PLR0911 - one return per check, in order
        camera_id: str = request["cameraId"]
        session_id: str = request["sessionId"]
        if camera_id not in self._known_cameras:
            return Outcome.rejected("unknown_camera")
        role = self._role_of.get(camera_id)
        if role is None:
            return Outcome.rejected("unsupported")
        online = {camera.camera_id: camera.online for camera in self._source.cameras()}
        if not online.get(camera_id, False):
            # Offline includes "anonymization not confirmed": no video leaves without it.
            return Outcome.rejected("camera_offline")
        remaining_sec = (iso_to_epoch_ms(request["sessionExpiresAt"]) - self._now_ms()) / 1000
        if remaining_sec <= 0:
            return Outcome.rejected("expired")
        self.reap()
        with self._lock:
            if session_id in self._sessions:
                return Outcome.ok({"sessionId": session_id})
            if len(self._sessions) >= self._max:
                return Outcome.rejected("busy")
        args = publisher_args(self._config, self._point_id, request["publishToken"], request["publishPath"], role)
        try:
            process = self._spawner(args)
        except OSError as error:
            self._log.error("live publisher cannot start", error=type(error).__name__)
            return Outcome.failed("internal")
        # ffmpeg fails fast on a refused publish or a missing bench: check it is still running.
        self._sleep(START_CHECK_SEC)
        code = process.poll()
        if code is not None:
            self._log.warn("live publisher ended at start", sessionId=session_id, cameraId=camera_id, exitCode=code)
            return Outcome.failed("internal")
        with self._lock:
            self._sessions[session_id] = _Session(camera_id, process, self._monotonic() + remaining_sec)
        self._log.info("live publisher started", sessionId=session_id, cameraId=camera_id, seconds=int(remaining_sec))
        return Outcome.ok({"sessionId": session_id})

    def stop(self, request: Mapping[str, Any]) -> Outcome:
        session_id: str = request["sessionId"]
        with self._lock:
            session = self._sessions.get(session_id)
            if session is not None and session.camera_id != request["cameraId"]:
                return Outcome.rejected("unknown_camera")
            if session is not None:
                del self._sessions[session_id]
        if session is not None:
            # Answer at once: the cloud waits a few seconds only. ffmpeg closes its RTSP session in the background.
            self._end(session_id, session, "stopped", wait=False)
        # Stopping an unknown or ended session is fine: the result is the same, no publisher.
        return Outcome.ok({"sessionId": session_id})

    def reap(self) -> None:
        """Ends expired sessions and forgets the ones whose ffmpeg exited. Called on every agent tick."""
        now = self._monotonic()
        ended: list[tuple[str, _Session, str]] = []
        with self._lock:
            for session_id, session in list(self._sessions.items()):
                if session.process.poll() is not None:
                    ended.append((session_id, session, "failed"))
                elif now >= session.expires_at:
                    ended.append((session_id, session, "expired"))
                else:
                    continue
                del self._sessions[session_id]
        for session_id, session, reason in ended:
            self._end(session_id, session, reason, wait=False)

    def stop_all(self) -> None:
        with self._lock:
            sessions = list(self._sessions.items())
            self._sessions.clear()
        for session_id, session in sessions:
            self._end(session_id, session, "shutdown")

    def active(self) -> int:
        with self._lock:
            return len(self._sessions)

    def _end(self, session_id: str, session: _Session, reason: str, *, wait: bool = True) -> None:
        """SIGTERM now. The grace wait (and SIGKILL after it) runs here on shutdown, in the background otherwise."""
        process = session.process
        if process.poll() is None:
            process.terminate()
            if wait:
                _reap(process)
            else:
                threading.Thread(target=_reap, args=(process,), daemon=True).start()
        self._log.info("live publisher ended", sessionId=session_id, cameraId=session.camera_id, reason=reason)


def _reap(process: Process) -> None:
    try:
        process.wait(STOP_GRACE_SEC)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(STOP_GRACE_SEC)
