"""Sources of cameras and events: `camera-lab` (the bench of ADR 0033, stage 3) and `fake` (a test double)."""

from __future__ import annotations

from ..config import Config
from ..log import Logger
from ..uploader import Uploader, UploadTarget, https_sender
from .base import CameraStatus, Source, SourceEvent, SourceMetrics
from .camera_lab import BenchClient, CameraLabSource
from .fake import FakeSource


def create_source(config: Config, log: Logger) -> Source:
    if config.source == "fake":
        return FakeSource(config.point_id)
    if config.source == "camera-lab" and config.camera_lab is not None:
        uploader = None
        if config.upload is not None:
            target = UploadTarget(
                config.upload.host, config.upload.port, config.upload.token, config.upload.ca_file, config.tls_dir
            )
            folder = config.data_dir / "uploads"
            uploader = Uploader(folder, config.point_id, target.token, https_sender(target), log)
        return CameraLabSource(
            inventory=config.inventory,
            bench=BenchClient(config.camera_lab.port),
            data_dir=config.data_dir,
            log=log,
            uploader=uploader,
            poll_sec=config.camera_lab.poll_sec,
            observation_period_sec=config.camera_lab.observation_period_sec,
        )
    raise ValueError("unknown source")


__all__ = [
    "CameraLabSource",
    "CameraStatus",
    "FakeSource",
    "Source",
    "SourceEvent",
    "SourceMetrics",
    "create_source",
]
