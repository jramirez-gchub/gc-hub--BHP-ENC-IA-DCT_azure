"""Sources of cameras and events. Stage 2 of ADR 0033 ships only `fake`."""

from __future__ import annotations

from .base import CameraStatus, Source, SourceEvent, SourceMetrics
from .fake import FakeSource


def create_source(name: str, point_id: str) -> Source:
    if name == "fake":
        return FakeSource(point_id)
    raise ValueError("unknown source")


__all__ = ["CameraStatus", "FakeSource", "Source", "SourceEvent", "SourceMetrics", "create_source"]
