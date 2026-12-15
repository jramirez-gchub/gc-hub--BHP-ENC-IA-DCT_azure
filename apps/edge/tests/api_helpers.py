"""Helpers of the tests of the edge input API: a source with fake clocks, builders of valid requests and a small HTTP
client for 127.0.0.1. Simulated data only. The tokens are obviously fake and made here."""

from __future__ import annotations

import hashlib
import http.client
import json
import socket
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from hss_edge.api.schema import body_issues
from hss_edge.log import Logger
from hss_edge.mapping import epoch_to_iso
from hss_edge.sources.api import ApiSource
from hss_edge.sources.base import SourceEvent
from hss_edge.uploader import Uploader

from fake_bench import FAKE_JPEG

TOKEN = "t" * 40
UPLOAD_TOKEN = "test-upload-" + "u" * 32
# A multiple of 60 and of 300: the periods of the tests start here.
START = 1_797_022_800.0
CAMERA = "P-11-PAN-1"
ZONE = "Z-P11-MON"
# A number no other value of the tests contains: a privacy test looks for it in every output.
SECRET_TRACK = 987_654_321


class Clock:
    def __init__(self, now: float) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


class Sender:
    def __init__(self) -> None:
        self.bodies: list[bytes] = []
        self.paths: list[str] = []

    def __call__(self, path: str, headers: Mapping[str, str], body: bytes) -> int:
        self.paths.append(path)
        self.bodies.append(body)
        return 201


def thumbnail_of(content: bytes = FAKE_JPEG) -> dict[str, Any]:
    return {"sha256": hashlib.sha256(content).hexdigest(), "bytes": len(content)}


def person(x: float = 100, y: float = 100, **extra: Any) -> dict[str, Any]:
    return {"bbox": [x, y, 40, 120], "helmet": "yes", "vest": "yes", **extra}


class ApiSetup:
    """An `ApiSource` on a temporary folder, with fake clocks. `http` opens the API on a port the system chooses."""

    def __init__(
        self,
        tmp: Path,
        inventory: dict[str, Any],
        log: Logger,
        *,
        upload: bool = True,
        http: bool = False,
        max_jobs: int = 200,
        period: int = 60,
        backlog: Callable[[], int] | None = None,
    ) -> None:
        self.tmp = tmp
        self.inventory = inventory
        self.log = log
        self.upload = upload
        self.http = http
        self.max_jobs = max_jobs
        self.period = period
        self.backlog = backlog
        self.clock = Clock(START + 5)
        self.monotonic = Clock(1000.0)
        self.sender = Sender()
        self.uploader: Uploader | None = None
        self.source = self.new_source()

    def new_source(self) -> ApiSource:
        """A new source on the same folder: what a restart of `hss-edge` does."""
        self.uploader = None
        if self.upload:
            self.uploader = Uploader(self.tmp / "uploads", "P-11", UPLOAD_TOKEN, self.sender, self.log,
                                     clock=self.clock, max_jobs=self.max_jobs)  # fmt: skip
        self.source = ApiSource(
            inventory=self.inventory,
            data_dir=self.tmp,
            log=self.log,
            uploader=self.uploader,
            token=TOKEN,
            listen=("127.0.0.1", 0) if self.http else None,
            observation_period_sec=self.period,
            clock=self.clock,
            monotonic=self.monotonic,
            background=False,
            backlog=self.backlog,
        )
        self.source.start()
        return self.source

    @property
    def port(self) -> int:
        port = self.source.port
        assert port is not None
        return port

    def advance(self, seconds: float) -> None:
        self.clock.now += seconds
        self.monotonic.now += seconds

    def anonymized(self, seconds: float = 5.0) -> None:
        """The camera reports its anonymization active, the agent takes the `health` message, and time passes: an
        event captured from now on has the proof its photo needs."""
        self.cameras()
        self.poll()
        self.advance(seconds)

    def iso(self, offset: float = 0.0) -> str:
        return epoch_to_iso(self.clock.now + offset)

    def poll(self) -> list[SourceEvent]:
        return self.source.poll(self.iso())

    # ------------------------------------------------------------------ builders of valid requests

    def event(self, event_id: str = "evt-1", **changes: Any) -> dict[str, Any]:
        event = {
            "eventId": event_id,
            "eventType": "no_helmet",
            "cameraId": CAMERA,
            "zoneId": ZONE,
            "capturedAt": self.iso(-2),
            "status": "open",
            "confidence": 0.91,
            "frame": {"width": 1920, "height": 1080},
            "boxes": [{"kind": "person", "bbox": [812, 340, 64, 180]}],
        }
        event.update(changes)
        if event["status"] == "closed":
            event.setdefault("closedAt", self.iso(-1))
        return event

    def report(self, **changes: Any) -> dict[str, Any]:
        return {"cameraId": CAMERA, "online": True, "reason": None, "anonymization": "active",
                "observedAt": self.iso(), **changes}  # fmt: skip

    def frame(self, people: list[dict[str, Any]], offset: float = 0.0, **changes: Any) -> dict[str, Any]:
        return {"cameraId": CAMERA, "capturedAt": self.iso(offset), "frame": {"width": 1920, "height": 1080},
                "people": people, **changes}  # fmt: skip

    # ------------------------------------------------------------------ calls to the backend, as the server makes them

    def events(self, *events: dict[str, Any]) -> list[dict[str, Any]]:
        body = {"events": list(events)}
        assert body_issues("EventsRequest", body) == []
        results: list[dict[str, Any]] = self.source.post_events(body)["results"]
        return results

    def cameras(self, *reports: dict[str, Any]) -> None:
        body = {"cameras": list(reports) or [self.report()]}
        assert body_issues("CamerasRequest", body) == []
        self.source.post_cameras(body)

    def frames(self, *frames: dict[str, Any]) -> None:
        body = {"frames": list(frames)}
        assert body_issues("FramesRequest", body) == []
        self.source.post_frames(body)

    def photo(self, event_id: str = "evt-1", content: bytes = FAKE_JPEG) -> dict[str, Any]:
        early = self.source.check_thumbnail(event_id, len(content))
        return early if early is not None else self.source.put_thumbnail(event_id, content)


# ---------------------------------------------------------------- HTTP client


@dataclass
class Reply:
    status: int
    headers: dict[str, str]
    raw: bytes

    @property
    def json(self) -> Any:
        return json.loads(self.raw)

    @property
    def code(self) -> str:
        code: str = self.json["error"]["code"]
        return code


def call(
    port: int,
    method: str,
    path: str,
    body: Any = None,
    *,
    content: bytes | None = None,
    token: str | None = TOKEN,
    headers: Mapping[str, str] | None = None,
) -> Reply:
    """One request on a new connection. `body` is sent as JSON; `content` as it is."""
    sent: dict[str, str] = {}
    if token is not None:
        sent["Authorization"] = f"Bearer {token}"
    payload = content
    if body is not None:
        payload = json.dumps(body).encode("utf-8")
        sent["Content-Type"] = "application/json"
    sent.update(headers or {})
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        connection.request(method, path, body=payload, headers=sent)
        response = connection.getresponse()
        return Reply(response.status, {name.lower(): value for name, value in response.getheaders()}, response.read())
    finally:
        connection.close()


def raw_call(port: int, data: bytes, *, half_close: bool = False, timeout: float = 5.0) -> bytes:
    """Send bytes on a new connection and read the answer until the server closes it."""
    with socket.create_connection(("127.0.0.1", port), timeout=timeout) as connection:
        connection.sendall(data)
        if half_close:
            connection.shutdown(socket.SHUT_WR)
        chunks: list[bytes] = []
        while True:
            chunk = connection.recv(65536)
            if not chunk:
                break
            chunks.append(chunk)
    return b"".join(chunks)


def auth_line(token: str = TOKEN) -> bytes:
    return f"Authorization: Bearer {token}\r\n".encode("ascii")
