"""Source `api`: an external perception process pushes its data to the edge input API (`hss_edge/api`, draft v1).

`hss-edge` never imports the perception process: the process calls the local HTTP API (`api/openapi.json`). This
source is the backend of that API. It checks what the schemas cannot express, maps the data to the edge contract
(`api/mapping.py`) and hands the messages to the agent through `poll()`. The agent, the envelope, the outbox and the
MQTT link are the same as for every source.

Rules:
- Untrusted input: the server bounds and validates every request (`api/server.py`). This module checks the ids
  against the inventory, the times against the edge clock and the boxes against the frame. A request with one bad
  item is refused as a whole: nothing is applied.
- Threads: the HTTP threads and the agent thread share the state under one lock. `poll()` only takes what the HTTP
  threads queued, closes the periods that are due and looks for cameras that went silent.
- Events and findings: `findingId` is a UUID v5 of the point and the sender's `eventId`. The finding leaves at once,
  with the descriptor of the photo the event announces (the contract sends the descriptor first and the manifest
  later). The photo arrives afterwards (`PUT .../thumbnail`): when it matches the announced SHA-256 and size, it
  enters the upload queue and the evidence manifest leaves. The cloud accepts that order: it creates the finding,
  registers the manifest of a known finding and answers 404 to the upload until the manifest arrives (the uploader
  retries). Without an uploader the descriptor is `null`: the edge never announces a file it cannot send.
- Deduplication and restart: the events are kept in memory and in `<data>/api/events.json` (the newest
  `MAX_EVENTS`). A record is saved at the next `poll()`, after the agent queued its message in the outbox, as the
  source `camera-lab` does: a saved record never names a message that was lost. Limit: a crash in the 0.5 s between
  the reply `accepted` and that `poll()` loses the message; the sender may send the event again after the restart.
  A photo that reached the upload queue without its manifest gets the manifest again at the next start.
- Fail closed on the photo (`apps/edge/AGENTS.md` 4.14): a photo is read, stored and uploaded only if the reports
  of the camera of the event say `anonymization: active` without a break from before the capture time of the event
  until the photo arrives. A break is a report that does not say `active`, more than `CAMERA_STALE_SEC` without a
  report, a step of the wall clock, or a restart of `hss-edge`. Each run of `active` reports without a break is a
  streak with its own number. The edge fixes the time of the capture when it first accepts the event
  (`EventRecord.captured_mono`), and it takes the proof when it accepts the event that announces the photo
  (`EventRecord.proof`, the number of the streak that covers the capture). The photo enters only while that same
  streak goes on: an `active` report that comes after the event, or after a break, does not open the door. The
  check runs before the photo is read from the socket and again before it is stored. A report that does not say
  `active` always counts, also inside a request that is refused.
  The event itself is always accepted: the finding matters without its photo. When the proof is missing, the
  finding leaves with the descriptor `null`, so the cloud does not wait for a file that will never come, and the
  photo gets 409 `anonymization_not_active`. Limit: when the proof breaks after the finding left with its
  descriptor (a break or a restart between the event and its photo), the cloud keeps an announced file that never
  arrives. The capture time comes from the wall clock of the sender, on the same device. A capture time more than
  `PROOF_FUTURE_SEC` after the clock of the edge never gets a proof, also when its photo is announced later, at the
  close. A step of the wall clock of more than `CLOCK_STEP_SEC` between 2 requests breaks every streak: after a
  step the age of a capture is unknown. Not covered: several smaller steps in a row.
  The age of a report comes from its `observedAt`, not from its arrival: a report that waited in a retry queue of
  the sender does not count as fresh. Not covered: a report whose form is refused (422 of the schema) breaks no
  proof, and a sender that sends an old `active` report after a newer `inactive` one opens the door until that old
  report is `CAMERA_STALE_SEC` old. Both stay inside the `CAMERA_STALE_SEC` that the rule already tolerates.
- Cameras: online only with a report that says so and is at most `CAMERA_STALE_SEC` old. Every change gives a
  `health` message. A sender that goes silent gives `down` with `video_loss`.
- Observations: one `Observer` per camera that owns a PPE zone (a zone belongs to the first camera it lists: 2
  cameras never report the same zone and period). A frame is one sample, at its capture time. A period closes at the
  first frame after its end, or `CLOSE_GRACE_SEC` after its end when the frames stopped. A period with more than
  `MAX_FRAME_GAP_SEC` without a frame gets `dataGap`.
- PRIVACY: the `track` of a person lives only in the observer and in the movement aggregator, for the current
  period. No message, log line, file or reply of this module carries it.
- Limits (`apps/edge/AGENTS.md` 4.19): the queue to the agent (`MAX_QUEUE`), the event records (`MAX_EVENTS`), the
  frames per camera and second (`MAX_FRAMES_PER_SEC`), the camera reports (one per camera of the inventory) and the
  movement cells (`api/movement.py`). Over a limit the request gets 429, or the message is dropped with a count.
- Limits on what reaches the outbox of the agent, which never drops a finding: new events of a camera
  (`MAX_NEW_EVENTS_PER_SEC`, burst `EVENT_BURST`; a `closed` update and a repeat are free), new events while the
  outbox holds `MAX_OUTBOX_BACKLOG` findings or more (`backlog`, given by the caller), `closed` updates too from
  `MAX_CLOSE_BACKLOG` findings, and state changes of a camera
  (one every `CAMERA_CHANGE_SEC`, burst `CAMERA_CHANGE_BURST`; each change is a `health` message and log lines).
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import threading
import time
from collections import Counter, OrderedDict
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from .. import __version__
from ..api import API_VERSION, ApiError, ApiServer, Issue
from ..api.mapping import box_inside, build_finding, build_health, epoch_of, finding_id, health_status, people_of
from ..api.movement import ClosedPeriod, MovementAggregator, MovementPerson
from ..api.schema import MAX_ISSUES, enum_values
from ..contract import data_check, iso_now
from ..contract.envelope import decode_json, is_iso_time
from ..log import Logger
from ..mapping import Person, build_manifest
from ..observer import Observer, observed_zones
from ..storage import private_dir, read_own, write_atomic
from ..uploader import SHA256, Uploader
from .base import CameraStatus, SourceEvent, SourceMetrics

SOFTWARE_VERSION = f"hss-edge/{__version__}"
MAX_EVENT_AGE_SEC = 3600.0
MAX_REPORT_AGE_SEC = 3600.0
MAX_FRAME_AGE_SEC = 60.0
MAX_FUTURE_SEC = 300.0
MAX_EVENTS = 2000
MAX_EVENTS_FILE_BYTES = 1024 * 1024
MAX_QUEUE = 1000
# Room over `MAX_QUEUE` for the messages the source itself makes (observations, health).
QUEUE_MARGIN = 200
CAMERA_STALE_SEC = 30.0
METRICS_STALE_SEC = 60.0
MAX_FRAMES_PER_SEC = 10.0
# Frames a camera may send at once after a pause: 2 s of frames.
FRAME_BURST = 2 * MAX_FRAMES_PER_SEC
MAX_FRAME_GAP_SEC = 10.0
# New events of one camera: sustained rate and burst. A full request of new events of one camera passes.
MAX_NEW_EVENTS_PER_SEC = 1.0
EVENT_BURST = 20.0
# State changes of one camera (health status, health reason or anonymization): one every 5 s, and a burst.
CAMERA_CHANGE_SEC = 5.0
CAMERA_CHANGE_BURST = 10.0
# New events are refused while the outbox of the agent holds this many findings. Under the bound of the outbox
# (`outbox.DEFAULT_MAX_ITEMS`), which a finding passes without being dropped.
MAX_OUTBOX_BACKLOG = 4000
# `closed` updates of known events pass a little longer, so the sender can close what is open. They stop here: the
# rest of the bound of the outbox stays free for the other classes (evidence manifests, health, observations).
MAX_CLOSE_BACKLOG = 4500
# A capture time this far after the clock of the edge gets no proof of anonymization.
PROOF_FUTURE_SEC = 2.0
# A change this large of the wall clock against the monotonic clock, between 2 requests, breaks every proof.
CLOCK_STEP_SEC = 2.0
BACKLOG_RETRY_SEC = 5
MAX_RETRY_AFTER_SEC = 60
# A period without frames closes this long after its end: no frame the API still accepts can belong to it.
CLOSE_GRACE_SEC = MAX_FRAME_AGE_SEC + 5.0
EVENT_ID = re.compile(r"[A-Za-z0-9_-]{1,64}", re.ASCII)
RETRY = {"Retry-After": "1"}


@dataclass(frozen=True)
class EventRecord:
    """What the edge remembers of an event of the sender: enough to refuse a repeat, to accept its `closed` update
    and to accept its photo."""

    status: str
    event_type: str
    camera_id: str
    captured_at: str
    # SHA-256 and size of the announced photo.
    thumbnail: tuple[str, int] | None = None
    # The photo is in the upload queue (or was uploaded) and its manifest was queued.
    photo: bool = False
    # Monotonic time of the capture, taken once, when the event is first accepted. `None` when the capture time was
    # more than `PROOF_FUTURE_SEC` ahead of the clock of the edge, and after a restart. Memory only.
    captured_mono: float | None = field(default=None, compare=False)
    # Number of the streak of `active` reports that covers the capture (taken once, when the event that announces
    # the photo is accepted). `None`: the photo is never accepted. Memory only: after a restart every record has
    # `None`.
    proof: int | None = field(default=None, compare=False)


Snapshot = tuple[str, EventRecord]


@dataclass
class _Report:
    online: bool
    anonymized: bool
    # Monotonic time of the observation (`observedAt`), not of the arrival.
    received: float
    # Monotonic time since the reports say `active` without a break. `None` when the last one does not.
    anonymized_since: float | None = None
    # Number of that streak. Every streak of every camera has its own number, so a proof never fits a later streak.
    streak: int = 0


@dataclass
class _Bucket:
    """A token bucket: `rate` tokens per second, `burst` tokens at most. It starts full."""

    rate: float
    burst: float
    refilled: float
    tokens: float = -1.0

    def __post_init__(self) -> None:
        self.tokens = self.burst

    def refill(self, mono: float) -> None:
        # Requests read the clock before they take the lock: an older time must not move `refilled` back, or the
        # next request would get the same seconds twice.
        if mono > self.refilled:
            self.tokens = min(self.burst, self.tokens + (mono - self.refilled) * self.rate)
            self.refilled = mono

    def retry_after(self, count: float) -> dict[str, str]:
        """The `Retry-After` header for a request that needs `count` tokens."""
        wait = math.ceil((count - self.tokens) / self.rate)
        return {"Retry-After": str(min(max(wait, 1), MAX_RETRY_AFTER_SEC))}


@dataclass
class _Feed:
    observer: Observer | None
    frames: _Bucket
    events: _Bucket
    changes: _Bucket
    last_frame: float | None = None


@dataclass(frozen=True)
class _Metrics:
    inference_fps: float | None
    edge_temp_c: float | None
    received: float


class ApiSource:
    def __init__(
        self,
        *,
        inventory: Mapping[str, Any],
        data_dir: Path,
        log: Logger,
        uploader: Uploader | None,
        token: str,
        listen: tuple[str, int] | None = ("127.0.0.1", 8780),
        observation_period_sec: int = 300,
        movement_cell_m: float = 1.0,
        clock: Callable[[], float] = time.time,
        monotonic: Callable[[], float] = time.monotonic,
        background: bool = True,
        backlog: Callable[[], int] | None = None,
    ) -> None:
        self._point_id: str = inventory["pointId"]
        self._model_version: str = inventory["modelVersion"]
        self._camera_ids: list[str] = [camera["cameraId"] for camera in inventory["cameras"]]
        self._zone_ids = frozenset(zone["zoneId"] for zone in inventory["zones"])
        self._event_types = frozenset(enum_values("EventType"))
        self._point = self._point_reply(inventory)
        self._dir = private_dir(data_dir / "api")
        self._log = log
        self._uploader = uploader
        self._period = observation_period_sec
        self._cell_m = movement_cell_m
        self._clock = clock
        self._monotonic = monotonic
        self._background = background
        # Messages that wait in the outbox of the agent. `None`: the source does not look at the outbox.
        self._backlog = backlog
        self._lock = threading.Lock()
        # One photo at a time goes to the upload queue (a file write), outside the main lock.
        self._photo_lock = threading.Lock()
        self._queue: list[tuple[SourceEvent, Snapshot | None]] = []
        self._handed: list[Snapshot] = []
        # Event id -> record. `_events` is what the API answers from; `_saved` is what the file holds.
        self._events: OrderedDict[str, EventRecord] = OrderedDict()
        self._saved: OrderedDict[str, EventRecord] = OrderedDict()
        self._reports: dict[str, _Report] = {}
        self._streaks = 0
        # Wall clock minus monotonic clock at the last request that looked (`_check_clock`).
        self._clock_offset: float | None = None
        # Camera -> last `health` status and reason handed to the agent.
        self._emitted: dict[str, tuple[str, str | None]] = {}
        self._feeds: dict[str, _Feed] = {}
        owned: set[str] = set()
        start = monotonic()
        for camera_id in self._camera_ids:
            # A zone belongs to the first camera that lists it: the cloud keeps one message per zone and period.
            zones = [zone for zone in observed_zones(inventory, camera_id) if zone.zone_id not in owned]
            owned.update(zone.zone_id for zone in zones)
            # `sample_sec` equal to the period: the observer does not judge the coverage by a sample count (the
            # frame rate of the sender is not known). The gaps come from the frame times (`_feed_frame`).
            observer = Observer(self._point_id, zones, self._period, float(self._period)) if zones else None
            self._feeds[camera_id] = _Feed(
                observer,
                frames=_Bucket(MAX_FRAMES_PER_SEC, FRAME_BURST, start),
                events=_Bucket(MAX_NEW_EVENTS_PER_SEC, EVENT_BURST, start),
                changes=_Bucket(1.0 / CAMERA_CHANGE_SEC, CAMERA_CHANGE_BURST, start),
            )
        self._movement = MovementAggregator(self._camera_ids, self._period, movement_cell_m)
        self._metrics: _Metrics | None = None
        self._started = start
        self._stopped = False
        # Messages of the source dropped because the queue was full. A count only.
        self.dropped = 0
        self._server = None if listen is None else ApiServer(listen, token, self, log)

    @property
    def port(self) -> int | None:
        """The port the API listens on (a test asks the system for a free one)."""
        return None if self._server is None else self._server.port

    # ------------------------------------------------------------------ Source protocol

    def start(self) -> None:
        self._load_events()
        now = self._clock()
        with self._lock:
            self._started = self._monotonic()
            self._stopped = False
            for feed in self._feeds.values():
                if feed.observer is not None:
                    feed.observer.start(now)
            self._recover_manifests()
        if self._background and self._uploader is not None:
            self._uploader.start()
        if self._server is not None:
            self._server.start()

    def stop(self) -> None:
        with self._lock:
            self._stopped = True
        if self._server is not None:
            self._server.stop()
        if self._uploader is not None:
            self._uploader.stop()
        with self._lock:
            self._commit(self._handed)
            self._handed = []

    def cameras(self) -> list[CameraStatus]:
        mono = self._monotonic()
        with self._lock:
            return [CameraStatus(camera_id, self._online(camera_id, mono)) for camera_id in self._camera_ids]

    def poll(self, now: str) -> list[SourceEvent]:
        wall, mono = self._clock(), self._monotonic()
        with self._lock:
            # The messages of the last call are in the outbox now: their event records may be saved.
            self._commit(self._handed)
            batch, self._queue = self._queue, []
            self._handed = [snapshot for _, snapshot in batch if snapshot is not None]
            events = [event for event, _ in batch]
            events += self._silent_cameras(now, mono)
            for feed in self._feeds.values():
                events += self._close_feed(feed, wall - CLOSE_GRACE_SEC)
            for closed in self._movement.close_due(wall - CLOSE_GRACE_SEC):
                self._log_movement(closed)
        return events

    def metrics(self) -> SourceMetrics:
        mono = self._monotonic()
        with self._lock:
            metrics = self._metrics
        if metrics is None or mono - metrics.received > METRICS_STALE_SEC:
            return SourceMetrics()
        return SourceMetrics(inference_fps=metrics.inference_fps, edge_temp_c=metrics.edge_temp_c)

    # ------------------------------------------------------------------ API backend: reads

    def get_status(self) -> dict[str, Any]:
        mono = self._monotonic()
        with self._lock:
            cameras = [
                {
                    "cameraId": camera_id,
                    "online": self._online(camera_id, mono),
                    "anonymization": self._anonymization(camera_id, mono),
                }
                for camera_id in self._camera_ids
            ]
            pending = len(self._queue)
        return {
            "apiVersion": API_VERSION,
            "pointId": self._point_id,
            "softwareVersion": SOFTWARE_VERSION,
            "observationPeriodSec": self._period,
            "movementCellM": self._cell_m,
            "uploadConfigured": self._uploader is not None,
            "cameras": cameras,
            "pending": {"events": pending, "uploads": 0 if self._uploader is None else self._uploader.pending},
        }

    def get_point(self) -> dict[str, Any]:
        return self._point

    def get_movement(self, camera_id: str | None) -> dict[str, Any]:
        if camera_id is not None and camera_id not in self._feeds:
            raise ApiError(422, "unknown_camera", [Issue("/cameraId", "unknown_camera")])
        # The lock is held only while the cells are copied. The reply is built outside it.
        with self._lock:
            capture = self._movement.capture(camera_id)
        return self._movement.render(capture)

    @staticmethod
    def _point_reply(inventory: Mapping[str, Any]) -> dict[str, Any]:
        camera_keys = ("cameraId", "role", "position", "panDeg", "tiltDeg", "hfovDeg")
        zone_keys = ("zoneId", "kind", "name", "polygon", "cameraIds", "activeEventTypeIds")
        return {
            "pointId": inventory["pointId"],
            "cameras": [{key: camera[key] for key in camera_keys} for camera in inventory["cameras"]],
            "zones": [{key: zone[key] for key in zone_keys} for zone in inventory["zones"]],
            "eventTypes": enum_values("EventType"),
            "conditions": enum_values("Condition"),
            "healthReasons": enum_values("CameraReason"),
        }

    # ------------------------------------------------------------------ API backend: events and photos

    def post_events(self, body: Mapping[str, Any]) -> dict[str, Any]:
        now, mono = self._clock(), self._monotonic()
        backlog = 0 if self._backlog is None else self._backlog()
        events: list[Mapping[str, Any]] = body["events"]
        checked = [self._event_issues(f"/events/{index}", event, now) for index, event in enumerate(events)]
        issues = [issue for found in checked for issue in found]
        with self._lock:
            self._check_running()
            self._check_clock(now, mono)
            staged: dict[str, EventRecord] = {}
            out: list[tuple[SourceEvent, Snapshot | None]] = []
            results: list[dict[str, str]] = []
            new: Counter[str] = Counter()
            for index, event in enumerate(events):
                if checked[index]:
                    continue
                event_id: str = event["eventId"]
                known = staged.get(event_id, self._events.get(event_id))
                result, record, problems = self._stage_event(f"/events/{index}", event, known, now, mono)
                issues += problems
                results.append(
                    {"eventId": event_id, "result": result, "findingId": finding_id(self._point_id, event_id)}
                )
                if record is None:
                    continue
                # The finding announces a photo only if the edge can still accept it and send it.
                announced = self._uploader is not None and (record.photo or record.proof is not None)
                descriptor = record.thumbnail if announced else None
                finding = build_finding(
                    event, point_id=self._point_id, model_version=self._model_version, thumbnail=descriptor
                )
                refused = data_check("finding", finding)
                if refused:
                    # The schema of the API is stricter than the contract: this is a defect of the map.
                    self._log.error("api event refused by the contract", issues="; ".join(refused[:5]))
                    issues.append(Issue(f"/events/{index}", "contract_refused"))
                    continue
                staged[event_id] = record
                out.append((SourceEvent("finding", finding, finding["capturedAt"]), (event_id, record)))
                if result == "accepted":
                    new[record.camera_id] += 1
            if issues:
                raise ApiError(422, issues[0].code, issues[:MAX_ISSUES])
            if len(self._queue) + len(out) > MAX_QUEUE:
                raise ApiError(429, "queue_full", headers=RETRY)
            pending = backlog + len(self._queue) + len(out)
            if (new and pending > MAX_OUTBOX_BACKLOG) or (out and pending > MAX_CLOSE_BACKLOG):
                # The link is down or slow: no new finding until the outbox drains. Updates of known events pass
                # a little longer, then they wait too.
                raise ApiError(429, "queue_full", headers={"Retry-After": str(BACKLOG_RETRY_SEC)})
            self._take({camera_id: (self._feeds[camera_id].events, count) for camera_id, count in new.items()}, mono)
            for event_id, record in staged.items():
                self._remember(event_id, record)
            self._queue += out
        counts = Counter(result["result"] for result in results)
        if out:
            self._log.info(
                "api events", accepted=counts["accepted"], closed=counts["closed"], duplicates=counts["duplicate"]
            )
        return {"results": results}

    def _event_issues(self, base: str, event: Mapping[str, Any], now: float) -> list[Issue]:
        """The checks that need no state: ids of the inventory, boxes inside the frame and the order of the times."""
        issues: list[Issue] = []
        if event["cameraId"] not in self._feeds:
            issues.append(Issue(f"{base}/cameraId", "unknown_camera"))
        if event["zoneId"] is not None and event["zoneId"] not in self._zone_ids:
            issues.append(Issue(f"{base}/zoneId", "unknown_zone"))
        issues += [
            Issue(f"{base}/boxes/{position}/bbox", "box_outside_frame")
            for position, box in enumerate(event["boxes"])
            if not box_inside(box["bbox"], event["frame"])
        ]
        captured = epoch_of(event["capturedAt"])
        if captured is None or captured > now + MAX_FUTURE_SEC:
            issues.append(Issue(f"{base}/capturedAt", "time_out_of_range"))
        elif event["status"] == "closed":
            closed = epoch_of(event["closedAt"])
            if closed is None or closed > now + MAX_FUTURE_SEC:
                issues.append(Issue(f"{base}/closedAt", "time_out_of_range"))
            elif closed < captured:
                issues.append(Issue(f"{base}/closedAt", "closed_before_captured"))
        return issues

    def _stage_event(
        self, base: str, event: Mapping[str, Any], known: EventRecord | None, now: float, mono: float
    ) -> tuple[str, EventRecord | None, list[Issue]]:
        """The result of one event against what the edge remembers (lock held): the result word, the new record (or
        `None` when nothing leaves) and the issues."""
        declared = event.get("thumbnail")
        thumbnail = None if declared is None else (str(declared["sha256"]), int(declared["bytes"]))
        if known is None:
            captured = epoch_of(event["capturedAt"])
            if captured is not None and captured < now - MAX_EVENT_AGE_SEC:
                return "accepted", None, [Issue(f"{base}/capturedAt", "time_out_of_range")]
            at = self._captured_mono(captured, now, mono)
            proof = None if thumbnail is None else self._proof(event["cameraId"], at, mono)
            record = EventRecord(
                event["status"],
                event["eventType"],
                event["cameraId"],
                event["capturedAt"],
                thumbnail,
                captured_mono=at,
                proof=proof,
            )
            return "accepted", record, []
        if known.status == "closed" or event["status"] == "open":
            return "duplicate", None, []
        # The `closed` update of an open event. It must be the same event.
        for key, value in (("eventType", known.event_type), ("cameraId", known.camera_id)):
            if event[key] != value:
                raise ApiError(409, "event_conflict", [Issue(f"{base}/{key}", "event_conflict")])
        if known.thumbnail is not None and thumbnail is not None and thumbnail != known.thumbnail:
            raise ApiError(409, "event_conflict", [Issue(f"{base}/thumbnail", "event_conflict")])
        if known.thumbnail is None and thumbnail is not None:
            # The photo is announced now, for an event that started at the first capture time. That time was fixed
            # when the event was first accepted: a capture time that was ahead of the clock then gets no proof now.
            proof = self._proof(known.camera_id, known.captured_mono, mono)
            return "closed", replace(known, status="closed", thumbnail=thumbnail, proof=proof), []
        return "closed", replace(known, status="closed"), []

    @staticmethod
    def _captured_mono(captured: float | None, now: float, mono: float) -> float | None:
        """The monotonic time of a capture. A capture time a little after `now` counts as `now`; one further ahead
        gives `None` (the true age of the capture is unknown)."""
        if captured is None or captured > now + PROOF_FUTURE_SEC:
            return None
        return mono - max(0.0, now - captured)

    def _proof(self, camera_id: str, captured_mono: float | None, mono: float) -> int | None:
        """The number of the streak of `active` reports of the camera, if it goes on and started before the capture
        (lock held). `None` otherwise."""
        report = self._report(camera_id, mono)
        if report is None or report.anonymized_since is None or captured_mono is None:
            return None
        return report.streak if report.anonymized_since <= captured_mono else None

    def _check_clock(self, now: float, mono: float) -> None:
        """Break every proof after a step of the wall clock (lock held): the age of a capture is unknown then, and
        a step back makes an old capture look new."""
        offset = now - mono
        before, self._clock_offset = self._clock_offset, offset
        if before is None or abs(offset - before) <= CLOCK_STEP_SEC:
            return
        for report in self._reports.values():
            report.anonymized_since = None
        self._log.warn("api clock step", stepSec=round(offset - before, 1))

    def check_thumbnail(self, event_id: str, size: int) -> dict[str, Any] | None:
        with self._lock:
            record = self._photo_checks(event_id, size)
        return self._photo_reply(event_id, "duplicate") if record.photo else None

    def put_thumbnail(self, event_id: str, content: bytes) -> dict[str, Any]:
        digest = hashlib.sha256(content).hexdigest()
        fid = finding_id(self._point_id, event_id)
        with self._photo_lock:
            with self._lock:
                # Again, with the photo in memory: the state may have changed while the photo arrived.
                record = self._photo_checks(event_id, len(content))
                if record.photo:
                    return self._photo_reply(event_id, "duplicate")
                if record.thumbnail is None or digest != record.thumbnail[0]:
                    raise ApiError(422, "hash_mismatch", [Issue("/sha256", "hash_mismatch")])
                if len(self._queue) >= MAX_QUEUE:
                    raise ApiError(429, "queue_full", headers=RETRY)
                uploader = self._uploader
            if uploader is None:
                raise ApiError(503, "upload_not_configured")
            try:
                stored = uploader.enqueue(fid, content)
            except OSError as error:
                self._log.error("api photo not stored", findingId=fid, error=type(error).__name__)
                raise ApiError(503, "storage_error") from error
            if stored is None:
                raise ApiError(429, "upload_queue_full", headers=RETRY)
            with self._lock:
                # The event may have closed meanwhile: mark the newest record.
                record = replace(self._events.get(event_id, record), photo=True)
                self._remember(event_id, record)
                self._queue.append((self._manifest(fid, record, stored), (event_id, record)))
        self._log.info("api photo queued", findingId=fid)
        return self._photo_reply(event_id, "accepted")

    def _photo_checks(self, event_id: str, size: int) -> EventRecord:
        """May the photo of this event enter (lock held)? Raises `ApiError` when it may not."""
        self._check_running()
        record = self._events.get(event_id)
        if record is None:
            raise ApiError(404, "event_not_found")
        if record.thumbnail is None:
            raise ApiError(409, "thumbnail_not_declared")
        if self._uploader is None:
            raise ApiError(503, "upload_not_configured")
        if size != record.thumbnail[1]:
            raise ApiError(422, "hash_mismatch", [Issue("/bytes", "hash_mismatch")])
        # Fail closed: a new photo needs the anonymization active, without a break, since before its event. The
        # streak that gave the proof must still go on: a newer streak never fits, whatever its start time says.
        if not record.photo:
            report = self._report(record.camera_id, self._monotonic())
            if (
                record.proof is None
                or report is None
                or report.anonymized_since is None
                or report.streak != record.proof
            ):
                raise ApiError(409, "anonymization_not_active")
        return record

    def _photo_reply(self, event_id: str, result: str) -> dict[str, Any]:
        return {"eventId": event_id, "result": result, "findingId": finding_id(self._point_id, event_id)}

    def _manifest(self, fid: str, record: EventRecord, stored: tuple[str, int]) -> SourceEvent:
        finding = {
            "findingId": fid,
            "pointId": self._point_id,
            "cameraId": record.camera_id,
            "capturedAt": record.captured_at,
        }
        return SourceEvent("evidence", build_manifest(finding, stored[0], stored[1]), iso_now())

    def _recover_manifests(self) -> None:
        """A photo that reached the upload queue before a crash, without its manifest in the outbox (lock held)."""
        if self._uploader is None:
            return
        for event_id, record in list(self._saved.items()):
            if record.thumbnail is None or record.photo:
                continue
            fid = finding_id(self._point_id, event_id)
            if self._uploader.queued(fid) != record.thumbnail:
                continue
            marked = replace(record, photo=True)
            self._remember(event_id, marked)
            self._queue.append((self._manifest(fid, marked, record.thumbnail), (event_id, marked)))
            self._log.info("api photo manifest sent again", findingId=fid)

    # ------------------------------------------------------------------ API backend: cameras, frames and metrics

    def post_cameras(self, body: Mapping[str, Any]) -> dict[str, Any]:
        now, mono = self._clock(), self._monotonic()
        reports: list[Mapping[str, Any]] = body["cameras"]
        issues: list[Issue] = []
        seen: set[str] = set()
        for index, report in enumerate(reports):
            base = f"/cameras/{index}"
            camera_id: str = report["cameraId"]
            if camera_id not in self._feeds:
                issues.append(Issue(f"{base}/cameraId", "unknown_camera"))
            elif camera_id in seen:
                issues.append(Issue(f"{base}/cameraId", "duplicate_camera"))
            seen.add(camera_id)
            issues += self._time_issues(f"{base}/observedAt", report["observedAt"], now, MAX_REPORT_AGE_SEC)
        changes: list[tuple[str, str, str | None]] = []
        with self._lock:
            self._check_running()
            self._check_clock(now, mono)
            # Fail closed, before any refusal: a report that does not say `active` breaks the proof of its camera
            # even if this request is refused.
            flipped = self._break_proofs(reports)
            if issues:
                raise ApiError(422, issues[0].code, issues[:MAX_ISSUES])
            out: list[tuple[SourceEvent, Snapshot | None]] = []
            for report in reports:
                status, reason = health_status(report["online"], report["reason"])
                if self._emitted.get(report["cameraId"]) != (status, reason):
                    data = build_health(report["cameraId"], status, reason, report["observedAt"])
                    out.append((SourceEvent("health", data, report["observedAt"]), None))
                    changes.append((report["cameraId"], status, reason))
            if len(self._queue) + len(out) > MAX_QUEUE:
                raise ApiError(429, "queue_full", headers=RETRY)
            # A camera that changes its state too often (a defect of the sender) is refused: each change is a
            # `health` message in the outbox and log lines.
            changed = flipped | {camera_id for camera_id, _, _ in changes}
            self._take({camera_id: (self._feeds[camera_id].changes, 1) for camera_id in changed}, mono)
            for report in reports:
                self._keep_report(report, now, mono)
            for camera_id, status, reason in changes:
                self._emitted[camera_id] = (status, reason)
            self._queue += out
        for camera_id, status, reason in changes:
            self._log.info("api camera state", cameraId=camera_id, status=status, reason=reason)
        return {"accepted": len(reports)}

    def _break_proofs(self, reports: list[Mapping[str, Any]]) -> set[str]:
        """Apply the part of the reports that closes the door of the photo (lock held). Returns the cameras whose
        anonymization state differs from their last report: each one is a state change."""
        flipped: set[str] = set()
        for report in reports:
            camera_id = report["cameraId"]
            if camera_id not in self._feeds:
                continue
            before = self._reports.get(camera_id)
            anonymized = report["anonymization"] == "active"
            if before is None or before.anonymized != anonymized:
                flipped.add(camera_id)
            if before is not None and before.anonymized and not anonymized:
                before.anonymized, before.anonymized_since = False, None
                self._log.info("api camera anonymization", cameraId=camera_id, active=False)
        return flipped

    def _keep_report(self, report: Mapping[str, Any], now: float, mono: float) -> None:
        """Keep the report of a camera (lock held). The report is as old as its `observedAt` says: one that waited
        in the sender is not fresh because it arrived now."""
        camera_id = report["cameraId"]
        observed = epoch_of(report["observedAt"])
        age = CAMERA_STALE_SEC + 1 if observed is None else max(0.0, now - observed)
        anonymized = report["anonymization"] == "active"
        before = self._reports.get(camera_id)
        since: float | None = None
        streak = 0
        if anonymized:
            # The streak goes on only from a report that said `active` and is not too old. Otherwise a new streak,
            # with a new number, starts now.
            if (
                before is not None
                and before.anonymized_since is not None
                and mono - before.received <= CAMERA_STALE_SEC
            ):
                since, streak = before.anonymized_since, before.streak
            else:
                self._streaks += 1
                since, streak = mono, self._streaks
        if before is None or before.anonymized != anonymized:
            self._log.info("api camera anonymization", cameraId=camera_id, active=anonymized)
        self._reports[camera_id] = _Report(bool(report["online"]), anonymized, mono - age, since, streak)

    @staticmethod
    def _take(needed: Mapping[str, tuple[_Bucket, float]], mono: float) -> None:
        """Take the tokens of every bucket, or none: over a limit the request gets 429 `rate_limited`."""
        for bucket, count in needed.values():
            bucket.refill(mono)
            if bucket.tokens < count:
                raise ApiError(429, "rate_limited", headers=bucket.retry_after(count))
        for bucket, count in needed.values():
            bucket.tokens -= count

    def post_frames(self, body: Mapping[str, Any]) -> dict[str, Any]:
        now, mono = self._clock(), self._monotonic()
        issues: list[Issue] = []
        frames: list[tuple[float, str, list[Person], list[MovementPerson]]] = []
        for index, frame in enumerate(body["frames"]):
            base = f"/frames/{index}"
            found = len(issues)
            if frame["cameraId"] not in self._feeds:
                issues.append(Issue(f"{base}/cameraId", "unknown_camera"))
            issues += self._time_issues(f"{base}/capturedAt", frame["capturedAt"], now, MAX_FRAME_AGE_SEC)
            for kind in ("people", "vehicles"):
                issues += [
                    Issue(f"{base}/{kind}/{position}/bbox", "box_outside_frame")
                    for position, item in enumerate(frame.get(kind, []))
                    if not box_inside(item["bbox"], frame["frame"])
                ]
            captured = epoch_of(frame["capturedAt"])
            if len(issues) == found and captured is not None:
                frames.append((captured, frame["cameraId"], *people_of(frame)))
        if issues:
            raise ApiError(422, issues[0].code, issues[:MAX_ISSUES])
        needed = Counter(camera_id for _, camera_id, _, _ in frames)
        # In time order: a period closes at the first frame after its end.
        frames.sort(key=lambda frame: frame[0])
        with self._lock:
            self._check_running()
            if len(self._queue) >= MAX_QUEUE:
                raise ApiError(429, "queue_full", headers=RETRY)
            self._take({camera_id: (self._feeds[camera_id].frames, count) for camera_id, count in needed.items()}, mono)
            for captured, camera_id, observed, moving in frames:
                self._feed_frame(camera_id, captured, observed, moving)
        return {"accepted": len(frames)}

    def post_metrics(self, body: Mapping[str, Any]) -> dict[str, Any]:
        issues = self._time_issues("/observedAt", body["observedAt"], self._clock(), MAX_REPORT_AGE_SEC)
        if issues:
            raise ApiError(422, issues[0].code, issues)
        fps, temp = body["inferenceFps"], body["edgeTempC"]
        metrics = _Metrics(
            None if fps is None else float(fps), None if temp is None else float(temp), self._monotonic()
        )
        with self._lock:
            self._check_running()
            self._metrics = metrics
        return {"accepted": 1}

    @staticmethod
    def _time_issues(path: str, value: str, now: float, max_age: float) -> list[Issue]:
        t = epoch_of(value)
        if t is None or not now - max_age <= t <= now + MAX_FUTURE_SEC:
            return [Issue(path, "time_out_of_range")]
        return []

    # ------------------------------------------------------------------ state (lock held)

    def _check_running(self) -> None:
        if self._stopped:
            raise ApiError(503, "stopping")

    def _report(self, camera_id: str, mono: float) -> _Report | None:
        """The last report of a camera, or `None` when there is none or it is too old."""
        report = self._reports.get(camera_id)
        return report if report is not None and mono - report.received <= CAMERA_STALE_SEC else None

    def _online(self, camera_id: str, mono: float) -> bool:
        report = self._report(camera_id, mono)
        return report is not None and report.online

    def _anonymization(self, camera_id: str, mono: float) -> str:
        report = self._report(camera_id, mono)
        if report is None:
            return "unknown"
        return "active" if report.anonymized else "inactive"

    def _silent_cameras(self, now: str, mono: float) -> list[SourceEvent]:
        """`health` of the cameras whose sender went silent: `down` with `video_loss`, once."""
        events: list[SourceEvent] = []
        silent = ("down", "video_loss")
        for camera_id in self._camera_ids:
            report = self._reports.get(camera_id)
            since = self._started if report is None else report.received
            if mono - since <= CAMERA_STALE_SEC or self._emitted.get(camera_id) == silent:
                continue
            self._emitted[camera_id] = silent
            events.append(SourceEvent("health", build_health(camera_id, *silent, now), now))
            self._log.warn("api camera silent", cameraId=camera_id)
        return events

    def _feed_frame(self, camera_id: str, t: float, observed: list[Person], moving: list[MovementPerson]) -> None:
        feed = self._feeds[camera_id]
        for event in self._close_feed(feed, t):
            self._push(event)
        observer = feed.observer
        if observer is not None and observer.period_start is not None and t >= observer.period_start:
            since = observer.period_start if feed.last_frame is None else max(feed.last_frame, observer.period_start)
            if t - since > MAX_FRAME_GAP_SEC:
                observer.sample(t, None)  # the sender had no data for a while: the period has a gap
            observer.sample(t, observed)
        if feed.last_frame is None or t > feed.last_frame:
            feed.last_frame = t
        for closed in self._movement.add(camera_id, t, moving):
            self._log_movement(closed)

    def _close_feed(self, feed: _Feed, now: float) -> list[SourceEvent]:
        """The `observations` of the period of a camera that ended at or before `now`."""
        observer = feed.observer
        start = None if observer is None else observer.period_start
        if observer is None or start is None or now < start + self._period:
            return []
        end = start + self._period
        if feed.last_frame is None or end - max(feed.last_frame, start) > MAX_FRAME_GAP_SEC:
            observer.sample(end, None)  # no frame at the end of the period (or none at all): a gap
        capped = observer.capped
        messages = observer.close_due(now)
        if capped:
            self._log.warn("api observations capped", dropped=capped)
        return [SourceEvent("obs", data, data["periodEnd"]) for data in messages]

    def _push(self, event: SourceEvent) -> None:
        """Queue a message the source made itself. Over the bound it is dropped and counted."""
        if len(self._queue) >= MAX_QUEUE + QUEUE_MARGIN:
            self.dropped += 1
            self._log.warn("api queue full: message dropped", kind=event.kind, dropped=self.dropped)
            return
        self._queue.append((event, None))

    def _log_movement(self, closed: ClosedPeriod) -> None:
        self._log.info(
            "api movement period closed",
            cameraId=closed.camera_id,
            periodStart=closed.period_start,
            samples=closed.samples,
            cells=closed.cells,
            entries=closed.entries,
            droppedCells=closed.dropped_cells,
            # People over the limit of numbers remembered in a period. A count.
            peopleOverLimit=closed.people_over_limit,
            lateFrames=self._movement.late,
        )

    # ------------------------------------------------------------------ event records

    def _events_path(self) -> Path:
        return self._dir / "events.json"

    def _remember(self, event_id: str, record: EventRecord) -> None:
        """Keep a record in memory, newest last (lock held). Keeps the newest `MAX_EVENTS`."""
        self._events[event_id] = record
        self._events.move_to_end(event_id)
        while len(self._events) > MAX_EVENTS:
            self._events.popitem(last=False)

    def _commit(self, snapshots: list[Snapshot]) -> None:
        """Save the records of the messages the agent queued (lock held). Keeps the newest `MAX_EVENTS`."""
        if not snapshots:
            return
        for event_id, record in snapshots:
            self._saved[event_id] = record
            self._saved.move_to_end(event_id)
        while len(self._saved) > MAX_EVENTS:
            self._saved.popitem(last=False)
        content = {"version": 1, "events": [_record_to_json(event_id, r) for event_id, r in self._saved.items()]}
        try:
            write_atomic(self._events_path(), json.dumps(content, separators=(",", ":")).encode("utf-8"))
        except OSError as error:
            self._log.error("api events not saved", error=type(error).__name__)

    def _load_events(self) -> None:
        path = self._events_path()
        if not path.exists():
            return
        try:
            raw = decode_json(read_own(path, MAX_EVENTS_FILE_BYTES))
            if not isinstance(raw, dict) or raw.get("version") != 1 or not isinstance(raw.get("events"), list):
                raise ValueError("unexpected content")
        except (OSError, ValueError, RecursionError):
            self._log.warn("api events unreadable: starting empty", file=path.name)
            return
        loaded: OrderedDict[str, EventRecord] = OrderedDict()
        refused = 0
        for item in raw["events"][-MAX_EVENTS:]:
            parsed = _record_from_json(item, self._event_types, self._feeds)
            if parsed is None:
                refused += 1
            else:
                loaded[parsed[0]] = parsed[1]
        if refused:
            self._log.warn("api events refused at load", count=refused)
        with self._lock:
            self._saved = loaded
            self._events = OrderedDict(loaded)


def _record_to_json(event_id: str, record: EventRecord) -> dict[str, Any]:
    return {
        "id": event_id,
        "status": record.status,
        "type": record.event_type,
        "camera": record.camera_id,
        "capturedAt": record.captured_at,
        "sha256": None if record.thumbnail is None else record.thumbnail[0],
        "bytes": None if record.thumbnail is None else record.thumbnail[1],
        "photo": record.photo,
    }


def _record_from_json(  # noqa: PLR0911 - one return per check, in order
    raw: object, event_types: frozenset[str], cameras: Mapping[str, object]
) -> Snapshot | None:
    """One record of the file, checked field by field. `None` for a record that is not usable."""
    keys = {"id", "status", "type", "camera", "capturedAt", "sha256", "bytes", "photo"}
    if not isinstance(raw, dict) or set(raw) != keys:
        return None
    event_id, status, event_type, camera = raw["id"], raw["status"], raw["type"], raw["camera"]
    digest, size, photo = raw["sha256"], raw["bytes"], raw["photo"]
    if not isinstance(event_id, str) or EVENT_ID.fullmatch(event_id) is None or status not in ("open", "closed"):
        return None
    if not isinstance(event_type, str) or event_type not in event_types:
        return None
    if not isinstance(camera, str) or camera not in cameras or not is_iso_time(raw["capturedAt"]):
        return None
    thumbnail: tuple[str, int] | None = None
    if digest is not None or size is not None:
        if not isinstance(digest, str) or SHA256.fullmatch(digest) is None:
            return None
        if isinstance(size, bool) or not isinstance(size, int) or not 1 <= size <= 1_048_576:
            return None
        thumbnail = (digest, size)
    if not isinstance(photo, bool) or (photo and thumbnail is None):
        return None
    return event_id, EventRecord(status, event_type, camera, raw["capturedAt"], thumbnail, photo)
