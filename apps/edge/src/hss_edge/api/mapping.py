"""Edge input API data -> contract messages. Every input here already passed its schema (`openapi.json`).

- `findingId`: UUID v5 of the point and the sender's `eventId`, in a namespace of this source. A repeat, a later
  `closed` update and a restart give the same id.
- `severity`: the fixed table of `hss_edge.mapping` (in production it comes from `cfg/rules`).
- `anonymized` is `true` and `anonymizedAt` is `edge`: a finding carries no image. Its photo enters only through the
  fail-closed check of the source (`sources/api.py`).
- PRIVACY: the `track` of a person goes into `Person.track_id` and `MovementPerson.track`, both kept out of `repr`.
  No function of this module puts it in a message.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from typing import Any

from ..contract.envelope import iso_to_epoch_ms
from ..mapping import CONDITION, SEVERITY_OF_TYPE, Person
from .movement import MovementPerson

NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "gchub/edge/api")
OFFLINE_REASON = "video_loss"


def finding_id(point_id: str, event_id: str) -> str:
    return str(uuid.uuid5(NAMESPACE, f"{point_id}/{event_id}"))


def epoch_of(value: str) -> float | None:
    """Epoch seconds of a time of the API, or `None` for a time no calendar has."""
    try:
        return iso_to_epoch_ms(value) / 1000
    except (ValueError, OverflowError):
        return None


def box_inside(bbox: Sequence[float], frame: Mapping[str, Any]) -> bool:
    x, y, width, height = bbox
    return bool(x + width <= frame["width"] and y + height <= frame["height"])


def build_finding(
    event: Mapping[str, Any],
    *,
    point_id: str,
    model_version: str,
    thumbnail: tuple[str, int] | None,
) -> dict[str, Any]:
    """The contract `finding` of one API event. `thumbnail` is the descriptor to announce, or `None`."""
    frame = event["frame"]
    finding: dict[str, Any] = {
        "findingId": finding_id(point_id, event["eventId"]),
        "eventTypeId": event["eventType"],
        "severity": SEVERITY_OF_TYPE[event["eventType"]],
        "pointId": point_id,
        "cameraId": event["cameraId"],
        "zoneId": event["zoneId"],
        "capturedAt": event["capturedAt"],
        "confidence": event["confidence"],
        "condition": event.get("condition", CONDITION),
        "frame": {"width": int(frame["width"]), "height": int(frame["height"])},
        "boxes": [{"kind": box["kind"], "bbox": list(box["bbox"])} for box in event["boxes"]],
        "anonymized": True,
        "anonymizedAt": "edge",
        "evidence": {
            "thumbnail": None if thumbnail is None else {"sha256": thumbnail[0], "bytes": thumbnail[1]},
            "clip": None,
        },
        "status": event["status"],
        "closedAt": event.get("closedAt") if event["status"] == "closed" else None,
        "modelVersion": event.get("modelVersion", model_version),
    }
    ground = event.get("ground")
    if ground is not None:
        finding["location"] = {"x": round(float(ground["x"]), 2), "y": round(float(ground["y"]), 2)}
    if "groupSize" in event:
        finding["groupSize"] = int(event["groupSize"])
    return finding


def health_status(online: bool, reason: str | None) -> tuple[str, str | None]:
    """Contract `status` and `reason` of a camera report. The contract needs a reason when the status is not `ok`."""
    if not online:
        return "down", reason or OFFLINE_REASON
    return ("ok", None) if reason is None else ("degraded", reason)


def build_health(camera_id: str, status: str, reason: str | None, observed_at: str) -> dict[str, Any]:
    return {
        "component": "camera",
        "cameraId": camera_id,
        "status": status,
        "reason": reason,
        "observedAt": observed_at,
    }


def _ppe(value: str) -> str | None:
    return None if value == "unknown" else value


def people_of(frame: Mapping[str, Any]) -> tuple[list[Person], list[MovementPerson]]:
    """The people of one API frame, for the observer (normalized box, PPE states) and for the movement aggregator
    (foot point, ground point). The boxes are inside the frame (the source checked it)."""
    width, height = frame["frame"]["width"], frame["frame"]["height"]
    observed: list[Person] = []
    moving: list[MovementPerson] = []
    for person in frame["people"]:
        x, y, w, h = person["bbox"]
        track = person.get("track")
        track_id = None if track is None else int(track)
        observed.append(
            Person(
                (x / width, y / height, w / width, h / height), _ppe(person["helmet"]), _ppe(person["vest"]), track_id
            )
        )
        ground = person.get("ground")
        moving.append(
            MovementPerson(
                foot=((x + w / 2) / width, (y + h) / height),
                ground=None if ground is None else (float(ground["x"]), float(ground["y"])),
                track=track_id,
            )
        )
    return observed, moving
