"""Interface between the agent and a source of cameras and events.

A source knows the cameras of the point and what happens in front of them. The agent owns the link with the cloud:
it builds the envelope, validates every event against the contract, queues it and sends it.

Stage 2 of ADR 0033 has only the fake source (`fake.py`). Stage 3 adds a `camera-lab` source: it returns findings,
evidence manifests and observations as `SourceEvent` with kind `finding`, `evidence` and `obs`. The agent needs no
change for that: it maps each kind to its topic.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal, Protocol

SourceEventKind = Literal["health", "finding", "evidence", "obs"]


@dataclass(frozen=True)
class CameraStatus:
    camera_id: str
    online: bool


@dataclass(frozen=True)
class SourceEvent:
    """One contract message the source produced. `data` is the contract `data`; `time` is when it happened."""

    kind: SourceEventKind
    data: Mapping[str, Any]
    time: str


@dataclass(frozen=True)
class SourceMetrics:
    """Values the telemetry takes from the source. `None` means the source has no measure."""

    inference_fps: float | None = None
    edge_temp_c: float | None = None


class Source(Protocol):
    def start(self) -> None: ...

    def stop(self) -> None: ...

    def cameras(self) -> list[CameraStatus]:
        """Cameras of the point with their online flag, in a stable order."""

    def poll(self, now: str) -> list[SourceEvent]:
        """Events since the last call. `now` is the edge time (ISO, UTC). Must not block for long."""

    def metrics(self) -> SourceMetrics: ...
