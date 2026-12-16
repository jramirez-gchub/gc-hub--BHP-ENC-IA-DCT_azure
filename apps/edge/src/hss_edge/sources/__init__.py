"""Sources of cameras and events: `camera-lab` (the bench of ADR 0033, stage 3), `api` (the edge input API, where a
perception process pushes its data) and `fake` (a test double)."""

from __future__ import annotations

from collections.abc import Callable

from ..config import Config
from ..log import Logger
from ..uploader import Uploader, UploadTarget, https_sender
from .api import ApiSource
from .base import CameraStatus, Source, SourceEvent, SourceMetrics
from .camera_lab import BenchClient, CameraLabSource
from .fake import FakeSource


def _uploader(config: Config, log: Logger) -> Uploader | None:
    if config.upload is None:
        return None
    # The point certificate goes along: the upload gateway of AKS DEV asks for it (ADR 0035).
    target = UploadTarget(
        config.upload.host, config.upload.port, config.upload.token, config.upload.ca_file, config.tls_dir
    )
    return Uploader(config.data_dir / "uploads", config.point_id, target.token, https_sender(target), log)


def create_source(config: Config, log: Logger, backlog: Callable[[], int] | None = None) -> Source:
    """`backlog` gives the number of findings that wait in the outbox of the agent. The source `api` refuses new
    events while that number is too high; the other sources do not use it."""
    if config.source == "fake":
        return FakeSource(config.point_id)
    if config.source == "api" and config.api is not None:
        return ApiSource(
            inventory=config.inventory,
            data_dir=config.data_dir,
            log=log,
            uploader=_uploader(config, log),
            token=config.api.token,
            listen=(config.api.host, config.api.port),
            observation_period_sec=config.api.observation_period_sec,
            movement_cell_m=config.api.movement_cell_m,
            backlog=backlog,
        )
    if config.source == "camera-lab" and config.camera_lab is not None:
        uploader = _uploader(config, log)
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
    "ApiSource",
    "CameraLabSource",
    "CameraStatus",
    "FakeSource",
    "Source",
    "SourceEvent",
    "SourceMetrics",
    "create_source",
]
