"""Fake source: one panoramic camera, online. No findings and no observations.

It lets the channel with the cloud run without `camera-lab`. `set_online` changes the camera and gives a `health`
event, as a real source does when the video drops or comes back.
"""

from __future__ import annotations

from .base import CameraStatus, SourceEvent, SourceMetrics


class FakeSource:
    def __init__(self, point_id: str) -> None:
        self.camera_id = f"{point_id}-PAN-1"
        self._online = True
        self._pending: list[tuple[bool, str | None]] = []

    def start(self) -> None:
        return None

    def stop(self) -> None:
        return None

    def cameras(self) -> list[CameraStatus]:
        return [CameraStatus(self.camera_id, self._online)]

    def set_online(self, online: bool) -> None:
        if online != self._online:
            self._online = online
            self._pending.append((online, None if online else "video_loss"))

    def poll(self, now: str) -> list[SourceEvent]:
        events = [
            SourceEvent(
                "health",
                {
                    "component": "camera",
                    "cameraId": self.camera_id,
                    "status": "ok" if online else "down",
                    "reason": reason,
                    "observedAt": now,
                },
                now,
            )
            for online, reason in self._pending
        ]
        self._pending.clear()
        return events

    def metrics(self) -> SourceMetrics:
        return SourceMetrics()
