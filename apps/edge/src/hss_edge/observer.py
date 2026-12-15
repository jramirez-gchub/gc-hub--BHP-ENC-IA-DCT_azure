"""PPE observations per zone and period (contract `observations`), port of `apps/simulator/src/detector/observer.ts`.

`observations` is the denominator of PPE compliance. camera-lab does not compute it: the source samples the people
of `/api/observations` and this module counts them.

Rules (`docs/borde/02_mapa-camera-lab-a-contrato.md`, section 2.3):
- Periods are aligned to multiples of the period length (300 s by default). The first, partial period is not sent.
- A person whose feet (centre of the lower edge of the box) are inside the zone at least once in the period is one
  observation. `noHelmet` or `noVest` when a sample saw the item missing at least once. `compliant` when no sample
  saw an item missing and at least one sample saw both items. A person seen only with unknown states counts as an
  observation, neither compliant nor in breach (open gap of the map, section 2.3).
- A person without a track number cannot be told apart between samples: it is not counted.
- `dataGap` is true when a sample had no data (bench down, no video, anonymization off) or the samples cover less
  than half of the period.
- Memory bound: a zone keeps at most `MAX_TRACKS_PER_ZONE` track numbers per period. A new track number over the cap
  is not counted, the period gets `dataGap` true (its counts are incomplete) and `capped` counts the refused marks.
- Zones: the contract requires `zoneId`. The observed zones are the `monitoring` zones of the inventory that list the
  camera and activate `no_helmet` or `no_vest`. Today each one covers the full frame: the edge has no projection from
  meters to the image (gap 9 of the map). A person outside every zone is not counted (ADR 0033, open decision 2).

- Occupancy (ADR 0034): every sample adds the foot point of each usable person (with or without a track number) to a
  `OCCUPANCY_COLS` x `OCCUPANCY_ROWS` grid over the frame. At the end of the period the grid goes in the `occupancy`
  of ONE message: the one of the first zone of the camera (the zones of a camera cover the same frame, so the sum over
  the zones never counts a person twice). Counts only.

PRIVACY: the marks per track number live only in the map of the current period. The map is cleared when the period
closes. Only counts leave this module. The occupancy grid has no number of a person, no route and no time.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from .mapping import CONDITION, Person, epoch_to_iso

FULL_FRAME: tuple[tuple[float, float], ...] = ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))
PPE_EVENT_TYPES = ("no_helmet", "no_vest")
MIN_COVERAGE = 0.5
MAX_TRACKS_PER_ZONE = 1000
OCCUPANCY_COLS = 32
OCCUPANCY_ROWS = 10


@dataclass(frozen=True)
class ObservedZone:
    zone_id: str
    # Normalized polygon on the image of the camera.
    polygon: tuple[tuple[float, float], ...] = FULL_FRAME


def observed_zones(inventory: Mapping[str, Any], camera_id: str) -> list[ObservedZone]:
    return [
        ObservedZone(zone["zoneId"])
        for zone in inventory["zones"]
        if zone["kind"] == "monitoring"
        and camera_id in zone["cameraIds"]
        and any(kind in zone["activeEventTypeIds"] for kind in PPE_EVENT_TYPES)
    ]


def inside(polygon: Sequence[tuple[float, float]], x: float, y: float) -> bool:
    """Point in polygon (even-odd rule). A point on the lower or right edge of the full frame counts as inside."""
    if polygon == FULL_FRAME:
        return 0.0 <= x <= 1.0 and 0.0 <= y <= 1.0
    hit = False
    count = len(polygon)
    for index in range(count):
        (x1, y1), (x2, y2) = polygon[index], polygon[(index + 1) % count]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            hit = not hit
    return hit


@dataclass
class _Marks:
    no_helmet: bool = False
    no_vest: bool = False
    both_seen: bool = False


class Observer:
    def __init__(
        self,
        point_id: str,
        zones: Sequence[ObservedZone],
        period_sec: int,
        sample_sec: float,
        *,
        camera_id: str | None = None,
    ) -> None:
        self._point_id = point_id
        self._camera_id = camera_id
        # Resolution of the last frame seen and the people per cell of the current period. Counts only.
        self._frame: tuple[int, int] | None = None
        self._cells = [0] * (OCCUPANCY_COLS * OCCUPANCY_ROWS)
        self._zones = list(zones)
        self._period = float(period_sec)
        self._sample = sample_sec
        self._start: float | None = None
        self._samples = 0
        self._gap = False
        # Marks refused in the current period because a zone was full (a count, never a track number).
        self.capped = 0
        # zone id -> track number -> marks. Private, cleared at every period end.
        self._marks: dict[str, dict[int, _Marks]] = {zone.zone_id: {} for zone in self._zones}

    @property
    def period_start(self) -> float | None:
        return self._start

    def start(self, now: float) -> None:
        """The first period starts at the next boundary: a partial period is never sent."""
        self._start = (now // self._period + 1) * self._period

    def sample(self, now: float, people: Sequence[Person] | None, frame: tuple[int, int] | None = None) -> None:
        """One sample at `now` (epoch seconds). `None` means the source had no data at that moment. `frame` is the
        resolution of the image the boxes belong to: the occupancy is sent only when it is known."""
        if self._start is None or now < self._start:
            return
        self._samples += 1
        if people is None:
            self._gap = True
            return
        if frame is not None:
            self._frame = frame
        for person in people:
            x, y, w, h = person.bbox
            col = min(max(int((x + w / 2) * OCCUPANCY_COLS), 0), OCCUPANCY_COLS - 1)
            row = min(max(int((y + h) * OCCUPANCY_ROWS), 0), OCCUPANCY_ROWS - 1)
            self._cells[row * OCCUPANCY_COLS + col] += 1
        for zone in self._zones:
            marks = self._marks[zone.zone_id]
            for person in people:
                if person.track_id is None:
                    continue
                x, y, w, h = person.bbox
                if not inside(zone.polygon, x + w / 2, y + h):
                    continue
                mark = marks.get(person.track_id)
                if mark is None:
                    if len(marks) >= MAX_TRACKS_PER_ZONE:
                        self.capped += 1
                        self._gap = True
                        continue
                    mark = marks[person.track_id] = _Marks()
                mark.no_helmet = mark.no_helmet or person.helmet == "no"
                mark.no_vest = mark.no_vest or person.vest == "no"
                mark.both_seen = mark.both_seen or (person.helmet == "yes" and person.vest == "yes")

    def close_due(self, now: float) -> list[dict[str, Any]]:
        """The `observations` of the period that ended, one per zone. Empty while the period runs."""
        start = self._start
        if start is None or now < start + self._period:
            return []
        end = start + self._period
        expected = self._period / self._sample
        # Late by a full period or more (the edge stalled): that period was not observed as a whole.
        gap = self._gap or self._samples < expected * MIN_COVERAGE or now >= end + self._period
        messages: list[dict[str, Any]] = []
        occupancy = self._occupancy()
        for index, zone in enumerate(self._zones):
            marks = self._marks[zone.zone_id].values()
            observations = len(marks)
            messages.append(
                {
                    "pointId": self._point_id,
                    "zoneId": zone.zone_id,
                    "periodStart": epoch_to_iso(start),
                    "periodEnd": epoch_to_iso(end),
                    "condition": CONDITION,
                    "observations": observations,
                    "compliant": sum(1 for m in marks if m.both_seen and not (m.no_helmet or m.no_vest)),
                    "noHelmet": sum(1 for m in marks if m.no_helmet),
                    "noVest": sum(1 for m in marks if m.no_vest),
                    "dataGap": gap,
                }
            )
            if index == 0 and occupancy is not None:
                messages[-1]["occupancy"] = occupancy
            self._marks[zone.zone_id] = {}
        # Missed periods are not sent: the next period starts at the current boundary.
        self._start = max(end, (now // self._period) * self._period)
        self._samples = 0
        self._gap = False
        self.capped = 0
        self._cells = [0] * (OCCUPANCY_COLS * OCCUPANCY_ROWS)
        return messages

    def _occupancy(self) -> dict[str, Any] | None:
        if self._camera_id is None or self._frame is None:
            return None
        return {
            "cameraId": self._camera_id,
            "cols": OCCUPANCY_COLS,
            "rows": OCCUPANCY_ROWS,
            "frame": {"width": self._frame[0], "height": self._frame[1]},
            "cells": list(self._cells),
        }
