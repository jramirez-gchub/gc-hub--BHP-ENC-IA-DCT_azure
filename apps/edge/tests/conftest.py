"""Shared test helpers: a fake link, a fake clock and the dump of every published event.

If `HSS_EDGE_DUMP_DIR` is set, the session writes `events.ndjson` there: one `{ "topic", "payload" }` per event the
agent published in the tests. `packages/edge-contract/scripts/validate-events.ts` checks the file with the real
TypeScript contract.
"""

from __future__ import annotations

import io
import json
import os
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from hss_edge.agent import Agent
from hss_edge.contract import build_topic, encode_event, make_will_event
from hss_edge.link import LinkError
from hss_edge.log import Logger
from hss_edge.outbox import Outbox
from hss_edge.sources.fake import FakeSource

EDGE_DIR = Path(__file__).resolve().parents[1]
REPO_DIR = EDGE_DIR.parents[1]
CONTRACT_DIR = REPO_DIR / "packages" / "edge-contract"
EXAMPLE_INVENTORY = EDGE_DIR / "config" / "inventory.P-11.json"

PUBLISHED: list[tuple[str, str]] = []


class FakeLink:
    """In-memory link. `connected` is set by the test; `fail` makes the next publishes raise."""

    def __init__(self) -> None:
        self.connected = False
        self.fail = False
        self.started = False
        self.stopped = False
        self.published: list[tuple[str, dict[str, Any], int, bool]] = []
        self._handlers: list[Callable[[], None]] = []

    def on_connect(self, handler: Callable[[], None]) -> None:
        self._handlers.append(handler)

    def connect(self) -> None:
        self.connected = True
        for handler in self._handlers:
            handler()

    def publish(self, topic: str, payload: bytes, qos: int, retain: bool) -> None:
        if not self.connected or self.fail:
            raise LinkError("not connected")
        text = payload.decode("utf-8")
        PUBLISHED.append((topic, text))
        self.published.append((topic, json.loads(text), qos, retain))

    def latency_ms(self) -> float | None:
        return 12.5 if self.connected else None

    def start(self) -> None:
        self.started = True

    def stop(self) -> None:
        self.stopped = True
        self.connected = False

    def kinds(self) -> list[str]:
        return [topic.split("/", 3)[3] for topic, *_ in self.published]


class FakeClock:
    def __init__(self) -> None:
        self.wall = datetime(2026, 12, 11, 13, 0, 0, tzinfo=timezone.utc)
        self.mono = 1000.0

    def advance(self, seconds: float) -> None:
        self.wall += timedelta(seconds=seconds)
        self.mono += seconds

    def now(self) -> datetime:
        return self.wall

    def monotonic(self) -> float:
        return self.mono


def with_ptz(inventory: dict[str, Any]) -> dict[str, Any]:
    """The inventory of a point with a PTZ next to the panorama: the camera `P-11-PTZ-1` and its own monitoring zone
    for no_helmet and no_vest. The values are the ones of the simulator PTZ (no real coordinates, no customer data)."""
    two: dict[str, Any] = json.loads(json.dumps(inventory))
    two["cameras"].append(
        {
            "cameraId": "P-11-PTZ-1",
            "code": "PTZ-1",
            "role": "ptz",
            "label": "PTZ 1",
            "position": {"x": 0, "y": 0, "heightM": 6},
            "panDeg": 0,
            "tiltDeg": -11,
            "hfovDeg": 62,
            "rangeM": 60,
            "ptz": {
                "panRange": {"min": -170, "max": 170},
                "tiltRange": {"min": -70, "max": 10},
                "zoomRange": {"min": 1, "max": 16},
                "presets": [],
                "homePreset": None,
            },
        }
    )
    two["zones"].append(
        {
            "zoneId": "Z-P11-PTZ",
            "kind": "monitoring",
            "name": "Cuadro completo de la PTZ",
            "polygon": [[-120, 0], [120, 0], [120, 120], [-120, 120]],
            "cameraIds": ["P-11-PTZ-1"],
            "activeEventTypeIds": ["no_helmet", "no_vest"],
        }
    )
    two["zonesVersion"] += 1
    return two


@pytest.fixture
def inventory() -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads(EXAMPLE_INVENTORY.read_text(encoding="utf-8"))
    return loaded


@pytest.fixture
def inventory_ptz(inventory: dict[str, Any]) -> dict[str, Any]:
    return with_ptz(inventory)


@pytest.fixture
def log_stream() -> io.StringIO:
    return io.StringIO()


@pytest.fixture
def log(log_stream: io.StringIO) -> Logger:
    return Logger(log_stream)


class Harness:
    def __init__(self, tmp: Path, inventory: dict[str, Any], log: Logger, heartbeat_sec: float = 60) -> None:
        self.link = FakeLink()
        self.clock = FakeClock()
        self.source = FakeSource("P-11")
        self.outbox = Outbox(tmp / "outbox", log)
        self.agent = Agent(
            point_id="P-11",
            inventory=inventory,
            heartbeat_sec=heartbeat_sec,
            link=self.link,
            source=self.source,
            outbox=self.outbox,
            log=log,
            storage_dir=tmp,
            clock=self.clock.now,
            monotonic=self.clock.monotonic,
        )


@pytest.fixture
def harness(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> Iterator[Harness]:
    yield Harness(tmp_path, inventory, log)


def pytest_sessionfinish(session: pytest.Session, exitstatus: int) -> None:
    folder = os.environ.get("HSS_EDGE_DUMP_DIR", "")
    if folder == "":
        return
    target = Path(folder)
    target.mkdir(parents=True, exist_ok=True)
    will = encode_event(make_will_event("P-11")).decode("utf-8")
    lines = [json.dumps({"topic": topic, "payload": payload}, ensure_ascii=False) for topic, payload in PUBLISHED]
    lines.append(json.dumps({"topic": build_topic("P-11", "state"), "payload": will}, ensure_ascii=False))
    (target / "events.ndjson").write_text("\n".join(lines) + "\n", encoding="utf-8")
