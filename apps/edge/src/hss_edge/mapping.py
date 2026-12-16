"""camera-lab bench data -> contract messages (`docs/borde/02_mapa-camera-lab-a-contrato.md`).

Everything the bench returns is untrusted: `parse_event` and `parse_people` check every type and bound before a value
is used. A value the bench does not give has a declared placeholder (ADR 0033, "decisiones abiertas"):

- `confidence`: camera-lab has no score. Fixed 0.5. `modelVersion` (from the inventory) declares the source.
- `condition`: `normal`. `severity`: fixed table (in production it comes from `cfg/rules`).
- `status`: a bench event has no end. A kind without an episode (`episodes.py`) sends one message per event, `closed`,
  with `closedAt` equal to `capturedAt`. A kind with an episode (helmet, vest) opens the finding (`open`) and the
  episode closes it later with the same message plus `closedAt` and `path`.
- `boxes`: the event has no box. The source joins it with the person of `/api/observations` that has the same
  track number. PRIVACY: the track number is used only in memory, as a key. No message and no log carries it.
- `findingId`: UUID v5 of the point and the bench event id. A retry or a restart gives the same id.
"""

from __future__ import annotations

import math
import re
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from .contract import iso_now

NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "gchub/edge/camera-lab")
# Event id of camera-lab (`EVENT_ID` of its `epp_zonas` routes). Only a matching id goes into a request path.
EVENT_ID = re.compile(r"[0-9a-f]{12}", re.ASCII)
EVENT_TYPE_OF_KIND: Mapping[str, str] = {
    "casco": "no_helmet",
    "chaleco": "no_vest",
    "zona": "restricted_zone_entry",
    "celular": "phone_in_prohibited_zone",
    "proximidad": "person_vehicle_proximity",
}
SEVERITY_OF_TYPE: Mapping[str, str] = {
    "no_helmet": "critical",
    "no_vest": "non_critical",
    "restricted_zone_entry": "critical",
    "phone_in_prohibited_zone": "non_critical",
    "person_vehicle_proximity": "critical",
    "phone_use": "non_critical",
}
CONFIDENCE = 0.5
CONDITION = "normal"
# Camera role of camera-lab -> role of the contract inventory.
CONTRACT_ROLE_OF_BENCH_ROLE: Mapping[str, str] = {"panorama": "panoramic", "ptz": "ptz"}
MAX_TEXT = 100
MAX_PEOPLE = 200
# Epoch seconds accepted from the bench: 2020-01-01 to 2100-01-01.
MIN_EPOCH_S = 1_577_836_800.0
MAX_EPOCH_S = 4_102_444_800.0
PPE_STATES = ("yes", "no")


class BenchDataError(ValueError):
    """A bench value has the wrong type or is out of bounds. The message is a short code, never the value."""


@dataclass(frozen=True)
class BenchEvent:
    event_id: str
    kind: str
    role: str
    zone: str | None
    t: float
    # In memory only: the key to join the box. Kept out of `repr`, so it never reaches a log by accident.
    track_id: int | None = field(repr=False)


@dataclass(frozen=True)
class Person:
    """One person of `/api/observations`. `bbox` is normalized `(x, y, w, h)`; helmet and vest are `yes`, `no` or
    `None` (unknown). `timestamp` is the bench time of the frame that gave the box (the clock of the event `t`), or
    `None` when the bench gives none."""

    bbox: tuple[float, float, float, float]
    helmet: str | None
    vest: str | None
    track_id: int | None = field(repr=False)
    timestamp: float | None = None


def _int_or_none(value: object) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 2**31:
        raise BenchDataError("bad track")
    return value


def _text_or_none(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not 1 <= len(value) <= MAX_TEXT:
        raise BenchDataError("bad text")
    return value


def _number(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise BenchDataError("bad number")
    return float(value)


def event_id_of(raw: object) -> str | None:
    """The bench event id if it matches the strict pattern, otherwise `None`."""
    if isinstance(raw, Mapping):
        value = raw.get("id")
        if isinstance(value, str) and EVENT_ID.fullmatch(value) is not None:
            return value
    return None


def parse_event(raw: object) -> BenchEvent:
    if not isinstance(raw, Mapping):
        raise BenchDataError("event is not an object")
    event_id = event_id_of(raw)
    if event_id is None:
        raise BenchDataError("bad event id")
    kind, role = raw.get("kind"), raw.get("camera")
    if not isinstance(kind, str) or not 1 <= len(kind) <= MAX_TEXT:
        raise BenchDataError("bad kind")
    if not isinstance(role, str) or not 1 <= len(role) <= MAX_TEXT:
        raise BenchDataError("bad camera")
    t = _number(raw.get("t"))
    if not MIN_EPOCH_S <= t <= MAX_EPOCH_S:
        raise BenchDataError("bad time")
    return BenchEvent(event_id, kind, role, _text_or_none(raw.get("zone")), t, _int_or_none(raw.get("track_id")))


def _bbox(value: object) -> tuple[float, float, float, float]:
    if not isinstance(value, list) or len(value) != 4:
        raise BenchDataError("bad bbox")
    x, y, w, h = (_number(item) for item in value)
    if not (0 <= x <= 1 and 0 <= y <= 1 and 0 < w <= 1 and 0 < h <= 1):
        raise BenchDataError("bad bbox")
    return x, y, w, h


def _time_or_none(value: object) -> float | None:
    """A bench time in the accepted range. Any other value is unknown: the person is still usable."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value) if MIN_EPOCH_S <= value <= MAX_EPOCH_S else None


def _ppe(value: object) -> str | None:
    # Any other value (null, "unknown", a typo) is unknown: neither compliance nor a breach.
    return value if isinstance(value, str) and value in PPE_STATES else None


def parse_people(raw: object) -> list[Person]:
    """People of `/api/observations`. A malformed person is skipped; a malformed reply raises."""
    if not isinstance(raw, Mapping) or not isinstance(raw.get("people"), list):
        raise BenchDataError("observations without people")
    items: list[Any] = raw["people"]
    if len(items) > MAX_PEOPLE:
        raise BenchDataError("too many people")
    people: list[Person] = []
    for item in items:
        if not isinstance(item, Mapping):
            continue
        try:
            people.append(
                Person(_bbox(item.get("bbox")), _ppe(item.get("helmet")), _ppe(item.get("vest")),
                       _int_or_none(item.get("track_id")), _time_or_none(item.get("timestamp")))
            )  # fmt: skip
        except BenchDataError:
            continue
    return people


def epoch_to_iso(t: float) -> str:
    return iso_now(datetime.fromtimestamp(t, timezone.utc))


def finding_id(point_id: str, event_id: str) -> str:
    return str(uuid.uuid5(NAMESPACE, f"{point_id}/{event_id}"))


@dataclass(frozen=True)
class PointMap:
    """What the mapping takes from the inventory: cameras by bench role (`panorama` and `ptz`), zones by name and the
    model version. A role without a camera in the inventory is absent."""

    point_id: str
    camera_of_role: Mapping[str, str]
    zone_of_name: Mapping[str, str]
    model_version: str

    @classmethod
    def from_inventory(cls, inventory: Mapping[str, Any]) -> PointMap:
        cameras: dict[str, str] = {}
        for bench_role, contract_role in CONTRACT_ROLE_OF_BENCH_ROLE.items():
            match = next((c["cameraId"] for c in inventory["cameras"] if c["role"] == contract_role), None)
            if match is not None:
                cameras[bench_role] = match
        # A bench zone is known when its name is a zone id or a zone name of the inventory.
        zones: dict[str, str] = {}
        for zone in inventory["zones"]:
            zones[zone["name"]] = zone["zoneId"]
            zones[zone["zoneId"]] = zone["zoneId"]
        return cls(inventory["pointId"], cameras, zones, inventory["modelVersion"])

    @property
    def role_of_camera(self) -> dict[str, str]:
        """The inverse of `camera_of_role`: camera id -> bench role. Only the cameras the bench can serve."""
        return {camera_id: role for role, camera_id in self.camera_of_role.items()}


def pixel_box(bbox: Sequence[float], frame: tuple[int, int]) -> dict[str, Any] | None:
    """Normalized box -> contract box in pixels of the frame, clamped inside it. `None` when nothing is left."""
    width, height = frame
    x = min(max(round(bbox[0] * width), 0), width)
    y = min(max(round(bbox[1] * height), 0), height)
    w = min(round(bbox[2] * width), width - x)
    h = min(round(bbox[3] * height), height - y)
    if w <= 0 or h <= 0:
        return None
    return {"kind": "person", "bbox": [x, y, w, h]}


def build_finding(
    event: BenchEvent,
    point: PointMap,
    frame: tuple[int, int],
    bbox: Sequence[float] | None,
    thumbnail: Mapping[str, Any] | None,
    *,
    episode: bool = False,
) -> dict[str, Any] | None:
    """The contract `finding` of a bench event, or `None` if the event has no contract type or camera.

    `episode` opens the finding (`open`, no `closedAt`): the episode of the person closes it later."""
    event_type = EVENT_TYPE_OF_KIND.get(event.kind)
    camera_id = point.camera_of_role.get(event.role)
    if event_type is None or camera_id is None:
        return None
    box = None if bbox is None else pixel_box(bbox, frame)
    at = epoch_to_iso(event.t)
    return {
        "findingId": finding_id(point.point_id, event.event_id),
        "eventTypeId": event_type,
        "severity": SEVERITY_OF_TYPE[event_type],
        "pointId": point.point_id,
        "cameraId": camera_id,
        "zoneId": None if event.zone is None else point.zone_of_name.get(event.zone),
        "capturedAt": at,
        "confidence": CONFIDENCE,
        "condition": CONDITION,
        "frame": {"width": frame[0], "height": frame[1]},
        "boxes": [] if box is None else [box],
        "anonymized": True,
        "anonymizedAt": "edge",
        "evidence": {"thumbnail": None if thumbnail is None else dict(thumbnail), "clip": None},
        "status": "open" if episode else "closed",
        "closedAt": None if episode else at,
        "modelVersion": point.model_version,
    }


def build_manifest(finding: Mapping[str, Any], sha256: str, size: int) -> dict[str, Any]:
    """Evidence manifest of the thumbnail of a finding. The photo is one frame: it starts and ends at capture."""
    return {
        "findingId": finding["findingId"],
        "pointId": finding["pointId"],
        "cameraId": finding["cameraId"],
        "files": [
            {
                "kind": "thumbnail",
                "sha256": sha256,
                "bytes": size,
                "capturedAt": finding["capturedAt"],
                "capturedUntil": finding["capturedAt"],
            }
        ],
    }
