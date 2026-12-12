"""Source `camera-lab`: reads the local HTTP API of the camera-lab bench (ADR 0033, stage 3).

`hss-edge` never imports camera-lab nor visionkit: it talks to the bench only over HTTP, on the loopback interface
(the bench has no authentication and listens on 127.0.0.1 only). The source only reads (GET): it never changes the
bench, so it never needs the `Origin` header of the bench writes.

Endpoints: `/api/status` (video state and resolution), `/api/anonimizacion` and `/api/health` (anonymization and
licence), `/api/observations` (people now), `/api/epp/eventos` (latest events, newest first) and
`/api/epp/eventos/{id}.jpg` (photo of one event).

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
  Otherwise the camera is offline and a `health` event (`down`, `video_loss`) reports it. A bench that does not answer
  is the same case: the edge never crash-loops.
- Fail closed on the photo, 2 conditions. A photo is fetched, stored and uploaded only if, without a break, since
  before the event time:
  1. anonymization was seen active for the camera of the event (rule above), and
  2. the drawings of the bench were seen off (`/api/status` `overlays` false). With the drawings on, the photo carries
     the boxes and the tracking number of each person (`#4 C- V-`). A missing or non-boolean value counts as on. Only
     the panorama reports it (`/api/status`): another camera never gets a photo.
  Order of a cycle: the event list first, then the 3 state reads. The start of a proof is taken after the last of the
  3 reads (conservative), and a bench that does not answer is a break. The photo of a listed event was taken when the
  bench recorded it, before the list read, so before `proof_start` (the start of the state reads of the same cycle):
  an event with `t > proof_start` is not confirmed. It goes without photo, with its own `capturedAt` (the cloud flags
  a capture time in the future as a clock skew and uses its receive time). Otherwise the finding goes without image
  and without evidence manifest, and a log code says why.
  Limit: the bench is sampled every `poll_sec`. A change that is undone between 2 samples (drawings on and off again)
  is not seen: camera-lab offers no counter of changes (ADR 0033, accepted risk).
- Box of a finding: the bench event has no box, only a tracking number. The source keeps the last `BOX_SAMPLES` boxes
  of each track with their bench time (`/api/observations` `timestamp`, the clock of the event `t`) and sends the box
  of the event time: between the boxes read before and after it, in proportion to the time, else the nearest one.
  The box then matches the photo, which the bench takes at the event time. Limit: a person who changes speed or
  direction between 2 reads gets an approximate box.
- Deduplication and restart: `findingId` is a UUID v5 of the event id. The ids of the events already handed to the
  agent are saved in `<data>/camera-lab/seen.json`. An id is saved at the next `poll()`, after the agent queued the
  event in its outbox: a crash in between sends the event again with the same `findingId` (the cloud answers
  `repeated`), never loses it. Events older than `MAX_EVENT_AGE_SEC` are not sent.
"""

from __future__ import annotations

import contextlib
import http.client
import json
import re
import socket
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from ..contract import iso_now
from ..contract.envelope import decode_json
from ..log import Logger
from ..mapping import (
    EVENT_TYPE_OF_KIND,
    MAX_PEOPLE,
    BenchDataError,
    BenchEvent,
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
from ..uploader import MAX_THUMBNAIL_BYTES, Uploader
from .base import CameraStatus, SourceEvent, SourceMetrics

BENCH_HOST = "127.0.0.1"
MAX_JSON_BYTES = 256 * 1024
MAX_EVENTS = 100
MAX_NEW_EVENTS_PER_CYCLE = 20
MAX_EVENT_AGE_SEC = 3600
MAX_SEEN = 2000
MAX_SEEN_FILE_BYTES = 64 * 1024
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
BENCH_ROLE = "panorama"


class BenchError(Exception):
    """The bench did not give a usable reply. `reason` is a short code: never the reply."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _code(value: object) -> str:
    return value if isinstance(value, str) and CODE.fullmatch(value) is not None else "other"


class BenchClient:
    """GET requests to the bench on 127.0.0.1. No proxy, no redirect, a deadline and a byte bound on every reply."""

    def __init__(self, port: int, timeout_sec: float = REQUEST_TIMEOUT_SEC) -> None:
        self._port = port
        self._timeout = timeout_sec

    def _get(self, path: str, limit: int) -> tuple[int, bytes]:
        deadline = time.monotonic() + self._timeout
        connection = http.client.HTTPConnection(BENCH_HOST, self._port, timeout=self._timeout)
        expired = threading.Event()

        def expire() -> None:
            # The total deadline: the socket timeout bounds one read only, and a bench that drips the status line or
            # the headers (or repeats `100 Continue`) would pass it. Shutting the socket down ends any read at once.
            expired.set()
            sock = connection.sock
            if sock is not None:
                with contextlib.suppress(OSError):
                    sock.shutdown(socket.SHUT_RDWR)

        timer = threading.Timer(self._timeout, expire)
        timer.daemon = True
        timer.start()
        try:
            connection.request("GET", path, headers={"Accept": "application/json, image/jpeg"})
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

    def get_json(self, path: str) -> object:
        status, body = self._get(path, MAX_JSON_BYTES)
        if status != 200:
            raise BenchError("status")
        try:
            return decode_json(body)
        except (ValueError, RecursionError) as error:
            raise BenchError("not_json") from error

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


def _licence(health: object) -> str:
    licence = health.get("licencia") if isinstance(health, Mapping) else None
    return _code(licence.get("estado")) if isinstance(licence, Mapping) else "other"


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
    ) -> None:
        self._background = background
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
        self._cameras = [camera["cameraId"] for camera in inventory["cameras"]]
        self._camera_id = self._point.camera_of_role.get(BENCH_ROLE)
        self._observer = Observer(
            self._point.point_id,
            [] if self._camera_id is None else observed_zones(inventory, self._camera_id),
            observation_period_sec,
            poll_sec,
        )
        self._lock = threading.Lock()
        self._queue: list[tuple[SourceEvent, str | None]] = []
        self._handed: list[str] = []
        self._seen: OrderedDict[str, None] = OrderedDict()
        self._online: bool | None = None
        self._offline_reason = "starting"
        self._licence: str | None = None
        self._frame: tuple[int, int] | None = None
        # Bench role -> time since anonymization is seen active without a break. A role is absent while it is not.
        self._anonymized_since: dict[str, float] = {}
        # Bench role -> time since the drawings are seen off without a break. Only the panorama can be present.
        self._clean_since: dict[str, float] = {}
        # Track number -> (boxes with their bench time, oldest first; time seen). In memory only; never sent and
        # never logged.
        self._boxes: dict[int, tuple[deque[tuple[float, Box]], float]] = {}
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.dropped = 0
        self.boxes_dropped = 0
        # Photos withheld, by reason (log codes). Counts only.
        self.withheld: dict[str, int] = {}

    # ------------------------------------------------------------------ Source protocol

    def start(self) -> None:
        self._load_seen()
        self._observer.start(self._clock())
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

    def cameras(self) -> list[CameraStatus]:
        with self._lock:
            online = self._online is True and self._monotonic() - self._last_cycle <= self._stale_sec
        return [CameraStatus(camera_id, online and camera_id == self._camera_id) for camera_id in self._cameras]

    def poll(self, now: str) -> list[SourceEvent]:
        with self._lock:
            # The events of the last call are in the outbox now: their ids may be saved.
            self._commit(self._handed)
            batch, self._queue = self._queue, []
            self._handed = [event_id for _, event_id in batch if event_id is not None]
        return [event for event, _ in batch]

    def metrics(self) -> SourceMetrics:
        return SourceMetrics()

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
        # The event list is read BEFORE the states: every listed event (and its photo, taken when the bench recorded
        # it) is older than the start of the state reads below. A photo needs `event.t <= proof_start`.
        events = self._event_list()
        proof_start = self._clock()
        try:
            status = self._bench.get_json("/api/status")
            anonymization = self._bench.get_json("/api/anonimizacion")
            health = self._bench.get_json("/api/health")
        except BenchError as error:
            now = self._clock()
            # A bench that does not answer may produce photos without anonymization or with drawings: confirm both
            # again from zero.
            self._anonymized_since.clear()
            self._clean_since.clear()
            self._set_online(False, f"bench_{error.reason}")
            self._observer.sample(now, None)
            self._queue_observations(now)
            return
        # The proof time is after the last answer: the states were seen at or before this time, never later.
        now = self._clock()
        if not isinstance(status, Mapping):
            status = {}
        self._note_licence(_licence(health))
        live = status.get("state") == "live"
        frame = _frame_of(status)
        if live and frame is not None:
            self._frame = frame
        self._update_proofs(status, anonymization, health, now)
        anonymized = BENCH_ROLE in self._anonymized_since
        if not live:
            self._set_online(False, f"video_{_code(status.get('state'))}")
        elif not anonymized:
            self._set_online(False, "anonymization_inactive")
        else:
            self._set_online(True, "")
        self._sample_people(now, live and anonymized)
        if events is not None:
            try:
                self._read_events(now, events, proof_start)
            except BenchError as error:
                self._log.warn("camera-lab events not read", reason=error.reason)
        self._queue_observations(now)

    def _event_list(self) -> object:
        try:
            return self._bench.get_json(f"/api/epp/eventos?limit={MAX_EVENTS}")
        except BenchError as error:
            self._log.warn("camera-lab events not read", reason=error.reason)
            return None

    def _update_proofs(self, status: Mapping[str, Any], anonymization: object, health: object, now: float) -> None:
        for role in self._point.camera_of_role:
            if _anonymized(anonymization, health, role):
                self._anonymized_since.setdefault(role, now)
            else:
                self._anonymized_since.pop(role, None)
        if _drawings_off(status):
            self._clean_since.setdefault(BENCH_ROLE, now)
        else:
            self._clean_since.pop(BENCH_ROLE, None)

    def _sample_people(self, now: float, usable: bool) -> None:
        if not usable:
            self._observer.sample(now, None)
            return
        try:
            people = parse_people(self._bench.get_json("/api/observations"))
        except (BenchError, BenchDataError):
            self._observer.sample(now, None)
            return
        # Monotonic time: a step back of the wall clock never keeps old boxes alive.
        seen_at = self._monotonic()
        for person in people:
            if person.track_id is None:
                continue
            # Pop and insert again: the dict keeps the tracks in the order they were last seen.
            samples = self._boxes.pop(person.track_id, (deque(maxlen=BOX_SAMPLES), 0.0))[0]
            # The bench time of the box (the clock of an event `t`). A bench without it: the time of this read.
            taken = now if person.timestamp is None else person.timestamp
            if not samples or taken > samples[-1][0]:
                samples.append((taken, person.bbox))
            elif taken == samples[-1][0]:
                samples[-1] = (taken, person.bbox)
            self._boxes[person.track_id] = (samples, seen_at)
        for track, (_, seen) in list(self._boxes.items()):
            if seen_at - seen > BOX_MEMORY_SEC:
                del self._boxes[track]
        # Hard bound: the oldest boxes go first (the dict keeps insertion order, refreshed above).
        excess = len(self._boxes) - MAX_BOXES
        if excess > 0:
            for track in list(self._boxes)[:excess]:
                del self._boxes[track]
            self.boxes_dropped += excess
            self._log.warn("camera-lab boxes capped", dropped=excess)
        self._observer.sample(now, people)

    def _read_events(self, now: float, raw: object, proof_start: float) -> None:
        if not isinstance(raw, list) or len(raw) > MAX_EVENTS:
            raise BenchError("bad_events")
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
            if self._frame is None:
                return  # no resolution seen yet: try again at the next cycle
            handled += 1
            self._handle_event(event, self._frame, proof_start)
        if malformed:
            self._log.warn("camera-lab events refused", count=malformed)

    def _handle_event(self, event: BenchEvent, frame: tuple[int, int], proof_start: float) -> None:
        fid = finding_id(self._point.point_id, event.event_id)
        box = None if event.track_id is None else self._box_at(event.track_id, event.t)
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
        finding = build_finding(event, self._point, frame, box, thumbnail)
        if finding is None:
            return
        with self._lock:
            self._queue.append((SourceEvent("finding", finding, finding["capturedAt"]), event.event_id))
            if thumbnail is not None:
                manifest = build_manifest(finding, thumbnail["sha256"], thumbnail["bytes"])
                self._queue.append((SourceEvent("evidence", manifest, iso_now()), None))

    def _box_at(self, track_id: int, t: float) -> Box | None:
        """The box of a track at the bench time `t` (the time of an event and of its photo): between the boxes read
        before and after `t`, in proportion to the time; else the box nearest in time. `None` for an unknown track."""
        entry = self._boxes.get(track_id)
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
        capped = self._observer.capped
        messages = self._observer.close_due(now)
        if not messages:
            return
        if capped:
            self._log.warn("camera-lab observations capped", dropped=capped)
        with self._lock:
            for data in messages:
                self._queue.append((SourceEvent("obs", data, data["periodEnd"]), None))

    def _set_online(self, online: bool, reason: str) -> None:
        with self._lock:
            changed = self._online is not online
            self._online = online
            if not changed:
                return
            if self._camera_id is not None:
                at = iso_now()
                data = {
                    "component": "camera",
                    "cameraId": self._camera_id,
                    "status": "ok" if online else "down",
                    "reason": None if online else "video_loss",
                    "observedAt": at,
                }
                self._queue.append((SourceEvent("health", data, at), None))
        if online:
            self._log.info("camera-lab camera online", cameraId=self._camera_id)
        else:
            self._log.warn("camera-lab camera offline", cameraId=self._camera_id, reason=reason)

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
