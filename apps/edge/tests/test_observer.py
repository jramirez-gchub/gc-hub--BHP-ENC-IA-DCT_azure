"""PPE observations per zone and period (observer.py)."""

from __future__ import annotations

import json
from typing import Any

from hss_edge.contract import data_check
from hss_edge.mapping import Person, parse_people
from hss_edge.observer import FULL_FRAME, MAX_TRACKS_PER_ZONE, ObservedZone, Observer, inside, observed_zones

from fake_bench import fixture

# 2026-12-11T20:50:00Z, a multiple of 60 s and of 300 s.
BOUNDARY = 1_797_022_200.0
ZONE = [ObservedZone("Z-P11-MON")]


def _observer(period: int = 60, sample: float = 10.0) -> Observer:
    observer = Observer("P-11", ZONE, period, sample)
    observer.start(BOUNDARY - 5)
    assert observer.period_start == BOUNDARY
    return observer


def _fill(observer: Observer, people: list[Person] | None, start: float, end: float, step: float = 10.0) -> None:
    t = start
    while t < end:
        observer.sample(t, people)
        t += step


def test_zones_come_from_the_monitoring_zones_of_the_camera(inventory: dict[str, Any]) -> None:
    assert observed_zones(inventory, "P-11-PAN-1") == ZONE
    assert observed_zones(inventory, "P-11-PTZ-1") == []
    inventory["zones"][0]["activeEventTypeIds"] = ["restricted_zone_entry"]
    assert observed_zones(inventory, "P-11-PAN-1") == []


def test_a_period_counts_each_person_once_with_its_marks() -> None:
    observer = _observer()
    people = parse_people(fixture("observations"))
    observer.sample(BOUNDARY - 1, people)  # before the first boundary: the partial period is ignored
    assert observer.close_due(BOUNDARY + 59) == []
    _fill(observer, people, BOUNDARY, BOUNDARY + 60)
    (message,) = observer.close_due(BOUNDARY + 60)
    assert data_check("obs", message) == []
    assert message == {
        "pointId": "P-11",
        "zoneId": "Z-P11-MON",
        "periodStart": "2026-12-11T20:50:00.000Z",
        "periodEnd": "2026-12-11T20:51:00.000Z",
        "condition": "normal",
        "observations": 4,
        "compliant": 1,
        "noHelmet": 2,
        "noVest": 2,
        "dataGap": False,
    }
    assert "track" not in json.dumps(message)


def test_marks_are_cleared_when_the_period_closes() -> None:
    observer = _observer()
    _fill(observer, parse_people(fixture("observations")), BOUNDARY, BOUNDARY + 60)
    observer.close_due(BOUNDARY + 60)
    _fill(observer, [], BOUNDARY + 60, BOUNDARY + 120)
    (message,) = observer.close_due(BOUNDARY + 120)
    assert (message["observations"], message["compliant"], message["dataGap"]) == (0, 0, False)
    assert message["periodStart"] == "2026-12-11T20:51:00.000Z"


def test_a_missing_item_in_any_sample_is_a_breach() -> None:
    observer = _observer()
    good = Person((0.1, 0.5, 0.1, 0.3), "yes", "yes", 7)
    bad = Person((0.1, 0.5, 0.1, 0.3), "no", "yes", 7)
    _fill(observer, [good], BOUNDARY, BOUNDARY + 50)
    observer.sample(BOUNDARY + 50, [bad])
    (message,) = observer.close_due(BOUNDARY + 60)
    assert (message["observations"], message["compliant"], message["noHelmet"]) == (1, 0, 1)


def test_unknown_states_count_as_observation_only() -> None:
    observer = _observer()
    _fill(observer, [Person((0.1, 0.5, 0.1, 0.3), None, "yes", 1)], BOUNDARY, BOUNDARY + 60)
    (message,) = observer.close_due(BOUNDARY + 60)
    assert (message["observations"], message["compliant"], message["noHelmet"], message["noVest"]) == (1, 0, 0, 0)


def test_people_without_a_track_number_are_not_counted() -> None:
    observer = _observer()
    _fill(observer, [Person((0.1, 0.5, 0.1, 0.3), "yes", "yes", None)], BOUNDARY, BOUNDARY + 60)
    (message,) = observer.close_due(BOUNDARY + 60)
    assert message["observations"] == 0


def test_a_sample_without_data_flags_a_gap() -> None:
    observer = _observer()
    _fill(observer, [], BOUNDARY, BOUNDARY + 50)
    observer.sample(BOUNDARY + 50, None)
    (message,) = observer.close_due(BOUNDARY + 60)
    assert message["dataGap"] is True


def test_low_coverage_flags_a_gap() -> None:
    observer = _observer()
    observer.sample(BOUNDARY + 10, [])
    observer.sample(BOUNDARY + 20, [])
    (message,) = observer.close_due(BOUNDARY + 60)
    assert message["dataGap"] is True


def test_a_late_close_flags_a_gap_and_skips_missed_periods() -> None:
    observer = _observer()
    _fill(observer, [], BOUNDARY, BOUNDARY + 60)
    (message,) = observer.close_due(BOUNDARY + 200)
    assert message["dataGap"] is True
    assert observer.period_start == BOUNDARY + 180
    assert data_check("obs", message) == []


def test_period_of_5_minutes_is_valid() -> None:
    observer = Observer("P-11", ZONE, 300, 2.0)
    observer.start(BOUNDARY - 1)
    _fill(observer, parse_people(fixture("observations")), BOUNDARY, BOUNDARY + 300, step=2.0)
    (message,) = observer.close_due(BOUNDARY + 300)
    assert data_check("obs", message) == []
    assert message["periodEnd"] == "2026-12-11T20:55:00.000Z"


def test_point_in_polygon() -> None:
    lower_half = ((0.0, 0.5), (1.0, 0.5), (1.0, 1.0), (0.0, 1.0))
    assert inside(lower_half, 0.5, 0.9)
    assert not inside(lower_half, 0.5, 0.3)
    assert inside(FULL_FRAME, 1.0, 1.0)
    assert not inside(FULL_FRAME, 1.01, 0.5)
    observer = Observer("P-11", [ObservedZone("Z-P11-MON", lower_half)], 60, 10.0)
    observer.start(BOUNDARY - 1)
    upper = Person((0.5, 0.1, 0.05, 0.2), "yes", "yes", 4)  # feet at y = 0.3
    _fill(observer, [upper], BOUNDARY, BOUNDARY + 60)
    (message,) = observer.close_due(BOUNDARY + 60)
    assert message["observations"] == 0


def test_distinct_tracks_per_period_have_a_bound() -> None:
    # A bench that sends new track numbers at every sample: the marks of a period stay bounded, the period is flagged.
    observer = _observer()
    t = BOUNDARY
    track = 0
    while t < BOUNDARY + 60:
        people = [Person((0.1, 0.5, 0.1, 0.3), "yes", "yes", track + i) for i in range(200)]
        observer.sample(t, people)
        track += 200
        t += 10
    assert observer.capped == 6 * 200 - MAX_TRACKS_PER_ZONE
    (message,) = observer.close_due(BOUNDARY + 60)
    assert message["observations"] == MAX_TRACKS_PER_ZONE
    assert message["dataGap"] is True
    assert data_check("obs", message) == []
    # The next period starts empty and without the flag.
    assert observer.capped == 0
    _fill(observer, [Person((0.1, 0.5, 0.1, 0.3), "yes", "yes", 1)], BOUNDARY + 60, BOUNDARY + 120)
    (message,) = observer.close_due(BOUNDARY + 120)
    assert (message["observations"], message["dataGap"]) == (1, False)


def test_a_known_track_still_counts_when_the_zone_is_full() -> None:
    observer = _observer()
    known = [Person((0.1, 0.5, 0.1, 0.3), "yes", "yes", i) for i in range(MAX_TRACKS_PER_ZONE)]
    observer.sample(BOUNDARY, known)
    observer.sample(BOUNDARY + 10, [Person((0.1, 0.5, 0.1, 0.3), "no", "yes", 0)])
    _fill(observer, [], BOUNDARY + 20, BOUNDARY + 60)
    (message,) = observer.close_due(BOUNDARY + 60)
    assert (message["observations"], message["noHelmet"], message["dataGap"]) == (MAX_TRACKS_PER_ZONE, 1, False)


# ---------------------------------------------------------------- occupancy (ADR 0034)

FRAME = (1280, 720)


def _person(x: float, y: float, track: int | None = 1, w: float = 0.06, h: float = 0.3) -> Person:
    return Person((x, y, w, h), "yes", "yes", track)


def test_the_occupancy_counts_the_foot_points_in_a_32_x_10_grid() -> None:
    observer = Observer("P-11", ZONE, 60, 10.0, camera_id="P-11-PAN-1")
    observer.start(BOUNDARY - 5)
    # Feet at (0.5, 0.8): column 16, row 8. A person without a track number counts too (nobody is told apart).
    people = [_person(0.47, 0.5), _person(0.47, 0.5, track=2), _person(0.47, 0.5, track=None), _person(0.0, 0.0)]
    _fill_frame(observer, people, BOUNDARY, BOUNDARY + 60)
    (message,) = observer.close_due(BOUNDARY + 60)
    assert data_check("obs", message) == []
    occupancy = message["occupancy"]
    assert (occupancy["cameraId"], occupancy["cols"], occupancy["rows"]) == ("P-11-PAN-1", 32, 10)
    assert occupancy["frame"] == {"width": 1280, "height": 720}
    cells = occupancy["cells"]
    assert len(cells) == 320
    assert cells[8 * 32 + 16] == 3 * 6  # 3 people, 6 samples
    assert cells[0 * 32 + 0] == 0 and cells[3 * 32 + 0] == 6  # feet of the person at the corner: (0.03, 0.3)
    assert sum(cells) == 4 * 6
    assert "track" not in json.dumps(message)


def _fill_frame(observer: Observer, people: list[Person] | None, start: float, end: float) -> None:
    t = start
    while t < end:
        observer.sample(t, people, FRAME)
        t += 10.0


def test_the_occupancy_cell_of_a_foot_on_the_edge_of_the_frame_stays_inside_the_grid() -> None:
    observer = Observer("P-11", ZONE, 60, 10.0, camera_id="P-11-PAN-1")
    observer.start(BOUNDARY - 5)
    # The feet of this person are at (1.0, 1.0): the last cell, not one past it.
    _fill_frame(observer, [_person(0.97, 0.7)], BOUNDARY, BOUNDARY + 60)
    (message,) = observer.close_due(BOUNDARY + 60)
    assert message["occupancy"]["cells"][-1] == 6
    assert data_check("obs", message) == []


def test_the_occupancy_goes_in_the_message_of_the_first_zone_of_the_camera_only() -> None:
    zones = [ObservedZone("Z-P11-MON"), ObservedZone("Z-P11-MON2")]
    observer = Observer("P-11", zones, 60, 10.0, camera_id="P-11-PAN-1")
    observer.start(BOUNDARY - 5)
    _fill_frame(observer, [_person(0.47, 0.5)], BOUNDARY, BOUNDARY + 60)
    first, second = observer.close_due(BOUNDARY + 60)
    assert sum(first["occupancy"]["cells"]) == 6
    assert "occupancy" not in second


def test_the_occupancy_starts_from_zero_each_period_and_skips_a_sample_without_data() -> None:
    observer = Observer("P-11", ZONE, 60, 10.0, camera_id="P-11-PAN-1")
    observer.start(BOUNDARY - 5)
    _fill_frame(observer, [_person(0.47, 0.5)], BOUNDARY, BOUNDARY + 60)
    (first,) = observer.close_due(BOUNDARY + 60)
    assert sum(first["occupancy"]["cells"]) == 6
    _fill_frame(observer, None, BOUNDARY + 60, BOUNDARY + 120)  # the bench gave nothing
    (second,) = observer.close_due(BOUNDARY + 120)
    assert second["dataGap"] is True
    assert sum(second["occupancy"]["cells"]) == 0


def test_without_a_camera_or_a_frame_there_is_no_occupancy() -> None:
    without_camera = Observer("P-11", ZONE, 60, 10.0)
    without_camera.start(BOUNDARY - 5)
    _fill_frame(without_camera, [_person(0.47, 0.5)], BOUNDARY, BOUNDARY + 60)
    (message,) = without_camera.close_due(BOUNDARY + 60)
    assert "occupancy" not in message
    without_frame = Observer("P-11", ZONE, 60, 10.0, camera_id="P-11-PAN-1")
    without_frame.start(BOUNDARY - 5)
    _fill(without_frame, [_person(0.47, 0.5)], BOUNDARY, BOUNDARY + 60)  # no frame given
    (message,) = without_frame.close_due(BOUNDARY + 60)
    assert "occupancy" not in message
