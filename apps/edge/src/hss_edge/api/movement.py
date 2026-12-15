"""Movement of people, aggregated per cell, camera and period. A proposal: the data never leaves the edge.

Input: the people of each frame of `POST /v1/frames`. Output: `GET /v1/movement`.

- Grid `ground`: a person with a ground point, in square cells of `cell_m` meters aligned to the origin of the local
  frame of the point. A cell is named by its lower-left corner.
- Grid `image`: a person without a ground point, in a fixed grid of `IMAGE_COLUMNS` x `IMAGE_ROWS` over the frame,
  by the foot point (centre of the lower edge of the box). A cell is named by its column and row.
- `presenceSec` of a cell: for every person in the cell, each sample adds the time since the previous sample of the
  camera, `MAX_SAMPLE_SEC` at most. The first sample of a camera adds nothing.
- `entries` of a cell: a person with a track enters when the previous sample of that track was in another cell, or
  when the track is new in the period. A person without a track adds presence only.
- Periods are aligned to multiples of the period length, by the capture time of the frames. A frame of a period that
  is already closed is dropped (`late`).

PRIVACY: the map of tracks lives only in the open period and goes away when the period closes, the same rule as the
observer. No output, log or file carries a track: `snapshot` and `ClosedPeriod` hold counts and cells only.

Limits: `MAX_CELLS_PER_PERIOD` cells and `MAX_TRACKS_PER_PERIOD` tracks for each camera and period, `KEPT_PERIODS`
closed periods for each camera. A reply for every camera carries only the last `SUMMARY_PERIODS` closed periods of
each one. Memory only. Not thread safe: the caller holds its own lock for every call except `render`.
"""

from __future__ import annotations

import math
from collections import deque
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

from ..mapping import epoch_to_iso

IMAGE_COLUMNS = 32
IMAGE_ROWS = 18
MAX_SAMPLE_SEC = 2.0
MAX_CELLS_PER_PERIOD = 5000
MAX_TRACKS_PER_PERIOD = 1000
KEPT_PERIODS = 12
# Closed periods of each camera in a reply that names no camera (the open period is always there).
SUMMARY_PERIODS = 2
GRIDS = ("ground", "image")
Cell = tuple[int, int]


@dataclass(frozen=True)
class MovementPerson:
    """One person of a frame. `foot` is the normalized foot point on the image; `ground` is in meters."""

    foot: tuple[float, float]
    ground: tuple[float, float] | None = None
    # In memory only: the key of the entries. Kept out of `repr`, so it never reaches a log by accident.
    track: int | None = field(default=None, repr=False)


@dataclass(frozen=True)
class ClosedPeriod:
    """Counts of a period that closed, for one log line. No cell and no track."""

    camera_id: str
    period_start: str
    samples: int
    cells: int
    entries: int
    dropped_cells: int
    # People samples over `MAX_TRACKS_PER_PERIOD`: they added presence, never an entry.
    people_over_limit: int


@dataclass
class _CellSum:
    presence_sec: float = 0.0
    entries: int = 0


@dataclass
class _OpenPeriod:
    start: float
    samples: int = 0
    cells: dict[str, dict[Cell, _CellSum]] = field(default_factory=lambda: {grid: {} for grid in GRIDS})
    dropped_cells: dict[str, int] = field(default_factory=lambda: dict.fromkeys(GRIDS, 0))
    dropped_tracks: int = 0
    # Track -> grid and cell of its previous sample. Private, dropped with the period.
    tracks: dict[int, tuple[str, Cell]] = field(default_factory=dict, repr=False)

    def cell_count(self) -> int:
        return sum(len(cells) for cells in self.cells.values())


@dataclass(frozen=True)
class _ClosedCells:
    start: float
    samples: int
    # Grid -> (column or cell index x, row or cell index y, presence in seconds, entries).
    cells: dict[str, tuple[tuple[int, int, float, int], ...]]
    dropped_cells: dict[str, int]


@dataclass(frozen=True)
class MovementCapture:
    """The periods of one reply of `GET /v1/movement`: camera, open or closed, and the cells. Opaque to the caller.
    It holds no track."""

    periods: tuple[tuple[str, bool, _ClosedCells], ...]


@dataclass
class _Camera:
    open: _OpenPeriod | None = None
    closed: deque[_ClosedCells] = field(default_factory=lambda: deque(maxlen=KEPT_PERIODS))
    last_sample: float | None = None
    # Frames before this time belong to a period that is closed.
    closed_until: float = 0.0


class MovementAggregator:
    def __init__(self, camera_ids: Sequence[str], period_sec: int, cell_m: float) -> None:
        self._period = float(period_sec)
        self._period_sec = period_sec
        self._cell_m = cell_m
        self._cameras: dict[str, _Camera] = {camera_id: _Camera() for camera_id in camera_ids}
        # Frames dropped because their period was closed. A count only.
        self.late = 0

    def add(self, camera_id: str, t: float, people: Sequence[MovementPerson]) -> list[ClosedPeriod]:
        """One frame of a camera, captured at `t` (epoch seconds). Returns the period it closed, if any."""
        camera = self._cameras[camera_id]
        closed = self._close(camera_id, camera, t)
        if t < camera.closed_until or (camera.open is not None and t < camera.open.start):
            self.late += 1
            return closed
        if camera.open is None:
            camera.open = _OpenPeriod(start=math.floor(t / self._period) * self._period)
        period = camera.open
        step = 0.0 if camera.last_sample is None else min(max(t - camera.last_sample, 0.0), MAX_SAMPLE_SEC)
        if camera.last_sample is None or t > camera.last_sample:
            camera.last_sample = t
        period.samples += 1
        for person in people:
            self._add_person(period, person, step)
        return closed

    def _add_person(self, period: _OpenPeriod, person: MovementPerson, step: float) -> None:
        grid, cell = self._cell_of(person)
        cells = period.cells[grid]
        total = cells.get(cell)
        if total is None:
            if period.cell_count() >= MAX_CELLS_PER_PERIOD:
                period.dropped_cells[grid] += 1
            else:
                total = cells[cell] = _CellSum()
        if total is not None:
            total.presence_sec += step
        if person.track is None:
            return
        previous = period.tracks.get(person.track)
        if previous is None and len(period.tracks) >= MAX_TRACKS_PER_PERIOD:
            period.dropped_tracks += 1
            return
        if previous != (grid, cell):
            period.tracks[person.track] = (grid, cell)
            if total is not None:
                total.entries += 1

    def _cell_of(self, person: MovementPerson) -> tuple[str, Cell]:
        if person.ground is not None:
            return "ground", (math.floor(person.ground[0] / self._cell_m), math.floor(person.ground[1] / self._cell_m))
        column = min(max(int(person.foot[0] * IMAGE_COLUMNS), 0), IMAGE_COLUMNS - 1)
        row = min(max(int(person.foot[1] * IMAGE_ROWS), 0), IMAGE_ROWS - 1)
        return "image", (column, row)

    def close_due(self, now: float) -> list[ClosedPeriod]:
        """Close every open period that ended at or before `now`."""
        closed: list[ClosedPeriod] = []
        for camera_id, camera in self._cameras.items():
            closed += self._close(camera_id, camera, now)
        return closed

    def _close(self, camera_id: str, camera: _Camera, now: float) -> list[ClosedPeriod]:
        period = camera.open
        if period is None or now < period.start + self._period:
            return []
        # The open period goes away here, and its tracks with it.
        camera.open = None
        camera.closed_until = period.start + self._period
        camera.closed.append(self._frozen(period))
        return [
            ClosedPeriod(
                camera_id=camera_id,
                period_start=epoch_to_iso(period.start),
                samples=period.samples,
                cells=period.cell_count(),
                entries=sum(total.entries for found in period.cells.values() for total in found.values()),
                dropped_cells=sum(period.dropped_cells.values()),
                people_over_limit=period.dropped_tracks,
            )
        ]

    def capture(self, camera_id: str | None = None) -> MovementCapture:
        """What `render` needs for the reply of `GET /v1/movement`, copied in a short time: the caller holds its lock
        here and not in `render`. One camera: its closed periods (at most `KEPT_PERIODS`, oldest first) and the open
        one. Every camera: for each one, the last `SUMMARY_PERIODS` closed periods and the open one."""
        kept = KEPT_PERIODS if camera_id is not None else SUMMARY_PERIODS
        periods: list[tuple[str, bool, _ClosedCells]] = []
        for name, camera in self._cameras.items():
            if camera_id is not None and name != camera_id:
                continue
            # A closed period never changes: only its reference is taken.
            periods += [(name, False, past) for past in list(camera.closed)[-kept:]]
            current = camera.open
            if current is not None:
                periods.append((name, True, self._frozen(current)))
        return MovementCapture(tuple(periods))

    def render(self, capture: MovementCapture) -> dict[str, Any]:
        """The reply of `GET /v1/movement`. Reads only the capture and the fixed settings: it needs no lock."""
        periods: list[dict[str, Any]] = []
        for name, is_open, cells in capture.periods:
            periods += self._period_items(name, cells, is_open=is_open)
        return {
            "cellM": self._cell_m,
            "imageGrid": {"columns": IMAGE_COLUMNS, "rows": IMAGE_ROWS},
            "periodSec": self._period_sec,
            "periods": periods,
        }

    def snapshot(self, camera_id: str | None = None) -> dict[str, Any]:
        """`capture` and `render` in one call, for a caller without threads."""
        return self.render(self.capture(camera_id))

    @staticmethod
    def _frozen(period: _OpenPeriod) -> _ClosedCells:
        cells = {
            grid: tuple((cell[0], cell[1], total.presence_sec, total.entries) for cell, total in sorted(found.items()))
            for grid, found in period.cells.items()
        }
        return _ClosedCells(period.start, period.samples, cells, dict(period.dropped_cells))

    def _period_items(self, camera_id: str, period: _ClosedCells, *, is_open: bool) -> list[dict[str, Any]]:
        """One item per grid with data. A period without people reports the grid `image` with no cell."""
        cells, dropped, start = period.cells, period.dropped_cells, period.start
        samples = period.samples
        grids = [grid for grid in GRIDS if cells[grid] or dropped[grid]] or ["image"]
        return [
            {
                "cameraId": camera_id,
                "grid": grid,
                "periodStart": epoch_to_iso(start),
                "periodEnd": epoch_to_iso(start + self._period),
                "open": is_open,
                "samples": samples,
                "cells": [
                    {
                        "x": self._corner(x) if grid == "ground" else x,
                        "y": self._corner(y) if grid == "ground" else y,
                        "presenceSec": round(presence, 3),
                        "entries": entries,
                    }
                    for x, y, presence, entries in cells[grid]
                ],
                "droppedCells": dropped[grid],
            }
            for grid in grids
        ]

    def _corner(self, index: int) -> float:
        # Rounded: 3 x 0.7 is 2.0999999999999996 in binary floating point.
        return round(index * self._cell_m, 6)
