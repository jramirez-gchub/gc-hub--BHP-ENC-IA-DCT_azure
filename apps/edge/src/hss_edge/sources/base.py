"""Interface between the agent and a source of cameras and events.

A source knows the cameras of the point and what happens in front of them. The agent owns the link with the cloud:
it builds the envelope, validates every event against the contract, queues it and sends it.

Sources: `fake.py` (a test double), `camera_lab.py` (stage 3 of ADR 0033) and `api.py` (the edge input API). The
`camera-lab` and `api` sources return findings, evidence manifests, observations and camera health as `SourceEvent`
with kind `finding`, `evidence`, `obs` and `health`. The agent maps each kind to its topic.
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
    # Load of the machine and work of the bench. Frame counts are deltas since the previous `metrics()` call.
    cpu_pct: float | None = None
    gpu_pct: float | None = None
    frames_video: int | None = None
    frames_analyzed: int | None = None
    inference_ms: float | None = None


class Source(Protocol):
    def start(self) -> None: ...

    def stop(self) -> None: ...

    def cameras(self) -> list[CameraStatus]:
        """Cameras of the point with their online flag, in a stable order."""

    def poll(self, now: str) -> list[SourceEvent]:
        """Events since the last call. `now` is the edge time (ISO, UTC). Must not block for long."""

    def metrics(self) -> SourceMetrics: ...
