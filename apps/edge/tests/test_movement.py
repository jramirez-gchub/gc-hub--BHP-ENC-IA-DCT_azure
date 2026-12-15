"""Movement aggregator: cells, presence, entries, periods, limits and privacy. Pure logic, no clock and no network."""

from __future__ import annotations

import json

import pytest

from hss_edge.api import movement
from hss_edge.api.movement import ClosedPeriod, MovementAggregator, MovementPerson
from hss_edge.api.schema import body_issues
from hss_edge.mapping import epoch_to_iso

from api_helpers import CAMERA, SECRET_TRACK, START

OTHER = "P-11-PAN-2"


def _aggregator(cell_m: float = 1.0, period: int = 60) -> MovementAggregator:
    return MovementAggregator([CAMERA, OTHER], period, cell_m)


def _ground(x: float, y: float, track: int | None = None) -> MovementPerson:
    return MovementPerson(foot=(0.5, 0.5), ground=(x, y), track=track)


def _image(fx: float, fy: float, track: int | None = None) -> MovementPerson:
    return MovementPerson(foot=(fx, fy), track=track)


def _cells(
    aggregator: MovementAggregator, grid: str, camera_id: str = CAMERA
) -> dict[tuple[float, float], tuple[float, int]]:
    periods = [p for p in aggregator.snapshot(camera_id)["periods"] if p["grid"] == grid and p["open"]]
    assert len(periods) <= 1
    return {(c["x"], c["y"]): (c["presenceSec"], c["entries"]) for p in periods for c in p["cells"]}


def test_ground_cells_are_aligned_to_the_origin() -> None:
    aggregator = _aggregator(cell_m=0.5)
    people = [_ground(0.2, 0.2), _ground(0.74, 1.01), _ground(-0.1, -0.6), _ground(12.5, 48.0)]
    aggregator.add(CAMERA, START, people)
    aggregator.add(CAMERA, START + 1, people)
    # The lower-left corner of each cell: floor(x / cell) * cell, also below zero.
    assert _cells(aggregator, "ground") == {
        (0.0, 0.0): (1.0, 0),
        (0.5, 1.0): (1.0, 0),
        (-0.5, -1.0): (1.0, 0),
        (12.5, 48.0): (1.0, 0),
    }
    assert _cells(aggregator, "image") == {}


def test_a_cell_corner_has_no_floating_point_noise() -> None:
    aggregator = _aggregator(cell_m=0.7)
    aggregator.add(CAMERA, START, [_ground(2.2, 0.0)])
    assert list(_cells(aggregator, "ground")) == [(2.1, 0.0)]


def test_people_without_ground_use_the_image_grid_and_the_foot_point() -> None:
    aggregator = _aggregator()
    aggregator.add(CAMERA, START, [_image(0.0, 0.0), _image(0.5, 0.5), _image(1.0, 1.0), _image(0.999, 0.06)])
    assert set(_cells(aggregator, "image")) == {(0, 0), (16, 9), (31, 17), (31, 1)}
    assert _cells(aggregator, "ground") == {}
    snapshot = aggregator.snapshot()
    assert snapshot["imageGrid"] == {"columns": 32, "rows": 18}
    assert (snapshot["cellM"], snapshot["periodSec"]) == (1.0, 60)


def test_a_period_reports_each_grid_apart() -> None:
    aggregator = _aggregator()
    aggregator.add(CAMERA, START, [_ground(3.5, 4.5), _image(0.1, 0.1)])
    periods = aggregator.snapshot()["periods"]
    assert [(p["cameraId"], p["grid"], p["open"], p["samples"]) for p in periods] == [
        (CAMERA, "ground", True, 1),
        (CAMERA, "image", True, 1),
    ]
    assert periods[0]["periodStart"] == epoch_to_iso(START) and periods[0]["periodEnd"] == epoch_to_iso(START + 60)


def test_presence_adds_the_time_since_the_previous_sample_up_to_2_seconds() -> None:
    aggregator = _aggregator()
    person = [_ground(1.5, 1.5)]
    aggregator.add(CAMERA, START, person)  # the first sample of a camera adds nothing
    assert _cells(aggregator, "ground")[(1.0, 1.0)] == (0.0, 0)
    aggregator.add(CAMERA, START + 0.5, person)
    aggregator.add(CAMERA, START + 1.5, person)
    assert _cells(aggregator, "ground")[(1.0, 1.0)] == (1.5, 0)
    aggregator.add(CAMERA, START + 11.5, person)  # 10 s without a sample count as 2 s
    assert _cells(aggregator, "ground")[(1.0, 1.0)] == (3.5, 0)
    aggregator.add(CAMERA, START + 12.5, [*person, _ground(1.2, 1.9)])  # 2 people in the cell
    assert _cells(aggregator, "ground")[(1.0, 1.0)] == (5.5, 0)
    aggregator.add(CAMERA, START + 12.0, person)  # a sample out of order adds no time
    assert _cells(aggregator, "ground")[(1.0, 1.0)] == (5.5, 0)


def test_the_cameras_do_not_share_samples() -> None:
    aggregator = _aggregator()
    aggregator.add(CAMERA, START, [_ground(1.5, 1.5)])
    aggregator.add(OTHER, START + 1, [_ground(1.5, 1.5)])
    assert _cells(aggregator, "ground", OTHER) == {(1.0, 1.0): (0.0, 0)}
    assert [p["cameraId"] for p in aggregator.snapshot()["periods"]] == [CAMERA, OTHER]
    assert [p["cameraId"] for p in aggregator.snapshot(OTHER)["periods"]] == [OTHER]


def test_entries_count_a_track_that_is_new_or_comes_from_another_cell() -> None:
    aggregator = _aggregator()
    aggregator.add(CAMERA, START, [_ground(1.5, 1.5, track=7), _ground(1.6, 1.6)])
    assert _cells(aggregator, "ground")[(1.0, 1.0)] == (0.0, 1)  # new in the period; no track adds no entry
    aggregator.add(CAMERA, START + 1, [_ground(1.9, 1.1, track=7)])
    assert _cells(aggregator, "ground")[(1.0, 1.0)] == (1.0, 1)  # same cell: no entry
    aggregator.add(CAMERA, START + 2, [_ground(2.1, 1.1, track=7)])
    aggregator.add(CAMERA, START + 3, [_ground(1.5, 1.5, track=7)])
    assert _cells(aggregator, "ground") == {(1.0, 1.0): (2.0, 2), (2.0, 1.0): (1.0, 1)}
    # A track that changes from the ground grid to the image grid enters the image cell.
    aggregator.add(CAMERA, START + 4, [_image(0.5, 0.5, track=7)])
    assert _cells(aggregator, "image") == {(16, 9): (1.0, 1)}


def test_a_period_closes_at_the_first_frame_after_its_end_and_forgets_the_tracks() -> None:
    aggregator = _aggregator()
    aggregator.add(CAMERA, START + 58, [_ground(1.5, 1.5, track=7)])
    assert aggregator.add(CAMERA, START + 59, [_ground(1.5, 1.5, track=7)]) == []
    closed = aggregator.add(CAMERA, START + 60, [_ground(1.5, 1.5, track=7)])
    assert closed == [
        ClosedPeriod(CAMERA, epoch_to_iso(START), samples=2, cells=1, entries=1, dropped_cells=0, people_over_limit=0)
    ]
    first, second = aggregator.snapshot()["periods"]
    assert (first["open"], first["samples"], first["cells"]) == (
        False, 2, [{"x": 1.0, "y": 1.0, "presenceSec": 1.0, "entries": 1}])  # fmt: skip
    # The same track is new again in the next period: its state went away with the period.
    assert (second["open"], second["periodStart"], second["cells"]) == (
        True, epoch_to_iso(START + 60), [{"x": 1.0, "y": 1.0, "presenceSec": 1.0, "entries": 1}])  # fmt: skip
    # A frame of the closed period is dropped.
    aggregator.add(CAMERA, START + 59.5, [_ground(9.5, 9.5)])
    assert aggregator.late == 1 and (9.0, 9.0) not in _cells(aggregator, "ground")


def test_close_due_closes_the_periods_that_ended() -> None:
    aggregator = _aggregator()
    aggregator.add(CAMERA, START + 1, [])
    aggregator.add(OTHER, START + 61, [_image(0.5, 0.5)])
    assert aggregator.close_due(START + 59) == []
    assert [closed.camera_id for closed in aggregator.close_due(START + 60)] == [CAMERA]
    assert [closed.camera_id for closed in aggregator.close_due(START + 120)] == [OTHER]
    periods = aggregator.snapshot()["periods"]
    # A period without people reports the grid `image` with no cell.
    assert [(p["cameraId"], p["grid"], p["open"], len(p["cells"])) for p in periods] == [
        (CAMERA, "image", False, 0),
        (OTHER, "image", False, 1),
    ]
    # A frame for a period that close_due closed is late; the next period opens as usual.
    aggregator.add(CAMERA, START + 30, [])
    aggregator.add(CAMERA, START + 61, [])
    assert aggregator.late == 1 and aggregator.snapshot(CAMERA)["periods"][-1]["open"] is True


def test_only_the_last_closed_periods_are_kept() -> None:
    aggregator = _aggregator()
    for index in range(20):
        aggregator.add(CAMERA, START + 60 * index, [_image(0.5, 0.5)])
    periods = aggregator.snapshot(CAMERA)["periods"]
    assert len(periods) == movement.KEPT_PERIODS + 1
    assert periods[0]["periodStart"] == epoch_to_iso(START + 60 * 7) and periods[-1]["open"] is True


def test_a_reply_for_every_camera_has_the_last_periods_only() -> None:
    aggregator = _aggregator()
    for index in range(20):
        aggregator.add(CAMERA, START + 60 * index, [_image(0.5, 0.5)])
        aggregator.add(OTHER, START + 60 * index, [_ground(1.5, 1.5)])
    periods = aggregator.snapshot()["periods"]
    # For each camera: the last 2 closed periods and the open one. One camera by name gives its 12 closed periods.
    assert movement.SUMMARY_PERIODS == 2
    assert [(p["cameraId"], p["periodStart"], p["open"]) for p in periods] == [
        (camera_id, epoch_to_iso(START + 60 * index), index == 19)
        for camera_id in (CAMERA, OTHER)
        for index in (17, 18, 19)
    ]
    assert len(aggregator.snapshot(OTHER)["periods"]) == movement.KEPT_PERIODS + 1


def test_a_capture_does_not_change_when_frames_arrive_after_it() -> None:
    aggregator = _aggregator()
    aggregator.add(CAMERA, START, [_ground(1.5, 1.5, track=1)])
    aggregator.add(CAMERA, START + 1, [_ground(1.5, 1.5, track=1)])
    capture = aggregator.capture(CAMERA)
    before = aggregator.render(capture)
    # More frames, and the close of the period, after the capture: the reply built later is the one of the capture.
    aggregator.add(CAMERA, START + 2, [_ground(7.5, 7.5, track=1)])
    aggregator.add(CAMERA, START + 61, [])
    assert aggregator.render(capture) == before
    assert before["periods"][0]["cells"] == [{"x": 1.0, "y": 1.0, "presenceSec": 1.0, "entries": 1}]
    assert "track" not in repr(capture).lower()


def test_the_cells_of_a_period_have_a_bound(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(movement, "MAX_CELLS_PER_PERIOD", 3)
    aggregator = _aggregator()
    people = [_ground(index + 0.5, 0.5, track=index) for index in range(5)]
    aggregator.add(CAMERA, START, people)
    aggregator.add(CAMERA, START + 1, [*people, _image(0.5, 0.5)])
    (ground, image) = aggregator.snapshot()["periods"]
    assert (len(ground["cells"]), ground["droppedCells"]) == (3, 4)
    assert (image["grid"], image["cells"], image["droppedCells"]) == ("image", [], 1)
    (closed,) = aggregator.close_due(START + 60)
    assert (closed.cells, closed.entries, closed.dropped_cells) == (3, 3, 5)


def test_the_tracks_of_a_period_have_a_bound(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(movement, "MAX_TRACKS_PER_PERIOD", 2)
    aggregator = _aggregator()
    people = [_ground(index + 0.5, 0.5, track=index) for index in range(4)]
    aggregator.add(CAMERA, START, people)
    aggregator.add(CAMERA, START + 1, people)
    # Every person adds presence. Only the 2 remembered tracks add an entry.
    cells = _cells(aggregator, "ground")
    assert [cells[(float(index), 0.0)] for index in range(4)] == [(1.0, 1), (1.0, 1), (1.0, 0), (1.0, 0)]
    (closed,) = aggregator.close_due(START + 60)
    assert (closed.entries, closed.people_over_limit) == (2, 4)


def test_no_output_carries_a_track() -> None:
    aggregator = _aggregator()
    person = _ground(1.5, 1.5, track=SECRET_TRACK)
    aggregator.add(CAMERA, START + 58, [person, _image(0.2, 0.2, track=SECRET_TRACK + 1)])
    snapshot = aggregator.snapshot()
    closed = aggregator.add(CAMERA, START + 61, [person])
    text = json.dumps([snapshot, aggregator.snapshot()]) + repr(closed) + repr(person)
    assert str(SECRET_TRACK) not in text
    assert "track" not in text.lower()


def test_the_snapshot_matches_the_document() -> None:
    aggregator = _aggregator(cell_m=2.5, period=300)
    aggregator.add(CAMERA, START, [_ground(-3.0, 7.0, track=1), _image(0.9, 0.9)])
    aggregator.add(CAMERA, START + 1.25, [_ground(-3.0, 7.0, track=1)])
    aggregator.add(CAMERA, START + 300, [])
    assert body_issues("Movement", aggregator.snapshot()) == []
    assert body_issues("Movement", MovementAggregator([], 60, 1.0).snapshot()) == []
