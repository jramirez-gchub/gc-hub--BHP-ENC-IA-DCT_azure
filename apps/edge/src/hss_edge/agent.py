"""The edge agent: reads the source, builds contract events, queues them in the outbox and sends them.

Behaviour (port of `apps/simulator/src/site/light-edge.ts` and parts of `src/edge/agent.ts`):
- On every connect: retained `state` (online) and retained `inventory`.
- Heartbeat: `state` every `heartbeat_sec` while connected.
- `telemetry` every 10 s, with `null` for each value without a source.
- `health` and other events from the source, as the source reports them.
- A change of the online flag of a camera sends a new `state`.
- Stop: `state` with `online: false`, drain the outbox, clean disconnect (no Will).

Every event is validated against the contract before it enters the outbox. An invalid event is logged and never
sent. A newer `state` or `inventory` replaces a pending one: only the last retained value matters.
"""

from __future__ import annotations

import shutil
import threading
import time
import uuid
from collections.abc import Callable, Mapping
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol

from . import __version__
from .commands import Commands
from .contract import (
    MESSAGE_TYPES,
    TOPIC_SPECS,
    ContractError,
    build_topic,
    edge_source,
    iso_now,
    make_event,
    require_valid,
)
from .contract.envelope import command_type
from .link import Link, LinkError
from .log import Logger
from .outbox import Outbox
from .sources.base import Source

SOFTWARE_VERSION = f"hss-edge/{__version__}"
TELEMETRY_PERIOD_SEC = 10.0
DRAIN_TIMEOUT_SEC = 5.0
TICK_SEC = 0.5
MAX_CAMERAS = 8
OUTBOX_CLASS_OF_KIND: Mapping[str, str] = {
    "state": "state",
    "inventory": "inventory",
    "obs": "observations",
    "finding": "finding",
    "evidence": "evidence",
    "health": "health",
    "tel": "telemetry",
    "cmd_res": "response",
}
RETAINED_CLASSES = ("state", "inventory")


class LiveLike(Protocol):
    def reap(self) -> None: ...

    def stop_all(self) -> None: ...


class Agent:
    def __init__(
        self,
        *,
        point_id: str,
        inventory: Mapping[str, Any],
        heartbeat_sec: float,
        link: Link,
        source: Source,
        outbox: Outbox,
        log: Logger,
        storage_dir: Path | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
        monotonic: Callable[[], float] = time.monotonic,
        commands: Commands | None = None,
        live: LiveLike | None = None,
    ) -> None:
        self._point_id = point_id
        self._inventory = dict(inventory)
        self._heartbeat_sec = heartbeat_sec
        self._link = link
        self._source = source
        self._outbox = outbox
        self._log = log
        self._storage_dir = storage_dir
        self._clock = clock
        self._monotonic = monotonic
        self._boot_id = str(uuid.uuid4())
        self._boot = monotonic()
        self._next_heartbeat = self._boot + heartbeat_sec
        self._next_telemetry = self._boot + TELEMETRY_PERIOD_SEC
        self._just_connected = threading.Event()
        self._cameras: dict[str, bool] = {}
        self._tx_bytes = 0
        self._stopping = False
        self._commands = commands
        self._live = live
        link.on_connect(self._just_connected.set)

    # ------------------------------------------------------------------ lifecycle

    def start(self) -> None:
        self._source.start()
        self._cameras = {camera.camera_id: camera.online for camera in self._source.cameras()}
        self._link.start()
        self._log.info("edge started", pointId=self._point_id, bootId=self._boot_id, version=SOFTWARE_VERSION)

    def run(self, stop: threading.Event) -> None:
        """Run until `stop` is set, then shut down cleanly."""
        self.start()
        while not stop.is_set():
            try:
                self.tick()
            except Exception as error:  # one bad tick must not stop the edge
                self._log.error("tick failed", error=type(error).__name__)
            stop.wait(TICK_SEC)
        self.shutdown()

    def shutdown(self, timeout_sec: float = DRAIN_TIMEOUT_SEC) -> None:
        if self._stopping:
            return
        self.publish_state(online=False)
        self.drain(deadline=self._monotonic() + timeout_sec)
        if self._live is not None:
            self._live.stop_all()
        self._stopping = True
        self._link.stop()
        self._source.stop()
        self._log.info("edge stopped", pending=len(self._outbox))

    def tick(self) -> None:
        """One step of the loop: connect actions, source events, timers and drain."""
        if self._just_connected.is_set():
            self._just_connected.clear()
            self.publish_state(online=True)
            self.publish_inventory()
        if self._commands is not None:
            for response in self._commands.process():
                self.emit("cmd_res", response.data, response.data["completedAt"], name=response.name)
                # The cloud waits for each response (10 s for live video): send it now, not at the end of the tick.
                self.drain()
                if response.after is not None:
                    try:
                        response.after()
                    except Exception as error:  # the follow-up work of a command never stops the agent
                        self._log.error("command follow-up failed", command=response.name, error=type(error).__name__)
        if self._live is not None:
            self._live.reap()
        now = self._monotonic()
        for event in self._source.poll(self._now_iso()):
            self.emit(event.kind, event.data, event.time)
        cameras = {camera.camera_id: camera.online for camera in self._source.cameras()}
        if cameras != self._cameras:
            self._cameras = cameras
            self.publish_state(online=True)
        if now >= self._next_heartbeat:
            self._next_heartbeat = now + self._heartbeat_sec
            if self._link.connected:
                self.publish_state(online=True)
        if now >= self._next_telemetry:
            self._next_telemetry = now + TELEMETRY_PERIOD_SEC
            self.send_telemetry()
        self.drain()

    # ------------------------------------------------------------------ messages

    def publish_state(self, *, online: bool) -> None:
        state = {
            "online": online,
            "softwareVersion": SOFTWARE_VERSION,
            "modelVersion": self._inventory["modelVersion"],
            "rulesVersion": self._inventory["rulesVersion"],
            "zonesVersion": self._inventory["zonesVersion"],
            "bootId": self._boot_id,
            "uptimeSec": self._uptime_sec(),
            "cameras": [
                {"cameraId": camera_id, "online": up} for camera_id, up in list(self._cameras.items())[:MAX_CAMERAS]
            ],
            "queuedEvents": len(self._outbox),
        }
        self.emit("state", state, self._now_iso())

    def publish_inventory(self) -> None:
        # The inventory file describes the point. The software version is the one that runs.
        self.emit("inventory", {**self._inventory, "softwareVersion": SOFTWARE_VERSION}, self._now_iso())

    def send_telemetry(self) -> None:
        metrics = self._source.metrics()
        observed_at = self._now_iso()
        latency = self._link.latency_ms()
        tx_kb = round(self._tx_bytes / 1024, 1)
        self._tx_bytes = 0
        telemetry = {
            # No battery, solar or load source on this edge yet.
            "batteryPct": None,
            "solarW": None,
            "loadW": None,
            "link": {"type": "other", "latencyMs": None if latency is None else round(latency, 1)},
            "edgeTempC": metrics.edge_temp_c,
            "inferenceFps": metrics.inference_fps,
            "camerasOnline": sum(1 for up in self._cameras.values() if up),
            "queueLength": len(self._outbox),
            "clockOffsetMs": None,
            "observedAt": observed_at,
            "linkTxKb": tx_kb,
            "storageUsedPct": self._storage_used_pct(),
            "uptimeSec": self._uptime_sec(),
            "cpuPct": metrics.cpu_pct,
            "gpuPct": metrics.gpu_pct,
            "framesVideo": metrics.frames_video,
            "framesAnalyzed": metrics.frames_analyzed,
            "inferenceMs": metrics.inference_ms,
        }
        self.emit("tel", telemetry, observed_at)

    def emit(self, kind: str, data: Mapping[str, Any], at: str, *, name: str | None = None) -> bool:
        """Validate one event and queue it. Returns `False` when the contract refuses it.

        `name` is the command name of a response (`cmd_res`), `None` for every other kind."""
        if self._stopping:
            return False
        topic = build_topic(self._point_id, kind, name)
        message_type = command_type(name, "res") if name is not None else MESSAGE_TYPES[kind]
        candidate = make_event(
            type=message_type,
            source=edge_source(self._point_id),
            data=data,
            seq=self._outbox.last_seq + 1,
            time=at,
            sent_at=at,
        )
        try:
            require_valid(topic, candidate)
        except ContractError as error:
            self._log.error("event refused by the contract", kind=kind, issues="; ".join(error.issues[:5]))
            return False
        cls = OUTBOX_CLASS_OF_KIND[kind]
        if cls in RETAINED_CLASSES:
            for item in self._outbox.items():
                if item.cls == cls:
                    self._outbox.ack(item.seq)
        spec = TOPIC_SPECS[kind]
        _, dropped = self._outbox.enqueue(
            cls=cls, topic=topic, qos=spec.qos, retain=spec.retain, type=message_type, time=at, data=data
        )
        if dropped:
            self._log.warn("outbox bound dropped events", count=len(dropped))
        return True

    def drain(self, deadline: float | None = None) -> None:
        """Send the pending events in order while the link is up."""
        while self._link.connected and (deadline is None or self._monotonic() < deadline):
            item = self._outbox.peek()
            if item is None:
                return
            event = make_event(
                type=item.type,
                source=edge_source(self._point_id),
                data=item.data,
                seq=item.seq,
                id=item.id,
                time=item.time,
                sent_at=self._now_iso(),
            )
            try:
                payload = require_valid(item.topic, event)
            except ContractError as error:
                # Only a corrupt outbox gets here: the event was valid at enqueue time.
                self._log.error("queued event refused by the contract", seq=item.seq, issues=str(error))
                self._outbox.ack(item.seq)
                continue
            try:
                self._link.publish(item.topic, payload, item.qos, item.retain)
            except LinkError as error:
                self._log.warn("publish failed", seq=item.seq, error=str(error))
                return
            self._tx_bytes += len(payload)
            self._outbox.ack(item.seq)

    # ------------------------------------------------------------------ helpers

    def _now_iso(self) -> str:
        return iso_now(self._clock())

    def _uptime_sec(self) -> int:
        return max(0, int(self._monotonic() - self._boot))

    def _storage_used_pct(self) -> float | None:
        if self._storage_dir is None:
            return None
        try:
            usage = shutil.disk_usage(self._storage_dir)
        except OSError:
            return None
        return round(usage.used / usage.total * 100, 1) if usage.total > 0 else None
