"""Snapshots of the real edge (DIF-02, ADR 0019), port of `apps/simulator/src/edge/snapshots.ts`.

The cloud sends a signed `snapshot` command per online camera every 30 s. The edge takes the current frame of the
camera-lab bench (`/api/frame.jpg`, after the visionkit frame filter), answers with its SHA-256 and size, and then
uploads the file:

    PUT {upload URL}/api/edge/v1/snapshots/{requestId}
    Authorization: Bearer <upload token>   Content-Type: image/jpeg   Content-Length   X-Content-SHA256   X-Point-Id

The cloud stores the file only if size and hash match the response. 404 (response not applied yet), 408, 425, 429 and
5xx are retried a few times. A snapshot is not evidence: it is never written to disk.

Fail closed, same proof as the photo of a finding (`sources/camera_lab.py`): the frame leaves only if the bench reports
the visionkit anonymization active for the camera and ITS OWN drawings off (the status of that camera: the PTZ has its
own switch), both before AND after the frame is read. Each camera of the point (panorama and PTZ) has its frame at
its own bench route (`/api/frame.jpg`, `/ptz/api/frame.jpg`).
"""

from __future__ import annotations

import hashlib
import ssl
import threading
import time
from collections.abc import Callable, Mapping
from typing import Any, Protocol

from .commands import Outcome
from .log import Logger
from .mapping import PointMap
from .sources.camera_lab import BenchError, _anonymized, _drawings_off, bench_path
from .uploader import DONE_STATUSES, MAX_THUMBNAIL_BYTES, RETRY_STATUSES, Sender

UPLOAD_ATTEMPTS = 6
FIRST_RETRY_SEC = 1.0
MAX_RETRY_SEC = 8.0


class Bench(Protocol):
    def get_json(self, path: str) -> object: ...

    def get_frame(self, role: str) -> bytes: ...


class Snapshots:
    def __init__(
        self,
        *,
        point_id: str,
        inventory: Mapping[str, Any],
        bench: Bench,
        sender: Sender | None,
        token: str | None,
        log: Logger,
        now_iso: Callable[[], str],
        sleep: Callable[[float], None] = time.sleep,
        background: bool = True,
    ) -> None:
        self._point_id = point_id
        cameras = inventory.get("cameras", [])
        self._known = {camera["cameraId"] for camera in cameras}
        # Camera id -> bench role of the cameras the bench serves (the panoramic and the PTZ one).
        self._role_of = PointMap.from_inventory(inventory).role_of_camera
        self._bench = bench
        self._sender = sender
        self._token = token
        self._log = log
        self._now_iso = now_iso
        self._sleep = sleep
        self._background = background

    def take(self, request: Mapping[str, Any], request_id: str) -> Outcome:  # noqa: PLR0911 - one return per check
        camera_id: str = request["cameraId"]
        if camera_id not in self._known:
            return Outcome.rejected("unknown_camera")
        role = self._role_of.get(camera_id)
        if role is None or self._sender is None:
            # Without the upload there is nowhere to put the file.
            return Outcome.rejected("unsupported")
        try:
            if not self._proof(role):
                return Outcome.rejected("camera_offline")
            captured_at = self._now_iso()
            frame = self._bench.get_frame(role)
            if not self._proof(role):
                return Outcome.rejected("camera_offline")
        except BenchError as error:
            self._log.warn("snapshot not taken", cameraId=camera_id, reason=error.reason)
            return Outcome.failed("camera_offline")
        if len(frame) > MAX_THUMBNAIL_BYTES:
            self._log.warn("snapshot larger than the contract limit", cameraId=camera_id, bytes=len(frame))
            return Outcome.failed("internal")
        digest = hashlib.sha256(frame).hexdigest()
        result = {"thumbnail": {"sha256": digest, "bytes": len(frame)}, "capturedAt": captured_at, "anonymized": True}
        return Outcome("ok", None, result, after=lambda: self._upload_later(request_id, frame, digest))

    def _proof(self, role: str) -> bool:
        anonymization = self._bench.get_json("/api/anonimizacion")
        health = self._bench.get_json("/api/health")
        status = self._bench.get_json(bench_path(role, "/api/status"))
        return (
            _anonymized(anonymization, health, role)
            and isinstance(status, Mapping)
            and _drawings_off(status)
            and status.get("state") == "live"
        )

    def _upload_later(self, request_id: str, frame: bytes, digest: str) -> None:
        if not self._background:
            self.upload(request_id, frame, digest)
            return
        threading.Thread(target=self.upload, args=(request_id, frame, digest), daemon=True).start()

    def upload(self, request_id: str, frame: bytes, digest: str) -> bool:
        if self._sender is None or self._token is None:
            return False
        headers = {
            "Authorization": f"Bearer {self._token}",
            "Content-Type": "image/jpeg",
            "Content-Length": str(len(frame)),
            "X-Content-SHA256": digest,
            "X-Point-Id": self._point_id,
        }
        wait = FIRST_RETRY_SEC
        for attempt in range(1, UPLOAD_ATTEMPTS + 1):
            try:
                status: int | None = self._sender(f"/api/edge/v1/snapshots/{request_id}", headers, frame)
            except (OSError, ssl.SSLError) as error:
                self._log.warn("snapshot upload network error", requestId=request_id, error=type(error).__name__)
                status = None
            if status in DONE_STATUSES:
                return True
            if status is not None and status not in RETRY_STATUSES and status < 500:
                self._log.warn("snapshot upload refused", requestId=request_id, status=status)
                return False
            if attempt < UPLOAD_ATTEMPTS:
                self._sleep(wait)
                wait = min(wait * 2, MAX_RETRY_SEC)
        self._log.warn("snapshot upload gave up", requestId=request_id)
        return False
