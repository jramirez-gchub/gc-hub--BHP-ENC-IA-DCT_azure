"""Example sender of the input API of `hss-edge` (ADR 0035). Development only, simulated data only.

It stands in the place of the real perception process. It reads the truth of the current frame of one virtual camera
of the simulator (`GET /truth/<camera>/latest`: boxes, PPE, phone and ground position of the simulated persons) and
sends it to the input API: people samples, camera status, metrics and events with a photo.

The photo is a fixed synthetic test card (`placeholder.jpg`): this process has no video. It shows no person, so the
anonymization it reports is true by construction.

Configuration (environment variables only):

| Variable | Use |
| --- | --- |
| `API_SENDER_SIMULATED_ONLY` | Must be `1`: states that the data comes from the simulator |
| `API_SENDER_API_URL` | Input API of hss-edge, `http://host:port` |
| `API_SENDER_API_TOKEN` | Bearer token of the input API |
| `API_SENDER_TRUTH_URL` | Truth server of the simulator, `http://host:port` |
| `API_SENDER_TRUTH_TOKEN` | Bearer token of the truth routes |
| `API_SENDER_TRUTH_CAMERA` | Camera of the simulator, for example `p01-pan1` |
| `API_SENDER_CAMERA_ID` | Camera of the point in the contract, for example `P-11-PAN-1` |
| `API_SENDER_PERIOD_SEC` | Optional. Period of the samples, 0.2 to 5 s. Default 0.5 |

Logs: one JSON line per event, with names, status codes and counts. Never a token, a body or a track number.
"""

from __future__ import annotations

import hashlib
import http.client
import json
import math
import os
import re
import secrets
import signal
import sys
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import urlsplit

GUARD_VARIABLE = "API_SENDER_SIMULATED_ONLY"
MAX_RESPONSE_BYTES = 256 * 1024
REQUEST_TIMEOUT_SEC = 3.0
CAMERA_REPORT_SEC = 5.0
METRICS_SEC = 10.0
# A condition must hold for this many samples in a row to open an event.
HOLD_SAMPLES = 3
# The condition must be absent for this many samples in a row to close the event (10 s with the default period): a
# simulated person that an object hides for a moment does not close the event.
CLOSE_AFTER_SAMPLES = 20
MAX_OPEN_EVENTS = 200
MAX_NEW_EVENTS_PER_STEP = 5
# Seconds between 2 new events of the same type and zone. A person at the edge of a zone, or a track number that
# changes, does not give a burst of events.
MIN_EVENT_GAP_SEC = 30.0
MAX_PEOPLE = 200
# The edge takes a photo only when the camera reported its anonymization as active before the capture of the event.
# The sender opens no event until this many seconds after its first `active` report.
ANONYMIZATION_LEAD_SEC = 1.0
# Samples in a row without truth before the camera is reported offline.
OFFLINE_AFTER_MISSES = 10
# Provisional: the truth has no confidence. A real perception process sends its own value.
CONFIDENCE = 0.9
# Declares the source of the finding: this sender, not a model.
MODEL_VERSION = "api-sender-sim-1"
PPE_TYPES = ("no_helmet", "no_vest")
ZONE_TYPES = ("restricted_zone_entry", "phone_in_prohibited_zone")
SIM_CAMERA = re.compile(r"[a-z0-9-]{1,64}", re.ASCII)
CAMERA_ID = re.compile(r"P-\d{2}-(?:PAN|PTZ)-[1-8]", re.ASCII)
TOKEN = re.compile(r"[\x21-\x7e]{32,512}", re.ASCII)


class ConfigError(ValueError):
    pass


@dataclass(frozen=True)
class Endpoint:
    host: str
    port: int
    token: str = field(repr=False)


@dataclass(frozen=True)
class Config:
    api: Endpoint
    truth: Endpoint
    truth_camera: str
    camera_id: str
    period_sec: float


def _endpoint(env: Mapping[str, str], url_name: str, token_name: str) -> Endpoint:
    parts = urlsplit(env.get(url_name, ""))
    if parts.scheme != "http" or not parts.hostname or parts.port is None:
        raise ConfigError(f"{url_name} must be http://host:port")
    if parts.username or parts.password or parts.path not in ("", "/") or parts.query or parts.fragment:
        raise ConfigError(f"{url_name} must be only http://host:port")
    token = env.get(token_name, "")
    if not TOKEN.fullmatch(token):
        raise ConfigError(f"{token_name} must have 32 to 512 visible ASCII characters")
    return Endpoint(parts.hostname, parts.port, token)


def load_config(env: Mapping[str, str] | None = None) -> Config:
    env = os.environ if env is None else env
    if env.get(GUARD_VARIABLE) != "1":
        raise ConfigError(f"set {GUARD_VARIABLE}=1 to state that the data comes from the simulator (no real people)")
    truth_camera = env.get("API_SENDER_TRUTH_CAMERA", "")
    if not SIM_CAMERA.fullmatch(truth_camera):
        raise ConfigError("API_SENDER_TRUTH_CAMERA must look like p01-pan1")
    camera_id = env.get("API_SENDER_CAMERA_ID", "")
    if not CAMERA_ID.fullmatch(camera_id):
        raise ConfigError("API_SENDER_CAMERA_ID must look like P-11-PAN-1")
    try:
        period = float(env.get("API_SENDER_PERIOD_SEC", "0.5"))
    except ValueError as error:
        raise ConfigError("API_SENDER_PERIOD_SEC must be a number") from error
    if not 0.2 <= period <= 5:
        raise ConfigError("API_SENDER_PERIOD_SEC must be 0.2 to 5")
    return Config(
        api=_endpoint(env, "API_SENDER_API_URL", "API_SENDER_API_TOKEN"),
        truth=_endpoint(env, "API_SENDER_TRUTH_URL", "API_SENDER_TRUTH_TOKEN"),
        truth_camera=truth_camera,
        camera_id=camera_id,
        period_sec=period,
    )


def log(event: str, **fields: object) -> None:
    line = {"time": iso(time.time()), "event": event, **fields}
    sys.stdout.write(json.dumps(line, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def iso(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Http(Protocol):
    def request(self, method: str, path: str, body: bytes | None, content_type: str | None) -> tuple[int, bytes]: ...


class HttpClient:
    """One endpoint, plain HTTP inside the development network, with the Bearer token of that endpoint."""

    def __init__(self, endpoint: Endpoint) -> None:
        self._endpoint = endpoint

    def request(self, method: str, path: str, body: bytes | None, content_type: str | None) -> tuple[int, bytes]:
        headers = {"Authorization": f"Bearer {self._endpoint.token}"}
        if content_type is not None:
            headers["Content-Type"] = content_type
        connection = http.client.HTTPConnection(self._endpoint.host, self._endpoint.port, timeout=REQUEST_TIMEOUT_SEC)
        try:
            connection.request(method, path, body=body, headers=headers)
            response = connection.getresponse()
            data = response.read(MAX_RESPONSE_BYTES + 1)
            if len(data) > MAX_RESPONSE_BYTES:
                return 0, b""
            return response.status, data
        except (OSError, http.client.HTTPException):
            return 0, b""
        finally:
            connection.close()


def _json(data: bytes) -> Any:
    try:
        return json.loads(data)
    except ValueError:
        return None


def inside(polygon: Sequence[Sequence[float]], x: float, y: float) -> bool:
    """Even-odd rule. The polygon is a list of `[x, y]` vertices."""
    hit = False
    count = len(polygon)
    for i in range(count):
        x1, y1 = polygon[i][0], polygon[i][1]
        x2, y2 = polygon[(i + 1) % count][0], polygon[(i + 1) % count][1]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            hit = not hit
    return hit


@dataclass(frozen=True)
class Zone:
    zone_id: str
    polygon: tuple[tuple[float, float], ...]
    event_types: frozenset[str]


def parse_zones(point: Any, camera_id: str) -> list[Zone]:
    """Zones of `GET /v1/point` that this camera watches. A value with a wrong shape is skipped."""
    zones: list[Zone] = []
    raw = point.get("zones") if isinstance(point, dict) else None
    for item in raw if isinstance(raw, list) else []:
        try:
            if camera_id not in item["cameraIds"]:
                continue
            polygon = tuple((float(p[0]), float(p[1])) for p in item["polygon"])
            zones.append(Zone(str(item["zoneId"]), polygon, frozenset(map(str, item["activeEventTypeIds"]))))
        except (KeyError, TypeError, ValueError, IndexError):
            continue
    return zones


@dataclass(frozen=True)
class Person:
    track: int
    bbox: tuple[int, int, int, int]
    ground: tuple[float, float]
    helmet: bool
    vest: bool
    phone: bool


@dataclass(frozen=True)
class Frame:
    width: int
    height: int
    people: tuple[Person, ...]


def parse_truth(document: Any) -> Frame | None:
    """The truth of one frame of the simulator, or `None` when the shape is not the expected one."""
    try:
        width, height = int(document["frame"]["width"]), int(document["frame"]["height"])
        if not (1 <= width <= 16384 and 1 <= height <= 16384):
            return None
        people = []
        for item in document["persons"][:MAX_PEOPLE]:
            x, y, w, h = (float(v) for v in item["box"])
            left, top = min(max(round(x * width), 0), width - 1), min(max(round(y * height), 0), height - 1)
            box = (left, top, max(1, min(round(w * width), width - left)), max(1, min(round(h * height), height - top)))
            ground = (round(float(item["ground"][0]), 2), round(float(item["ground"][1]), 2))
            if not (math.isfinite(ground[0]) and math.isfinite(ground[1])):
                return None
            people.append(
                Person(
                    int(item["track"]), box, ground, item["helmet"] is True, item["vest"] is True, item["phone"] is True
                )
            )
        return Frame(width, height, tuple(people))
    except (KeyError, TypeError, ValueError, IndexError, OverflowError):
        return None


def conditions(person: Person, zones: Sequence[Zone]) -> dict[str, str | None]:
    """Event types that hold for a person now, each with its zone (or `None`)."""
    x, y = person.ground
    here = [zone for zone in zones if inside(zone.polygon, x, y)]
    found: dict[str, str | None] = {}
    for event_type, missing in (("no_helmet", not person.helmet), ("no_vest", not person.vest)):
        if missing:
            zone = next((z for z in here if event_type in z.event_types), None)
            watched = zone or next((z for z in zones if event_type in z.event_types), None)
            if watched is not None:
                found[event_type] = watched.zone_id
    for event_type in ZONE_TYPES:
        zone = next((z for z in here if event_type in z.event_types), None)
        if zone is not None and (event_type != "phone_in_prohibited_zone" or person.phone):
            found[event_type] = zone.zone_id
    return found


@dataclass
class _Candidate:
    seen: int = 0
    missed: int = 0
    event_id: str | None = None
    started: float = 0.0


class Sender:
    """One step reads the truth and sends what changed. `api` and `truth` are injected, so a test runs it offline."""

    def __init__(
        self, config: Config, api: Http, truth: Http, photo: bytes, clock: Callable[[], float] = time.time
    ) -> None:
        self._config = config
        self._api = api
        self._truth = truth
        self._photo = photo
        self._photo_descriptor = {"sha256": hashlib.sha256(photo).hexdigest(), "bytes": len(photo)}
        self._clock = clock
        self._run = secrets.token_hex(4)
        self._next_event = 1
        self._zones: list[Zone] | None = None
        self._candidates: dict[tuple[int, str], _Candidate] = {}
        # At most one entry per event type and zone of the point: bounded by the inventory.
        self._last_opened: dict[tuple[str, str | None], float] = {}
        self._misses = 0
        self._online: bool | None = None
        # Time of the first report that said `online` and `active` without a break. `None`: no such report yet.
        self._active_from: float | None = None
        self._last_camera_report = 0.0
        self._last_metrics = 0.0
        self._samples = 0
        self.sent = {"frames": 0, "events": 0, "photos": 0, "errors": 0}

    def _post(self, path: str, body: Mapping[str, Any]) -> tuple[int, Any]:
        status, data = self._api.request("POST", path, json.dumps(body).encode(), "application/json")
        if status != 200:
            self.sent["errors"] += 1
            log("api call failed", path=path, status=status)
        return status, _json(data)

    def _load_zones(self) -> bool:
        status, data = self._api.request("GET", "/v1/point", None, None)
        if status != 200:
            log("api not ready", status=status)
            return False
        self._zones = parse_zones(_json(data), self._config.camera_id)
        log("point read", zones=len(self._zones))
        return True

    def _read_truth(self) -> Frame | None:
        status, data = self._truth.request("GET", f"/truth/{self._config.truth_camera}/latest", None, None)
        if status != 200:
            return None
        return parse_truth(_json(data))

    def _report_camera(self, now: float, online: bool) -> None:
        if online == self._online and now - self._last_camera_report < CAMERA_REPORT_SEC:
            return
        camera = {
            "cameraId": self._config.camera_id,
            "online": online,
            "reason": None if online else "video_loss",
            "anonymization": "active" if online else "inactive",
            "observedAt": iso(now),
        }
        status, _ = self._post("/v1/cameras", {"cameras": [camera]})
        if status == 200:
            self._online, self._last_camera_report = online, now
            if not online:
                self._active_from = None
            elif self._active_from is None:
                self._active_from = now
        else:
            self._active_from = None

    def _report_metrics(self, now: float) -> None:
        if now - self._last_metrics < METRICS_SEC:
            return
        elapsed = now - self._last_metrics if self._last_metrics else self._config.period_sec
        fps = round(self._samples / elapsed, 2) if elapsed > 0 else None
        self._post("/v1/metrics", {"inferenceFps": fps, "edgeTempC": None, "observedAt": iso(now)})
        self._last_metrics, self._samples = now, 0

    def _send_frame(self, now: float, frame: Frame) -> None:
        people = [
            {
                "bbox": list(person.bbox),
                "helmet": "yes" if person.helmet else "no",
                "vest": "yes" if person.vest else "no",
                "phone": "yes" if person.phone else "no",
                "ground": {"x": person.ground[0], "y": person.ground[1]},
                "track": person.track,
            }
            for person in frame.people
        ]
        body = {
            "cameraId": self._config.camera_id,
            "capturedAt": iso(now),
            "frame": {"width": frame.width, "height": frame.height},
            "people": people,
        }
        status, _ = self._post("/v1/frames", {"frames": [body]})
        if status == 200:
            self.sent["frames"] += 1

    def _event(
        self, event_id: str, event_type: str, zone_id: str | None, person: Person, frame: Frame, *, at: float
    ) -> dict[str, Any]:
        return {
            "eventId": event_id,
            "eventType": event_type,
            "cameraId": self._config.camera_id,
            "zoneId": zone_id,
            "capturedAt": iso(at),
            "status": "open",
            "confidence": CONFIDENCE,
            "frame": {"width": frame.width, "height": frame.height},
            "boxes": [{"kind": "person", "bbox": list(person.bbox)}],
            "ground": {"x": person.ground[0], "y": person.ground[1]},
            "modelVersion": MODEL_VERSION,
            "thumbnail": dict(self._photo_descriptor),
        }

    def _open_events(self, now: float, frame: Frame) -> None:
        zones = self._zones or []
        current: dict[tuple[int, str], tuple[Person, str | None]] = {}
        for person in frame.people:
            for event_type, zone_id in conditions(person, zones).items():
                current[(person.track, event_type)] = (person, zone_id)
        opened = 0
        for key, (person, zone_id) in current.items():
            candidate = self._candidates.get(key)
            if candidate is None:
                if len(self._candidates) >= MAX_OPEN_EVENTS:
                    continue
                candidate = self._candidates[key] = _Candidate()
            candidate.seen += 1
            candidate.missed = 0
            recent = now - self._last_opened.get((key[1], zone_id), float("-inf")) < MIN_EVENT_GAP_SEC
            proven = self._active_from is not None and now - self._active_from >= ANONYMIZATION_LEAD_SEC
            due = candidate.event_id is None and candidate.seen >= HOLD_SAMPLES and proven
            if due and not recent and opened < MAX_NEW_EVENTS_PER_STEP:
                event_id = f"sim-{self._run}-{self._next_event}"
                self._next_event += 1
                event = self._event(event_id, key[1], zone_id, person, frame, at=now)
                status, _ = self._post("/v1/events", {"events": [event]})
                if status != 200:
                    continue
                candidate.event_id, candidate.started = event_id, now
                self._last_opened[(key[1], zone_id)] = now
                opened += 1
                self.sent["events"] += 1
                self._send_photo(event_id)
        self._close_events(now, frame, current)

    def _send_photo(self, event_id: str) -> None:
        status, _ = self._api.request("PUT", f"/v1/events/{event_id}/thumbnail", self._photo, "image/jpeg")
        if status == 200:
            self.sent["photos"] += 1
        else:
            self.sent["errors"] += 1
            log("photo refused", status=status)

    def _close_events(self, now: float, frame: Frame, current: Mapping[tuple[int, str], object]) -> None:
        for key in [k for k in self._candidates if k not in current]:
            candidate = self._candidates[key]
            candidate.missed += 1
            if candidate.missed < (CLOSE_AFTER_SAMPLES if candidate.event_id else HOLD_SAMPLES):
                continue
            del self._candidates[key]
            if candidate.event_id is None:
                continue
            closing = {
                "eventId": candidate.event_id,
                "eventType": key[1],
                "cameraId": self._config.camera_id,
                "zoneId": None,
                "capturedAt": iso(candidate.started),
                "status": "closed",
                "closedAt": iso(now),
                "confidence": CONFIDENCE,
                "frame": {"width": frame.width, "height": frame.height},
                "boxes": [],
            }
            self._post("/v1/events", {"events": [closing]})

    def step(self) -> None:
        now = self._clock()
        if self._zones is None and not self._load_zones():
            return
        frame = self._read_truth()
        if frame is None:
            self._misses += 1
            if self._misses >= OFFLINE_AFTER_MISSES:
                self._report_camera(now, False)
            return
        self._misses = 0
        self._samples += 1
        self._report_camera(now, True)
        self._report_metrics(now)
        self._send_frame(now, frame)
        self._open_events(now, frame)


def main() -> int:
    try:
        config = load_config()
    except ConfigError as error:
        log("invalid configuration", reason=str(error))
        return 2
    photo = (Path(__file__).resolve().parent / "placeholder.jpg").read_bytes()
    sender = Sender(config, HttpClient(config.api), HttpClient(config.truth), photo)
    stop = threading.Event()
    for signum in (signal.SIGTERM, signal.SIGINT):
        signal.signal(signum, lambda *_: stop.set())
    log("api sender started", camera=config.camera_id, period_sec=config.period_sec)
    last_summary = time.monotonic()
    while not stop.is_set():
        started = time.monotonic()
        sender.step()
        if started - last_summary >= 60:
            log("api sender summary", **sender.sent)
            last_summary = started
        stop.wait(max(0.05, config.period_sec - (time.monotonic() - started)))
    log("api sender stopped", **sender.sent)
    return 0


if __name__ == "__main__":
    sys.exit(main())
