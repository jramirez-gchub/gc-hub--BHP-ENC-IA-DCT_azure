"""Source `camera-lab`: reads the local HTTP API of the camera-lab bench (ADR 0033, stage 3).

`hss-edge` never imports camera-lab nor visionkit: it talks to the bench only over HTTP, on the loopback interface
(the bench has no authentication and listens on 127.0.0.1 only). The source only reads (GET): it never changes the
bench, so it never needs the `Origin` header of the bench writes.

Endpoints: `/api/status` (video state, resolution and drawings), `/api/observations` (people now), `/api/frame.jpg`
and `/api/preview.mjpg` of EACH camera, `/api/anonimizacion` and `/api/health` (anonymization and licence, global),
`/api/epp/eventos` (latest events of every camera, newest first, each with its `camera` role) and
`/api/epp/eventos/{id}.jpg` (photo of one event).

Cameras (ADR 0033): the bench has the panorama and, optionally, a PTZ. The panorama API is at `/api/...` and
the PTZ is mounted at `/ptz/api/...` (`bench_path`). The inventory maps each bench role to its camera
(`mapping.CONTRACT_ROLE_OF_BENCH_ROLE`): `panorama` -> the `panoramic` camera, `ptz` -> the `ptz` camera. Every
rule below runs PER CAMERA, with that camera's own state: its video state, its anonymization, its drawings switch,
its frame size, its people, its boxes, its episodes and its observations. A person of one camera is never joined
with a person of the other: the track numbers of the 2 cameras are different spaces and nothing crosses (no identity
between cameras). An inventory without a `ptz` camera behaves as before (panorama only).

Rules:
- Untrusted input: every reply has a byte bound, a total deadline (connection, status line, headers and body) and a
  type check (`mapping.py`). No payload reaches a log. The only bench value that enters a request path is an event id
  that matches `^[0-9a-f]{12}$`.
- A background thread reads the bench every `poll_sec`. `poll()` only takes what the thread queued: a slow or hung
  bench never blocks the agent loop. If the thread has not finished a read for `STALE_CYCLES` periods (at least
  `MIN_STALE_SEC`), `cameras()` reports the camera offline.
- Camera online: the bench reports `live` video AND active anonymization: `/api/anonimizacion` with state `activa`,
  source `visionkit` and `camera_mosaic` null (the source `camara` is the mosaic of the camera, which the bench itself
  marks as not verified), and `/api/health` with `camaras.<role>.anonimizada` true and `error_anonimizacion` null.
  `/api/anonimizacion` and `/api/health` are global (the PTZ app has no `/ptz/api/anonimizacion`); the role picks its
  own entry of `camaras`. Otherwise the camera is offline and a `health` event (`down`, `video_loss`) reports it. A
  bench that does not answer puts every camera offline; a camera whose own `/api/status` does not answer is the
  only one offline. The edge never crash-loops.
- Fail closed on the photo, 2 conditions, each read for the CAMERA OF THE EVENT. A photo is fetched, stored and
  uploaded only if, without a break, since before the event time:
  1. anonymization was seen active for the camera of the event (rule above), and
  2. the drawings of that camera were seen off (its own `/api/status` or `/ptz/api/status`, `overlays` false). Each
     camera has its own drawings switch. With the drawings on, the photo carries the boxes and the tracking number
     of each person (`#4 C- V-`). A missing or non-boolean value counts as on.
  Order of a cycle: the event list first, then the state reads (the global ones, then the status of each camera).
  The start of a proof is taken after the last of the state reads (conservative), and a bench that does not answer
  is a break. The photo of a listed event was taken when the bench recorded it, before the list read, so before
  `proof_start` (the start of the state reads of the same cycle): an event with `t > proof_start` is not confirmed.
  It goes without photo, with its own `capturedAt` (the cloud flags a capture time in the future as a clock skew and
  uses its receive time). Otherwise the finding goes without image and without evidence manifest, and a log code
  says why.
  Limit: the bench is sampled every `poll_sec`. A change that is undone between 2 samples (drawings on and off again)
  is not seen: camera-lab offers no counter of changes (ADR 0033, accepted risk).
- Box of a finding: the bench event has no box, only a tracking number. The source keeps, for each camera, the last
  `BOX_SAMPLES` boxes of each track with their bench time (`/api/observations` `timestamp`, the clock of the event
  `t`) and sends the box of the event time: between the boxes read before and after it, in proportion to the time,
  else the nearest one.
  The box then matches the photo, which the bench takes at the event time. Limit: a person who changes speed or
  direction between 2 reads gets an approximate box.
- Deduplication and restart: `findingId` is a UUID v5 of the event id. The ids of the events already handed to the
  agent are saved in `<data>/camera-lab/seen.json`. An id is saved at the next `poll()`, after the agent queued the
  event in its outbox: a crash in between sends the event again with the same `findingId` (the cloud answers
  `repeated`), never loses it. Events older than `MAX_EVENT_AGE_SEC` are not sent.
- Episodes (ADR 0034, `episodes.py`): a helmet or vest event of a track opens ONE finding (`open`) for the episode of
  that person, not one per bench alarm. The people of `/api/observations` (while the proof is usable) extend the
  episode and its path; the episode closes the finding later (`closed`, with `closedAt` and `path`). The open episodes
  are saved in `<data>/camera-lab/episodes.json` (panorama) and `episodes-ptz.json` (PTZ), so a restart closes or
  resumes them. Each camera has its own episodes. An event of another kind, or without a track number, still sends
  one `closed` finding.
- Observations (`observer.py`): one observer per camera, with the monitoring zones of that camera. A zone that lists
  both cameras is observed by the first one (panorama first), so the cloud never gets 2 messages for a zone and
  period. The occupancy grid of the panorama goes in its first zone. The PTZ sends none: its view moves.
- Telemetry (`metrics()`): the load of the machine and the frame counters come from the panorama (`/api/status` and
  `/api/health`), as before. The PTZ reports its own state and findings, not telemetry.
- Cleared photos (`evidence.fetch`): a finding sent WITH a thumbnail passed both proofs above. The source keeps
  `findingId -> (event id, SHA-256, size)` of those photos in `<data>/camera-lab/cleared.json` (newest `MAX_SEEN`),
  saved at the end of the cycle, before the event ids of that cycle. `cleared_photo` reads the photo of the bench again
  and returns it only if it has the same SHA-256 and size as the cleared bytes: a photo that was never cleared, or that
  changed, never leaves. The file holds hashes and ids only, never a photo.
"""

from __future__ import annotations

import contextlib
import hashlib
import http.client
import json
import re
import socket
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..contract import iso_now
from ..contract.envelope import UUID, decode_json
from ..episodes import STATE_OF_KIND, Episodes, Verdict
from ..log import Logger
from ..mapping import (
    EVENT_TYPE_OF_KIND,
    MAX_PEOPLE,
    BenchDataError,
    BenchEvent,
    Person,
    PointMap,
    build_finding,
    build_manifest,
    event_id_of,
    finding_id,
    parse_event,
    parse_people,
)
from ..observer import Observer, observed_zones
from ..storage import private_dir, read_own, write_atomic
from ..thermal import edge_temp_c
from ..uploader import MAX_THUMBNAIL_BYTES, SHA256, Uploader
from .base import CameraStatus, SourceEvent, SourceMetrics

BENCH_HOST = "127.0.0.1"
MAX_JSON_BYTES = 256 * 1024
MAX_EVENTS = 100
MAX_NEW_EVENTS_PER_CYCLE = 20
MAX_EVENT_AGE_SEC = 3600
MAX_SEEN = 2000
MAX_SEEN_FILE_BYTES = 64 * 1024
MAX_CLEARED_FILE_BYTES = 1024 * 1024
# The open episodes are saved when one opens or closes, and at least this often while one is open (its path grows).
EPISODES_SAVE_SEC = 10.0
MAX_EPISODES_FILE_BYTES = 8 * 1024 * 1024
MAX_FRAME_SIDE = 16384
BOX_MEMORY_SEC = 30.0
REQUEST_TIMEOUT_SEC = 3.0
# Tracks with boxes kept in memory, at most: 2 full lists of people.
MAX_BOXES = 2 * MAX_PEOPLE
# Boxes kept per track, newest last. With the default read period they cover the seconds around an event.
BOX_SAMPLES = 8
Box = tuple[float, float, float, float]
# `cameras()` reports the camera offline when the bench thread has not finished a read for this long.
STALE_CYCLES = 3
MIN_STALE_SEC = 30.0
JPEG_MAGIC = b"\xff\xd8\xff"
# Short codes of the bench (video state, licence state) may enter a log. Anything else is logged as `other`.
CODE = re.compile(r"[a-z_]{1,32}", re.ASCII)
PANORAMA_ROLE = "panorama"
# Where the app of each camera role is mounted in the bench (`camera_lab_core.web.app`: the PTZ is mounted at `/ptz`).
MOUNT_OF_ROLE: Mapping[str, str] = {PANORAMA_ROLE: "", "ptz": "/ptz"}
# Bounds of the load fields of the telemetry (the contract rejects a value out of them).
MAX_COUNTER = 1_000_000_000
MAX_INFERENCE_MS = 60_000


class BenchError(Exception):
    """The bench did not give a usable reply. `reason` is a short code: never the reply."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _code(value: object) -> str:
    return value if isinstance(value, str) and CODE.fullmatch(value) is not None else "other"


def bench_path(role: str, path: str) -> str:
    """The request path of an API route of the camera of `role` (`/api/status` -> `/ptz/api/status` for the PTZ).
    `role` comes from the inventory mapping, never from a bench value: an unknown role is a bug (`KeyError`)."""
    return MOUNT_OF_ROLE[role] + path


class BenchClient:
    """Requests to the bench on 127.0.0.1: GET, and the one POST of the PTZ command (`post_json`). No proxy, no
    redirect, a deadline and a byte bound on every reply."""

    def __init__(self, port: int, timeout_sec: float = REQUEST_TIMEOUT_SEC) -> None:
        self._port = port
        self._timeout = timeout_sec

    def _get(self, path: str, limit: int, *, timeout_sec: float | None = None) -> tuple[int, bytes]:
        return self._request("GET", path, limit, timeout_sec=timeout_sec)

    def _headers(self, with_body: bool) -> dict[str, str]:
        headers = {"Accept": "application/json, image/jpeg"}
        if with_body:
            # The bench accepts a POST only from its own page: the Origin must equal its Host (`protect_local_preview`).
            headers["Content-Type"] = "application/json"
            headers["Origin"] = f"http://{BENCH_HOST}" + ("" if self._port == 80 else f":{self._port}")
        return headers

    def _request(
        self, method: str, path: str, limit: int, *, body: bytes | None = None, timeout_sec: float | None = None
    ) -> tuple[int, bytes]:
        timeout = self._timeout if timeout_sec is None else timeout_sec
        deadline = time.monotonic() + timeout
        connection = http.client.HTTPConnection(BENCH_HOST, self._port, timeout=timeout)
        expired = threading.Event()

        def expire() -> None:
            # The total deadline: the socket timeout bounds one read only, and a bench that drips the status line or
            # the headers (or repeats `100 Continue`) would pass it. Shutting the socket down ends any read at once.
            expired.set()
            sock = connection.sock
            if sock is not None:
                with contextlib.suppress(OSError):
                    sock.shutdown(socket.SHUT_RDWR)

        timer = threading.Timer(timeout, expire)
        timer.daemon = True
        timer.start()
        try:
            connection.request(method, path, body=body, headers=self._headers(body is not None))
            if expired.is_set():
                raise BenchError("timeout")  # the timer fired before the socket existed
            response = connection.getresponse()
            if response.status < 200:
                raise BenchError("status")  # an interim reply (1xx) is never a final answer of the bench
            declared = response.getheader("Content-Length")
            if declared is not None and declared.isascii() and declared.isdigit() and int(declared) > limit:
                raise BenchError("too_large")
            chunks: list[bytes] = []
            size = 0
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise BenchError("timeout")
                # The socket timeout is the time left: a reply that drips bytes cannot pass the total deadline.
                if connection.sock is not None:
                    connection.sock.settimeout(remaining)
                chunk = response.read1(min(4096, limit + 1 - size))
                if not chunk:
                    break
                chunks.append(chunk)
                size += len(chunk)
                if size > limit:
                    raise BenchError("too_large")
            if expired.is_set():
                raise BenchError("timeout")
            return response.status, b"".join(chunks)
        except TimeoutError as error:
            raise BenchError("timeout") from error
        except (OSError, http.client.HTTPException) as error:
            raise BenchError("timeout" if expired.is_set() else "unreachable") from error
        finally:
            _stop_timer(timer)
            connection.close()

    def get_json(self, path: str, *, timeout_sec: float | None = None) -> object:
        status, body = self._get(path, MAX_JSON_BYTES, timeout_sec=timeout_sec)
        if status != 200:
            raise BenchError("status")
        try:
            return decode_json(body)
        except (ValueError, RecursionError) as error:
            raise BenchError("not_json") from error

    def post_json(self, path: str, body: Mapping[str, Any], *, timeout_sec: float) -> tuple[int, object]:
        """POST `body` as JSON. Returns the status and the decoded reply (`None` when the reply is not JSON): the
        caller reads the error code of a refusal from it. Raises `BenchError` when the bench does not answer in
        `timeout_sec` (the total deadline) or the reply is too large."""
        status, raw = self._request(
            "POST", path, MAX_JSON_BYTES, body=json.dumps(body).encode("utf-8"), timeout_sec=timeout_sec
        )
        try:
            return status, decode_json(raw)
        except (ValueError, RecursionError):
            return status, None

    def get_frame(self, role: str = PANORAMA_ROLE) -> bytes:
        """The current frame of the camera of `role` (after its frame filters, anonymization included). Raises
        `BenchError`."""
        status, body = self._get(bench_path(role, "/api/frame.jpg"), MAX_THUMBNAIL_BYTES)
        if status != 200:
            raise BenchError("status")
        if not body.startswith(JPEG_MAGIC):
            raise BenchError("not_jpeg")
        return body

    def get_photo(self, event_id: str) -> bytes | None:
        """The JPEG of an event, or `None` when the bench has no photo (404). Raises `BenchError` otherwise."""
        if event_id_of({"id": event_id}) is None:
            raise BenchError("bad_event_id")
        status, body = self._get(f"/api/epp/eventos/{event_id}.jpg", MAX_THUMBNAIL_BYTES)
        if status == 404:
            return None
        if status != 200:
            raise BenchError("status")
        if not body.startswith(JPEG_MAGIC):
            raise BenchError("not_jpeg")
        return body


def _stop_timer(timer: threading.Timer) -> None:
    """Cancel the deadline timer and wait for a running `expire`: once the socket is closed, its file descriptor
    number may belong to another socket of the process."""
    timer.cancel()
    if timer.is_alive() and threading.current_thread() is not timer:
        timer.join()


def _frame_of(status: Mapping[str, Any]) -> tuple[int, int] | None:
    value = status.get("resolution")
    if not isinstance(value, list) or len(value) != 2:
        return None
    width, height = value
    for side in (width, height):
        if isinstance(side, bool) or not isinstance(side, int) or not 1 <= side <= MAX_FRAME_SIDE:
            return None
    return width, height


def _is_null(value: Mapping[str, Any], key: str) -> bool:
    """The key is present and null. A missing key is not proof."""
    return key in value and value[key] is None


def _anonymized(anonymization: object, health: object, role: str) -> bool:
    if not isinstance(anonymization, Mapping) or anonymization.get("state") != "activa":
        return False
    # The source `camara` (the mosaic of the camera itself) is a mode the bench marks as not verified.
    if anonymization.get("source") != "visionkit" or not _is_null(anonymization, "camera_mosaic"):
        return False
    cameras = health.get("camaras") if isinstance(health, Mapping) else None
    camera = cameras.get(role) if isinstance(cameras, Mapping) else None
    return isinstance(camera, Mapping) and camera.get("anonimizada") is True and _is_null(camera, "error_anonimizacion")


def _drawings_off(status: Mapping[str, Any]) -> bool:
    """`/api/status` reports the drawings off. A missing or non-boolean value counts as on."""
    return status.get("overlays") is False


def _inference_fps(status: Mapping[str, Any]) -> float | None:
    """Frames per second of the slowest analytics source of the bench (`/api/status` `analytics.timing.<source>.fps`):
    the rate at which people and helmets are decided. `None` without a usable number."""
    analytics = status.get("analytics")
    timing = analytics.get("timing") if isinstance(analytics, Mapping) else None
    if not isinstance(timing, Mapping):
        return None
    rates = [entry.get("fps") for entry in timing.values() if isinstance(entry, Mapping)]
    numbers = [float(fps) for fps in rates if isinstance(fps, (int, float)) and not isinstance(fps, bool)]
    usable = [fps for fps in numbers if 0 <= fps < 1000]
    return round(min(usable), 1) if usable else None


def _percent(value: object) -> float | None:
    """A load in percent (0..100) as the bench reports it. A bool, a text or a number out of range is `None`."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= 100:
        return None
    return round(float(value), 1)


def _load_pct(health: object, key: str) -> float | None:
    """`/api/health` `<key>.carga_pct` (`cpu` or `gpu`): the busy percentage of the whole machine, or `None`."""
    entry = health.get(key) if isinstance(health, Mapping) else None
    return _percent(entry.get("carga_pct")) if isinstance(entry, Mapping) else None


def _count(value: object) -> int | None:
    """A cumulative frame counter. A bool, a float or a negative or huge number is `None`."""
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= MAX_COUNTER:
        return None
    return value


def _video_frames(status: Mapping[str, Any]) -> int | None:
    """Frames the bench decoded, anonymized and published since it started (`/api/status` `analytics.cuadros.video`)."""
    analytics = status.get("analytics")
    frames = analytics.get("cuadros") if isinstance(analytics, Mapping) else None
    return _count(frames.get("video")) if isinstance(frames, Mapping) else None


def _analyzed_frames(status: Mapping[str, Any]) -> dict[str, int]:
    """Frames each analytics source processed since it started (`analytics.timing.<source>.analizados`). A source
    without a usable counter is left out. The names of the sources are bench codes: they never reach a log."""
    analytics = status.get("analytics")
    timing = analytics.get("timing") if isinstance(analytics, Mapping) else None
    if not isinstance(timing, Mapping):
        return {}
    counts = {name: _count(entry.get("analizados")) for name, entry in timing.items() if isinstance(entry, Mapping)}
    return {name: count for name, count in counts.items() if isinstance(name, str) and count is not None}


def _inference_ms(status: Mapping[str, Any]) -> float | None:
    """Mean ms per analysed frame of the slowest analytics source (`analytics.timing.<source>.ms`), or `None`."""
    analytics = status.get("analytics")
    timing = analytics.get("timing") if isinstance(analytics, Mapping) else None
    if not isinstance(timing, Mapping):
        return None
    costs = [entry.get("ms") for entry in timing.values() if isinstance(entry, Mapping)]
    numbers = [float(ms) for ms in costs if isinstance(ms, (int, float)) and not isinstance(ms, bool)]
    usable = [ms for ms in numbers if 0 <= ms <= MAX_INFERENCE_MS]
    return round(max(usable), 1) if usable else None


def _delta(current: int, previous: int) -> int:
    """Frames since the previous sample of a cumulative counter. A lower value means the bench (or the source)
    restarted: its new value counts all from the restart."""
    return current - previous if current >= previous else current


def _licence(health: object) -> str:
    licence = health.get("licencia") if isinstance(health, Mapping) else None
    return _code(licence.get("estado")) if isinstance(licence, Mapping) else "other"


@dataclass(frozen=True)
class ClearedPhoto:
    """A photo that passed the anonymization and drawings proof and was sent with its finding: the exact bytes."""

    event_id: str
    sha256: str
    size: int


class _Camera:
    """What the source keeps for ONE camera of the bench (one bench role). Nothing here is shared with another camera:
    the track numbers of 2 cameras are different spaces, and no person is matched between cameras."""

    def __init__(self, role: str, camera_id: str, observer: Observer) -> None:
        self.role = role
        self.camera_id = camera_id
        self.observer = observer
        # Only the cycle thread (and `start`) touches the episodes.
        self.episodes = Episodes()
        self.episodes_saved = 0.0
        # Resolution of the last `live` frame, in pixels.
        self.frame: tuple[int, int] | None = None
        # Track number -> (boxes with their bench time, oldest first; time seen). In memory only; never sent and
        # never logged.
        self.boxes: dict[int, tuple[deque[tuple[float, Box]], float]] = {}
        # Written under the lock of the source (`cameras()` reads it from another thread).
        self.online: bool | None = None

    @property
    def episodes_file(self) -> str:
        return "episodes.json" if self.role == PANORAMA_ROLE else f"episodes-{self.role}.json"


class CameraLabSource:
    def __init__(
        self,
        *,
        inventory: Mapping[str, Any],
        bench: BenchClient,
        data_dir: Path,
        log: Logger,
        uploader: Uploader | None,
        poll_sec: float = 2.0,
        observation_period_sec: int = 300,
        clock: Callable[[], float] = time.time,
        monotonic: Callable[[], float] = time.monotonic,
        background: bool = True,
        temperature: Callable[[], float | None] = edge_temp_c,
    ) -> None:
        self._background = background
        self._temperature = temperature
        self._inference_fps: float | None = None
        # Load and work of the bench, as of the last read. `None`: the bench did not answer or gave no usable value.
        self._cpu_pct: float | None = None
        self._gpu_pct: float | None = None
        self._inference_ms: float | None = None
        self._video_total: int | None = None
        self._analyzed_total: dict[str, int] | None = None
        # Counters at the previous telemetry sample (`metrics()`), to give deltas.
        self._video_prev: int | None = None
        self._analyzed_prev: dict[str, int] = {}
        self._monotonic = monotonic
        self._stale_sec = max(MIN_STALE_SEC, STALE_CYCLES * poll_sec)
        self._last_cycle = monotonic()
        self._point = PointMap.from_inventory(inventory)
        self._bench = bench
        self._dir = private_dir(data_dir / "camera-lab")
        self._log = log
        self._uploader = uploader
        self._poll_sec = poll_sec
        self._clock = clock
        self._camera_ids = [camera["cameraId"] for camera in inventory["cameras"]]
        # The cameras of the bench that the inventory has, panorama first. A zone that lists 2 cameras is observed by
        # the first one only: the cloud never gets 2 `observations` for the same zone and period.
        self._cams: dict[str, _Camera] = {}
        claimed: set[str] = set()
        for role in MOUNT_OF_ROLE:
            camera_id = self._point.camera_of_role.get(role)
            if camera_id is None:
                continue
            zones = [zone for zone in observed_zones(inventory, camera_id) if zone.zone_id not in claimed]
            claimed.update(zone.zone_id for zone in zones)
            # No occupancy grid for the PTZ: its view moves, so a cell of the frame is not a place on the ground.
            grid_camera = camera_id if role == PANORAMA_ROLE else None
            observer = Observer(self._point.point_id, zones, observation_period_sec, poll_sec, camera_id=grid_camera)
            self._cams[role] = _Camera(role, camera_id, observer)
        # `_released` is how `poll` tells the cycle thread which closed findings the agent has taken.
        self._released: list[str] = []
        self._pending_release: list[str] = []
        self._lock = threading.Lock()
        self._queue: list[tuple[SourceEvent, str | None]] = []
        self._handed: list[str] = []
        self._seen: OrderedDict[str, None] = OrderedDict()
        # findingId -> the photo cleared for it, oldest first. Saved in `cleared.json` when `_cleared_dirty`.
        self._cleared: OrderedDict[str, ClearedPhoto] = OrderedDict()
        self._cleared_dirty = False
        self._licence: str | None = None
        # Bench role -> time since anonymization is seen active without a break. A role is absent while it is not.
        self._anonymized_since: dict[str, float] = {}
        # Bench role -> time since the drawings of that camera are seen off without a break. A role is absent while
        # they are not (each camera has its own switch).
        self._clean_since: dict[str, float] = {}
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.dropped = 0
        self.boxes_dropped = 0
        # Photos withheld, by reason (log codes). Counts only.
        self.withheld: dict[str, int] = {}

    # ------------------------------------------------------------------ Source protocol

    @property
    def uploader(self) -> Uploader | None:
        return self._uploader

    def start(self) -> None:
        self._load_seen()
        self._load_cleared()
        self._load_episodes()
        for cam in self._cams.values():
            cam.observer.start(self._clock())
        if self._background and self._uploader is not None:
            self._uploader.start()
        if self._background and self._thread is None:
            self._stop.clear()
            self._thread = threading.Thread(target=self._loop, name="hss-edge-camera-lab", daemon=True)
            self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=10)
            self._thread = None
        if self._uploader is not None:
            self._uploader.stop()
        with self._lock:
            self._commit(self._handed)
            self._handed = []
        self._save_episodes(self._clock(), force=True)

    def cameras(self) -> list[CameraStatus]:
        with self._lock:
            fresh = self._monotonic() - self._last_cycle <= self._stale_sec
            online = {cam.camera_id: cam.online is True and fresh for cam in self._cams.values()}
        return [CameraStatus(camera_id, online.get(camera_id, False)) for camera_id in self._camera_ids]

    def poll(self, now: str) -> list[SourceEvent]:
        with self._lock:
            # The events of the last call are in the outbox now: their ids may be saved.
            self._commit(self._handed)
            batch, self._queue = self._queue, []
            self._handed = [event_id for _, event_id in batch if event_id is not None]
            # The closed findings of the previous batch are in the outbox now: the episodes may forget them.
            self._released.extend(self._pending_release)
            self._pending_release = [e.data["findingId"] for e, _ in batch if e.kind == "finding"]
        return [event for event, _ in batch]

    def metrics(self) -> SourceMetrics:
        with self._lock:
            fps = self._inference_fps
            cpu, gpu, ms = self._cpu_pct, self._gpu_pct, self._inference_ms
            video, analyzed = self._frames_since_last_sample()
        return SourceMetrics(
            inference_fps=fps,
            edge_temp_c=self._temperature(),
            cpu_pct=cpu,
            gpu_pct=gpu,
            frames_video=video,
            frames_analyzed=analyzed,
            inference_ms=ms,
        )

    def _frames_since_last_sample(self) -> tuple[int | None, int | None]:
        """Frames the bench published and the analysis processed since the previous call (lock held). `None` on the
        first call and while the bench gives no counter. The previous values stay when the bench is silent, so the
        next answer covers the whole gap. The analysis count is the one of the busiest source: every source sees
        frames of the same video, so the sum would pass the video count."""
        video: int | None = None
        analyzed: int | None = None
        if self._video_total is not None:
            if self._video_prev is not None:
                video = _delta(self._video_total, self._video_prev)
            self._video_prev = self._video_total
        if self._analyzed_total is not None:
            deltas = [
                _delta(count, self._analyzed_prev[name])
                for name, count in self._analyzed_total.items()
                if name in self._analyzed_prev
            ]
            analyzed = max(deltas, default=None)
            self._analyzed_prev = dict(self._analyzed_total)
        return video, analyzed

    # ------------------------------------------------------------------ bench cycle

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.step()
            except Exception as error:  # one bad cycle must not stop the source
                self._log.error("camera-lab cycle failed", error=type(error).__name__)
            self._stop.wait(self._poll_sec)

    def step(self) -> None:
        """One read of the bench. The background thread calls it; tests call it directly."""
        try:
            self._step()
        finally:
            with self._lock:
                self._last_cycle = self._monotonic()

    def _step(self) -> None:
        self._release_taken()
        # The event list is read BEFORE the states: every listed event (and its photo, taken when the bench recorded
        # it) is older than the start of the state reads below. A photo needs `event.t <= proof_start`.
        events = self._event_list()
        proof_start = self._clock()
        try:
            anonymization = self._bench.get_json("/api/anonimizacion")
            health = self._bench.get_json("/api/health")
        except BenchError as error:
            self._bench_lost(f"bench_{error.reason}")
            return
        # One status per camera: each has its own video state, resolution and drawings switch. A camera whose status
        # does not answer is the only one that goes offline; its proofs start again from zero.
        statuses: dict[str, Mapping[str, Any]] = {}
        lost: dict[str, str] = {}
        for role in self._cams:
            try:
                reply = self._bench.get_json(bench_path(role, "/api/status"))
            except BenchError as error:
                lost[role] = f"bench_{error.reason}"
                continue
            statuses[role] = reply if isinstance(reply, Mapping) else {}
        # The proof time is after the last answer: the states were seen at or before this time, never later.
        now = self._clock()
        self._note_licence(_licence(health))
        self._note_metrics(health, statuses.get(PANORAMA_ROLE))
        for role, cam in self._cams.items():
            status = statuses.get(role)
            if status is None:
                self._anonymized_since.pop(role, None)
                self._clean_since.pop(role, None)
                self._set_online(cam, False, lost.get(role, "bench_status"))
                self._sample_people(cam, now, False)
                continue
            live = status.get("state") == "live"
            frame = _frame_of(status)
            if live and frame is not None:
                cam.frame = frame
            self._update_proofs(role, status, anonymization, health, now)
            anonymized = role in self._anonymized_since
            if not live:
                self._set_online(cam, False, f"video_{_code(status.get('state'))}")
            elif not anonymized:
                self._set_online(cam, False, "anonymization_inactive")
            else:
                self._set_online(cam, True, "")
            self._sample_people(cam, now, live and anonymized)
        if events is not None:
            try:
                self._read_events(now, events, proof_start)
            except BenchError as error:
                self._log.warn("camera-lab events not read", reason=error.reason)
        self._queue_observations(now)
        self._save_episodes(now)

    def _bench_lost(self, reason: str) -> None:
        """The bench did not answer a global read: every camera is offline. It may produce photos without
        anonymization or with drawings, so both proofs start again from zero."""
        now = self._clock()
        self._anonymized_since.clear()
        self._clean_since.clear()
        self._note_load(None, None, None)
        for cam in self._cams.values():
            self._set_online(cam, False, reason)
            self._sample_people(cam, now, False)
        self._queue_observations(now)
        self._save_episodes(now)

    def _note_metrics(self, health: object, status: Mapping[str, Any] | None) -> None:
        """The telemetry of the bench is the one of the panorama: its status and the load of the machine."""
        if status is None:
            self._note_load(None, None, None)
            return
        live = status.get("state") == "live"
        with self._lock:
            self._inference_fps = _inference_fps(status) if live else None
        self._note_load(health, status, live)

    def _note_load(self, health: object, status: Mapping[str, Any] | None, live: bool | None) -> None:
        """Keep the machine load and the frame counters of this read for the telemetry. Without a read (`status` is
        `None`) everything is unknown."""
        with self._lock:
            if status is None:
                self._cpu_pct = self._gpu_pct = self._inference_ms = None
                self._video_total = self._analyzed_total = None
                return
            self._cpu_pct = _load_pct(health, "cpu")
            self._gpu_pct = _load_pct(health, "gpu")
            self._inference_ms = _inference_ms(status) if live else None
            self._video_total = _video_frames(status)
            self._analyzed_total = _analyzed_frames(status) or None

    def _event_list(self) -> object:
        try:
            return self._bench.get_json(f"/api/epp/eventos?limit={MAX_EVENTS}")
        except BenchError as error:
            self._log.warn("camera-lab events not read", reason=error.reason)
            return None

    def _update_proofs(
        self, role: str, status: Mapping[str, Any], anonymization: object, health: object, now: float
    ) -> None:
        """The 2 proofs of the camera of `role`: its anonymization (global states, its own entry) and its drawings
        (its own status). A proof that does not hold breaks the run: it starts again at the next good read."""
        if _anonymized(anonymization, health, role):
            self._anonymized_since.setdefault(role, now)
        else:
            self._anonymized_since.pop(role, None)
        if _drawings_off(status):
            self._clean_since.setdefault(role, now)
        else:
            self._clean_since.pop(role, None)

    def _release_taken(self) -> None:
        """The closed findings that the agent took no longer need to survive a restart: the episodes forget them."""
        with self._lock:
            released, self._released = self._released, []
        if released:
            for cam in self._cams.values():
                cam.episodes.release(released)

    def _sample_people(self, cam: _Camera, now: float, usable: bool) -> None:
        if not usable:
            cam.observer.sample(now, None)
            self._step_episodes(cam, now, None)
            return
        try:
            people = parse_people(self._bench.get_json(bench_path(cam.role, "/api/observations")))
        except (BenchError, BenchDataError):
            cam.observer.sample(now, None)
            self._step_episodes(cam, now, None)
            return
        # Monotonic time: a step back of the wall clock never keeps old boxes alive.
        seen_at = self._monotonic()
        for person in people:
            if person.track_id is None:
                continue
            # Pop and insert again: the dict keeps the tracks in the order they were last seen.
            samples = cam.boxes.pop(person.track_id, (deque(maxlen=BOX_SAMPLES), 0.0))[0]
            # The bench time of the box (the clock of an event `t`). A bench without it: the time of this read.
            taken = now if person.timestamp is None else person.timestamp
            if not samples or taken > samples[-1][0]:
                samples.append((taken, person.bbox))
            elif taken == samples[-1][0]:
                samples[-1] = (taken, person.bbox)
            cam.boxes[person.track_id] = (samples, seen_at)
        for track, (_, seen) in list(cam.boxes.items()):
            if seen_at - seen > BOX_MEMORY_SEC:
                del cam.boxes[track]
        # Hard bound: the oldest boxes go first (the dict keeps insertion order, refreshed above).
        excess = len(cam.boxes) - MAX_BOXES
        if excess > 0:
            for track in list(cam.boxes)[:excess]:
                del cam.boxes[track]
            self.boxes_dropped += excess
            self._log.warn("camera-lab boxes capped", cameraId=cam.camera_id, dropped=excess)
        cam.observer.sample(now, people, cam.frame)
        self._step_episodes(cam, now, people)

    def _step_episodes(self, cam: _Camera, now: float, people: Sequence[Person] | None) -> None:
        """The people of this sample (`None`: no usable data) extend the open episodes of the camera; the closed ones
        are queued."""
        messages = cam.episodes.observe(now, people)
        if not messages:
            return
        for message in messages:
            self._log.info(
                "camera-lab episode closed", findingId=message["findingId"], points=len(message.get("path", []))
            )
        with self._lock:
            for message in messages:
                self._queue.append((SourceEvent("finding", message, message["closedAt"]), None))

    def _read_events(self, now: float, raw: object, proof_start: float) -> None:
        if not isinstance(raw, list) or len(raw) > MAX_EVENTS:
            raise BenchError("bad_events")
        try:
            self._read_event_items(now, raw, proof_start)
        finally:
            # Before the event ids of this cycle are saved (next `poll()`): a finding in `seen.json` is never missing
            # here, even after a bench error half way through the list.
            self._save_cleared()

    def _read_event_items(self, now: float, raw: list[Any], proof_start: float) -> None:
        malformed = 0
        handled = 0
        # The bench lists the newest first: send in time order.
        for item in reversed(raw):
            if handled >= MAX_NEW_EVENTS_PER_CYCLE:
                break
            event_id = event_id_of(item)
            if event_id is not None and self._is_seen(event_id):
                continue
            try:
                event = parse_event(item)
            except BenchDataError:
                malformed += 1
                if event_id is not None:
                    self._queue_seen(event_id)
                continue
            if now - event.t > MAX_EVENT_AGE_SEC:
                self._queue_seen(event.event_id)
                continue
            if EVENT_TYPE_OF_KIND.get(event.kind) is None or event.role not in self._point.camera_of_role:
                self.dropped += 1
                self._queue_seen(event.event_id)
                continue
            frame = self._cams[event.role].frame
            if frame is None:
                continue  # no resolution of that camera seen yet: try again at the next cycle
            verdict = self._admit(event, now)
            if verdict in ("known", "merged", "stale"):
                # The same person, or an alarm older than the end of its episode: nothing to send.
                self._queue_seen(event.event_id)
                continue
            handled += 1
            self._handle_event(event, frame, proof_start, opens_episode=verdict == "new")
        if malformed:
            self._log.warn("camera-lab events refused", count=malformed)

    def _admit(self, event: BenchEvent, now: float) -> Verdict | None:
        """What an event of a kind with episodes does (`episodes.admit`), in the episodes of the camera of the event.
        `None` for any other event."""
        if event.kind not in STATE_OF_KIND or event.track_id is None:
            return None
        cam = self._cams[event.role]
        fid = finding_id(self._point.point_id, event.event_id)
        box = self._box_at(cam, event.track_id, event.t)
        verdict = cam.episodes.admit(event.kind, event.track_id, box, now=now, event_t=event.t, finding_id=fid)
        if verdict in ("known", "merged", "stale"):
            self._log.debug("camera-lab event joins an episode", findingId=fid, verdict=verdict)
        return verdict

    def _handle_event(
        self, event: BenchEvent, frame: tuple[int, int], proof_start: float, *, opens_episode: bool = False
    ) -> None:
        # `opens_episode`: the event opens an episode. Any other event (another kind, no track number, too many
        # open episodes) sends its finding `closed`, as before.
        fid = finding_id(self._point.point_id, event.event_id)
        cam = self._cams[event.role]
        box = None if event.track_id is None else self._box_at(cam, event.track_id, event.t)
        thumbnail: dict[str, Any] | None = None
        withheld = None if self._uploader is None else self._photo_withheld(event, proof_start)
        if withheld is not None:
            self._withhold(fid, withheld)
        elif self._uploader is not None:
            try:
                photo = self._bench.get_photo(event.event_id)
            except BenchError as error:
                if error.reason in ("unreachable", "timeout"):
                    raise  # retry the whole event at the next cycle
                self._log.warn("camera-lab photo refused", findingId=fid, reason=error.reason)
                photo = None
            if photo is None:
                self._log.info("camera-lab event without photo", findingId=fid)
            else:
                stored = self._uploader.enqueue(fid, photo)
                if stored is None:
                    self._withhold(fid, "upload_queue_full")
                else:
                    thumbnail = {"sha256": stored[0], "bytes": stored[1]}
        finding = build_finding(event, self._point, frame, box, thumbnail, episode=opens_episode)
        if finding is None:
            return
        if opens_episode and event.track_id is not None:
            cam.episodes.start(event.kind, event.track_id, finding, started_at=event.t, box=box, frame=frame)
        with self._lock:
            self._queue.append((SourceEvent("finding", finding, finding["capturedAt"]), event.event_id))
            if thumbnail is not None:
                manifest = build_manifest(finding, thumbnail["sha256"], thumbnail["bytes"])
                self._queue.append((SourceEvent("evidence", manifest, iso_now()), None))
                cleared = ClearedPhoto(event.event_id, thumbnail["sha256"], thumbnail["bytes"])
                self._remember_cleared(finding["findingId"], cleared)

    @staticmethod
    def _box_at(cam: _Camera, track_id: int, t: float) -> Box | None:
        """The box of a track of the camera at the bench time `t` (the time of an event and of its photo): between the
        boxes read before and after `t`, in proportion to the time; else the box nearest in time. `None` for an
        unknown track."""
        entry = cam.boxes.get(track_id)
        if entry is None or not entry[0]:
            return None
        before: tuple[float, Box] | None = None
        for taken, box in entry[0]:
            if taken <= t:
                before = (taken, box)
                continue
            if before is None:
                return box
            share = (t - before[0]) / (taken - before[0])
            # Each value moves in a straight line: the result stays inside the frame because both boxes are inside.
            (x0, y0, w0, h0), (x1, y1, w1, h1) = before[1], box
            return (x0 + (x1 - x0) * share, y0 + (y1 - y0) * share, w0 + (w1 - w0) * share, h0 + (h1 - h0) * share)
        return None if before is None else before[1]

    def _photo_withheld(self, event: BenchEvent, proof_start: float) -> str | None:
        """Why the photo of the event may not leave the edge (a log code), or `None` when both proofs hold: both states
        seen without a break from before `event.t` up to the state reads that started at `proof_start`."""
        anonymized = self._anonymized_since.get(event.role)
        if anonymized is None or event.t < anonymized:
            return "anonymization_not_confirmed"
        clean = self._clean_since.get(event.role)
        if clean is None or event.t < clean:
            return "drawings_not_confirmed_off"
        if event.t > proof_start:
            return "event_after_the_proof"
        return None

    def _withhold(self, fid: str, reason: str) -> None:
        self.withheld[reason] = self.withheld.get(reason, 0) + 1
        self._log.warn("camera-lab photo withheld", findingId=fid, reason=reason, count=self.withheld[reason])

    def _queue_observations(self, now: float) -> None:
        for cam in self._cams.values():
            capped = cam.observer.capped
            messages = cam.observer.close_due(now)
            if not messages:
                continue
            if capped:
                self._log.warn("camera-lab observations capped", cameraId=cam.camera_id, dropped=capped)
            with self._lock:
                for data in messages:
                    self._queue.append((SourceEvent("obs", data, data["periodEnd"]), None))

    def _set_online(self, cam: _Camera, online: bool, reason: str) -> None:
        """The state of one camera. A change queues a `health` event of that camera only."""
        with self._lock:
            changed = cam.online is not online
            cam.online = online
            if not changed:
                return
            at = iso_now()
            data = {
                "component": "camera",
                "cameraId": cam.camera_id,
                "status": "ok" if online else "down",
                "reason": None if online else "video_loss",
                "observedAt": at,
            }
            self._queue.append((SourceEvent("health", data, at), None))
        if online:
            self._log.info("camera-lab camera online", cameraId=cam.camera_id)
        else:
            self._log.warn("camera-lab camera offline", cameraId=cam.camera_id, reason=reason)

    def _note_licence(self, licence: str) -> None:
        if licence != self._licence:
            self._licence = licence
            self._log.info("camera-lab licence state", state=licence)

    # ------------------------------------------------------------------ seen ids

    def _seen_path(self) -> Path:
        return self._dir / "seen.json"

    def _is_seen(self, event_id: str) -> bool:
        with self._lock:
            return event_id in self._seen or event_id in self._handed or any(e == event_id for _, e in self._queue)

    def _queue_seen(self, event_id: str) -> None:
        """An event that will never be sent: remembered at once, through the same path as a sent one."""
        with self._lock:
            self._handed.append(event_id)

    def _commit(self, ids: list[str]) -> None:
        """Save ids (lock held). Keeps the newest `MAX_SEEN`."""
        if not ids:
            return
        for event_id in ids:
            self._seen[event_id] = None
            self._seen.move_to_end(event_id)
        while len(self._seen) > MAX_SEEN:
            self._seen.popitem(last=False)
        try:
            write_atomic(self._seen_path(), json.dumps({"version": 1, "ids": list(self._seen)}).encode("utf-8"))
        except OSError as error:
            self._log.error("camera-lab seen ids not saved", error=type(error).__name__)

    def _load_seen(self) -> None:
        path = self._seen_path()
        if not path.exists():
            return
        try:
            raw = decode_json(read_own(path, MAX_SEEN_FILE_BYTES))
            if not isinstance(raw, dict) or raw.get("version") != 1 or not isinstance(raw.get("ids"), list):
                raise ValueError("unexpected content")
            ids = [item for item in raw["ids"] if isinstance(item, str) and event_id_of({"id": item}) == item]
        except (OSError, ValueError, RecursionError):
            self._log.warn("camera-lab seen ids unreadable: starting empty", file=path.name)
            return
        with self._lock:
            self._seen = OrderedDict((event_id, None) for event_id in ids[-MAX_SEEN:])

    # ------------------------------------------------------------------ episodes

    def _episodes_path(self, cam: _Camera) -> Path:
        return self._dir / cam.episodes_file

    def _load_episodes(self) -> None:
        """Resume the saved episodes of each camera: the ones that were closing or were not seen for `EXIT_SEC` are
        closed now."""
        for cam in self._cams.values():
            self._load_episodes_of(cam)

    def _load_episodes_of(self, cam: _Camera) -> None:
        path = self._episodes_path(cam)
        if not path.exists():
            return
        try:
            messages = cam.episodes.restore(decode_json(read_own(path, MAX_EPISODES_FILE_BYTES)), self._clock())
        except (OSError, ValueError, RecursionError):
            self._log.warn("camera-lab episodes unreadable: starting empty", file=path.name)
            cam.episodes = Episodes()
            return
        with self._lock:
            for message in messages:
                self._queue.append((SourceEvent("finding", message, message["closedAt"]), None))
        self._log.info(
            "camera-lab episodes restored", cameraId=cam.camera_id, open=len(cam.episodes), closed=len(messages)
        )

    def _save_episodes(self, now: float, *, force: bool = False) -> None:
        """Save the episodes of each camera when one opened or closed, and every `EPISODES_SAVE_SEC` while one is
        open."""
        for cam in self._cams.values():
            episodes = cam.episodes
            due = len(episodes) > 0 and now - cam.episodes_saved >= EPISODES_SAVE_SEC
            if not (force or episodes.changed or due):
                continue
            episodes.changed = False
            cam.episodes_saved = now
            try:
                payload = json.dumps(episodes.snapshot(), separators=(",", ":")).encode("utf-8")
                write_atomic(self._episodes_path(cam), payload)
            except OSError as error:
                self._log.error("camera-lab episodes not saved", error=type(error).__name__)
                episodes.changed = True

    # ------------------------------------------------------------------ cleared photos

    def _cleared_path(self) -> Path:
        return self._dir / "cleared.json"

    def _remember_cleared(self, fid: str, photo: ClearedPhoto) -> None:
        """Lock held. The photo of a finding that was sent with its thumbnail."""
        self._cleared[fid] = photo
        self._cleared.move_to_end(fid)
        while len(self._cleared) > MAX_SEEN:
            self._cleared.popitem(last=False)
        self._cleared_dirty = True

    def _save_cleared(self) -> None:
        with self._lock:
            if not self._cleared_dirty:
                return
            entries = [
                {"findingId": fid, "eventId": photo.event_id, "sha256": photo.sha256, "bytes": photo.size}
                for fid, photo in self._cleared.items()
            ]
            self._cleared_dirty = False
        try:
            write_atomic(self._cleared_path(), json.dumps({"version": 1, "entries": entries}).encode("utf-8"))
        except OSError as error:
            self._log.error("camera-lab cleared photos not saved", error=type(error).__name__)
            with self._lock:
                self._cleared_dirty = True

    def _load_cleared(self) -> None:
        path = self._cleared_path()
        if not path.exists():
            return
        try:
            raw = decode_json(read_own(path, MAX_CLEARED_FILE_BYTES))
            if not isinstance(raw, dict) or raw.get("version") != 1 or not isinstance(raw.get("entries"), list):
                raise ValueError("unexpected content")
            loaded = [self._cleared_entry(item) for item in raw["entries"]]
        except (OSError, ValueError, RecursionError):
            self._log.warn("camera-lab cleared photos unreadable: starting empty", file=path.name)
            return
        with self._lock:
            self._cleared = OrderedDict(loaded[-MAX_SEEN:])

    def _cleared_entry(self, item: object) -> tuple[str, ClearedPhoto]:
        """One entry of `cleared.json`, checked. Raises `ValueError`: a file with a bad entry is not trusted at all."""
        if not isinstance(item, dict):
            raise ValueError("entry")
        fid, event_id, digest, size = item.get("findingId"), item.get("eventId"), item.get("sha256"), item.get("bytes")
        if (
            not isinstance(fid, str)
            or UUID.search(fid) is None
            or not isinstance(event_id, str)
            or event_id_of({"id": event_id}) != event_id
            # The id of the finding is derived from the event id: a mismatch is a changed or foreign file.
            or finding_id(self._point.point_id, event_id) != fid
            or not isinstance(digest, str)
            or SHA256.fullmatch(digest) is None
            or isinstance(size, bool)
            or not isinstance(size, int)
            or not 1 <= size <= MAX_THUMBNAIL_BYTES
        ):
            raise ValueError("entry")
        return fid, ClearedPhoto(event_id, digest, size)

    def cleared_photo(self, fid: str) -> bytes | None:
        """The photo cleared for the finding, read again from the bench, or `None`.

        `None` when the finding was never cleared (its photo was withheld, or it had none), when the bench has no
        photo any more, or when the photo is not the cleared one (other SHA-256 or size). Raises `BenchError` when the
        bench does not answer (`unreachable`, `timeout`, `status`): the caller may ask again."""
        with self._lock:
            cleared = self._cleared.get(fid)
        if cleared is None:
            return None
        try:
            photo = self._bench.get_photo(cleared.event_id)
        except BenchError as error:
            if error.reason in ("unreachable", "timeout", "status"):
                raise
            self._log.warn("camera-lab cleared photo refused", findingId=fid, reason=error.reason)
            return None
        if photo is None:
            self._log.warn("camera-lab cleared photo gone", findingId=fid)
            return None
        if len(photo) != cleared.size or hashlib.sha256(photo).hexdigest() != cleared.sha256:
            self._log.warn("camera-lab cleared photo changed", findingId=fid)
            return None
        return photo
