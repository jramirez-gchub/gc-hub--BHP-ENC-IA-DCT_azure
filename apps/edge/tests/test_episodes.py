"""Episodes of non-compliance, in isolation: no bench, no clock, no files (the time is an argument)."""

from __future__ import annotations

import json
from typing import Any

import pytest

from hss_edge.contract import data_check
from hss_edge.contract.envelope import iso_to_epoch_ms
from hss_edge.episodes import (
    COMPLIANT_SEC,
    EXIT_SEC,
    MAX_EPISODE_SEC,
    MAX_OPEN,
    MAX_PATH_POINTS,
    MERGE_SEC,
    Box,
    Episodes,
    iou,
    near,
    thin,
)
from hss_edge.mapping import Person, epoch_to_iso

T0 = 1_797_022_300.0
FRAME = (1000, 500)
BOX: Box = (0.40, 0.30, 0.10, 0.40)  # foot point (0.45, 0.70) -> pixels (450, 350)


def finding(number: int = 1, kind: str = "casco") -> dict[str, Any]:
    return {
        "findingId": f"3f2b8c1e-5a7d-4e9b-8c3a-{number:012d}",
        "eventTypeId": "no_helmet" if kind == "casco" else "no_vest",
        "severity": "critical",
        "pointId": "P-11",
        "cameraId": "P-11-PAN-1",
        "zoneId": None,
        "capturedAt": epoch_to_iso(T0),
        "confidence": 0.5,
        "condition": "normal",
        "frame": {"width": FRAME[0], "height": FRAME[1]},
        "boxes": [{"kind": "person", "bbox": [400, 150, 100, 200]}],
        "anonymized": True,
        "anonymizedAt": "edge",
        "evidence": {"thumbnail": None, "clip": None},
        "status": "open",
        "closedAt": None,
        "modelVersion": "test",
    }


def seconds_of(iso: str) -> float:
    return iso_to_epoch_ms(iso) / 1000


def person(track: int, box: Box = BOX, helmet: str | None = "no", vest: str | None = "yes") -> Person:
    return Person(box, helmet, vest, track)


def moved(box: Box, dx: float = 0.0, dy: float = 0.0) -> Box:
    return (box[0] + dx, box[1] + dy, box[2], box[3])


def opened(
    episodes: Episodes, *, track: int = 7, kind: str = "casco", at: float = T0, box: Box = BOX, number: int = 1
) -> str:
    """What the source does with a bench event: admit it, then start the episode."""
    data = finding(number, kind)
    verdict = episodes.admit(kind, track, box, now=at, event_t=at, finding_id=data["findingId"])
    assert verdict == "new"
    episodes.start(kind, track, data, started_at=at, box=box, frame=FRAME)
    return str(data["findingId"])


def only(messages: list[dict[str, Any]]) -> dict[str, Any]:
    assert len(messages) == 1
    assert data_check("finding", messages[0]) == []
    return messages[0]


# ---------------------------------------------------------------- one episode per person


def test_the_first_event_opens_and_the_next_ones_of_the_same_track_open_nothing() -> None:
    episodes = Episodes()
    opened(episodes)
    assert len(episodes) == 1
    again = episodes.admit(
        "casco", 7, BOX, now=T0 + 1, event_t=T0 + 1, finding_id="b" * 8 + "-5a7d-4e9b-8c3a-1d2e3f4a5b6c"
    )
    assert again == "known"


def test_an_event_that_arrives_twice_is_the_same_episode() -> None:
    episodes = Episodes()
    fid = opened(episodes)
    assert episodes.admit("casco", 99, None, now=T0 + 1, event_t=T0, finding_id=fid) == "known"


def test_a_new_track_near_the_box_of_a_person_that_just_vanished_joins_the_episode() -> None:
    episodes = Episodes()
    opened(episodes)
    assert episodes.observe(T0 + 2, [person(7)]) == []
    assert episodes.observe(T0 + 6, []) == []  # the person is not in the frame any more
    # The tracker renumbers the person 4 s after it was last seen.
    verdict = episodes.admit("casco", 8, moved(BOX, 0.01), now=T0 + 6, event_t=T0 + 6, finding_id="x" * 36)
    assert verdict == "merged"
    assert len(episodes) == 1
    # The new track is the person now: it extends the episode.
    assert episodes.observe(T0 + 8, [person(8)]) == []
    assert episodes.admit("casco", 8, BOX, now=T0 + 8, event_t=T0 + 8, finding_id="y" * 36) == "known"


def test_a_new_track_far_from_the_box_is_another_person() -> None:
    episodes = Episodes()
    opened(episodes)
    far = moved(BOX, 0.4)
    assert episodes.admit("casco", 8, far, now=T0 + 3, event_t=T0 + 3, finding_id="x" * 36) == "new"


def test_a_new_track_after_the_merge_window_is_another_episode() -> None:
    episodes = Episodes()
    opened(episodes)
    late = T0 + MERGE_SEC + 0.5
    assert episodes.admit("casco", 8, BOX, now=late, event_t=late, finding_id="x" * 36) == "new"
    on_time = T0 + MERGE_SEC
    assert episodes.admit("casco", 8, BOX, now=on_time, event_t=on_time, finding_id="x" * 36) == "merged"


def test_a_new_track_beside_a_person_that_is_still_visible_is_another_person() -> None:
    episodes = Episodes()
    opened(episodes)
    episodes.observe(T0 + 2, [person(7)])  # the person of the episode is in the frame right now
    assert episodes.admit("casco", 8, moved(BOX, 0.02), now=T0 + 2, event_t=T0 + 2, finding_id="x" * 36) == "new"


def test_each_kind_has_its_own_episode() -> None:
    episodes = Episodes()
    opened(episodes, kind="casco", number=1)
    verdict = episodes.admit("chaleco", 7, BOX, now=T0 + 1, event_t=T0 + 1, finding_id="v" * 36)
    assert verdict == "new"
    episodes.start("chaleco", 7, finding(2, "chaleco"), started_at=T0 + 1, box=BOX, frame=FRAME)
    assert len(episodes) == 2


def test_a_renumbered_person_is_followed_from_the_observations_without_a_new_event() -> None:
    episodes = Episodes()
    opened(episodes)
    episodes.observe(T0 + 2, [person(7)])
    assert episodes.observe(T0 + 4, [person(11, moved(BOX, 0.02), helmet="no")]) == []
    assert episodes.observe(T0 + 6, [person(11, moved(BOX, 0.04))]) == []
    # The bench alarm of the new number comes later: nothing to send.
    assert episodes.admit("casco", 11, BOX, now=T0 + 6, event_t=T0 + 5, finding_id="z" * 36) == "known"
    assert episodes.merged == 1


def test_the_join_picks_the_nearest_of_two_candidates() -> None:
    episodes = Episodes()
    left, right = moved(BOX, -0.2), moved(BOX, 0.2)
    first = opened(episodes, track=1, box=left, number=1)
    second = opened(episodes, track=2, box=right, number=2)
    episodes.observe(T0 + 2, [])
    assert episodes.admit("casco", 3, moved(right, 0.01), now=T0 + 3, event_t=T0 + 3, finding_id="n" * 36) == "merged"
    closed = episodes.observe(T0 + 3 + EXIT_SEC, [])
    assert sorted(m["findingId"] for m in closed) == sorted([first, second])


# ---------------------------------------------------------------- near


def test_near_by_overlap_and_by_foot_distance() -> None:
    assert near(BOX, moved(BOX, 0.02), FRAME)
    assert not near(BOX, moved(BOX, 0.3), FRAME)
    # IoU under 0.3, feet 110 px apart: under 0.6 x the box height (0.6 x 200 px = 120 px), so near.
    close = (0.40, 0.62, 0.10, 0.30)
    assert iou(BOX, close) < 0.3
    assert near(BOX, close, FRAME)
    # Feet 130 px apart: not near.
    far = (0.40, 0.66, 0.10, 0.30)
    assert iou(BOX, far) < 0.3
    assert not near(BOX, far, FRAME)


# ---------------------------------------------------------------- closing


def test_the_episode_closes_when_the_person_is_compliant_for_5_seconds() -> None:
    episodes = Episodes()
    opened(episodes)
    assert episodes.observe(T0 + 2, [person(7)]) == []
    assert episodes.observe(T0 + 4, [person(7, helmet="yes")]) == []  # first sample with the item
    assert episodes.observe(T0 + 7, [person(7, helmet="yes")]) == []  # 3 s
    message = only(episodes.observe(T0 + 9, [person(7, helmet="yes")]))  # 5 s
    assert message["status"] == "closed"
    assert message["closedAt"] == epoch_to_iso(T0 + 4)
    assert COMPLIANT_SEC == 5.0
    # The path ends when the item was seen: the compliant seconds are not part of the episode.
    assert message["path"][-1]["at"] <= message["closedAt"]
    assert len(episodes) == 0


def test_the_compliant_count_starts_again_after_a_sample_without_the_item_or_unknown() -> None:
    episodes = Episodes()
    opened(episodes)
    episodes.observe(T0 + 2, [person(7, helmet="yes")])
    episodes.observe(T0 + 5, [person(7, helmet="no")])  # the helmet flickers
    assert episodes.observe(T0 + 8, [person(7, helmet="yes")]) == []
    episodes.observe(T0 + 10, [person(7, helmet=None)])  # unknown is not proof
    assert episodes.observe(T0 + 12, [person(7, helmet="yes")]) == []
    assert len(episodes) == 1
    message = only(episodes.observe(T0 + 17.5, [person(7, helmet="yes")]))
    assert message["closedAt"] == epoch_to_iso(T0 + 12)


def test_the_vest_episode_closes_with_the_vest_not_with_the_helmet() -> None:
    episodes = Episodes()
    opened(episodes, kind="chaleco")
    assert episodes.observe(T0 + 2, [person(7, helmet="yes", vest="no")]) == []
    assert episodes.observe(T0 + 9, [person(7, helmet="yes", vest="no")]) == []
    episodes.observe(T0 + 10, [person(7, helmet="no", vest="yes")])
    message = only(episodes.observe(T0 + 16, [person(7, helmet="no", vest="yes")]))
    assert message["eventTypeId"] == "no_vest"


def test_the_episode_closes_when_nobody_is_seen_for_15_seconds_and_closed_at_is_the_last_sighting() -> None:
    episodes = Episodes()
    opened(episodes)
    episodes.observe(T0 + 2, [person(7)])
    episodes.observe(T0 + 4, [person(7)])
    assert episodes.observe(T0 + 4 + EXIT_SEC - 1, []) == []
    message = only(episodes.observe(T0 + 4 + EXIT_SEC, []))
    assert message["closedAt"] == epoch_to_iso(T0 + 4)
    assert message["capturedAt"] == epoch_to_iso(T0)


def test_no_data_counts_as_nobody_seen() -> None:
    episodes = Episodes()
    opened(episodes)
    episodes.observe(T0 + 2, [person(7)])
    assert episodes.observe(T0 + 10, None) == []
    only(episodes.observe(T0 + 2 + EXIT_SEC, None))


def test_a_person_that_comes_back_later_is_a_new_episode() -> None:
    episodes = Episodes()
    first = opened(episodes)
    episodes.observe(T0 + 2, [person(7)])
    only(episodes.observe(T0 + 2 + EXIT_SEC, []))
    back = T0 + 60
    verdict = episodes.admit("casco", 7, BOX, now=back, event_t=back, finding_id="r" * 36)
    assert verdict == "new"
    assert first != "r" * 36
    episodes.start("casco", 7, finding(2), started_at=back, box=BOX, frame=FRAME)
    assert len(episodes) == 1


def test_an_older_alarm_of_the_bench_list_does_not_open_a_new_episode() -> None:
    episodes = Episodes()
    opened(episodes)
    episodes.observe(T0 + 2, [person(7, helmet="yes")])
    only(episodes.observe(T0 + 8, [person(7, helmet="yes")]))
    # The bench list still has an alarm of that track from before the item was seen.
    assert episodes.admit("casco", 7, BOX, now=T0 + 9, event_t=T0 + 1, finding_id="s" * 36) == "stale"
    # A later alarm is a new episode.
    assert episodes.admit("casco", 7, BOX, now=T0 + 20, event_t=T0 + 19, finding_id="t" * 36) == "new"
    assert episodes.stale == 1


def test_an_episode_closes_at_the_longest_length_and_a_new_one_may_open() -> None:
    episodes = Episodes()
    opened(episodes)
    for index in range(1, 11):
        episodes.observe(T0 + index * 1500, [person(7)])
    last = T0 + 10 * 1500
    assert len(episodes) == 0  # closed when it reached 4 h (MAX_EPISODE_SEC = 14400 s)
    assert MAX_EPISODE_SEC == 14_400
    assert last - T0 > MAX_EPISODE_SEC
    assert episodes.admit("casco", 7, BOX, now=last + 1, event_t=last + 1, finding_id="u" * 36) == "new"


def test_the_longest_episode_closes_at_the_last_sighting() -> None:
    episodes = Episodes()
    opened(episodes)
    episodes.observe(T0 + MAX_EPISODE_SEC - 2, [person(7)])
    message = only(episodes.observe(T0 + MAX_EPISODE_SEC, [person(7)]))
    assert message["closedAt"] == epoch_to_iso(T0 + MAX_EPISODE_SEC)


def test_too_many_open_episodes_are_refused_and_the_event_goes_without_episode() -> None:
    episodes = Episodes()
    for number in range(MAX_OPEN):
        box = ((number % 10) / 10, (number // 10) / 10, 0.01, 0.01)  # a grid: nobody is near anybody
        opened(episodes, track=number, number=number + 1, box=box)
    verdict = episodes.admit("casco", 999, (0.95, 0.95, 0.01, 0.01), now=T0, event_t=T0, finding_id="w" * 36)
    assert verdict == "full"


# ---------------------------------------------------------------- path


def test_the_path_follows_the_foot_point_in_pixels_of_the_frame() -> None:
    episodes = Episodes()
    opened(episodes)
    for index, dx in enumerate((0.1, 0.2, 0.3), start=1):
        episodes.observe(T0 + 2 * index, [person(7, moved(BOX, dx))])
    message = only(episodes.observe(T0 + 6 + EXIT_SEC, []))
    path = message["path"]
    assert [(p["x"], p["y"]) for p in path] == [(450, 350), (550, 350), (650, 350), (750, 350)]
    assert path[0]["at"] == epoch_to_iso(T0)
    assert [p["at"] for p in path] == sorted(p["at"] for p in path)
    assert all(0 <= p["x"] <= FRAME[0] and 0 <= p["y"] <= FRAME[1] for p in path)
    assert set(path[0]) == {"at", "x", "y"}


def test_points_closer_than_1_percent_of_the_width_are_not_added() -> None:
    episodes = Episodes()
    opened(episodes)
    episodes.observe(T0 + 2, [person(7, moved(BOX, 0.005))])  # 5 px, the limit is 10 px
    episodes.observe(T0 + 4, [person(7, moved(BOX, 0.012))])  # 12 px from the start: kept
    episodes.observe(T0 + 6, [person(7, moved(BOX, 0.013))])  # 1 px from the last one: dropped...
    message = only(episodes.observe(T0 + 6 + EXIT_SEC, []))
    assert [p["x"] for p in message["path"]] == [450, 462, 463]  # ...but the path ends where it was last seen


def test_the_path_is_thinned_evenly_to_600_points_and_keeps_both_ends() -> None:
    episodes = Episodes()
    opened(episodes, box=(0.0, 0.3, 0.02, 0.4))

    def box_at(index: int) -> Box:
        return (0.9 * ((index * 37) % 100) / 100, 0.3, 0.02, 0.4)  # always 300 px or more from the last one

    steps = 2000
    for index in range(1, steps + 1):
        episodes.observe(T0 + index, [person(7, box_at(index))])
    message = only(episodes.observe(T0 + steps + EXIT_SEC, []))
    path = message["path"]
    assert 300 < len(path) <= MAX_PATH_POINTS
    assert path[0]["x"] == 10
    assert path[-1]["x"] == round((box_at(steps)[0] + 0.01) * FRAME[0])
    assert path[-1]["at"] == epoch_to_iso(T0 + steps)
    times = [(path[i + 1]["at"], path[i]["at"]) for i in range(len(path) - 1)]
    assert all(a > b for a, b in times)  # chronological
    seconds = sorted(seconds_of(a) - seconds_of(b) for a, b in times)
    assert seconds[-1] <= 2 * seconds[len(seconds) // 2]  # evenly spread over the whole episode, no hole


def test_thin_keeps_the_first_and_the_last_point() -> None:
    points = [(float(i), i, i) for i in range(601)]
    thinned = thin(points)
    assert thinned[0] == points[0] and thinned[-1] == points[-1]
    assert len(thinned) == 301
    assert thin([]) == []


def test_an_episode_that_was_never_seen_again_still_sends_its_start_point() -> None:
    episodes = Episodes()
    opened(episodes)
    message = only(episodes.observe(T0 + EXIT_SEC, []))
    assert [(p["x"], p["y"]) for p in message["path"]] == [(450, 350)]


def test_an_event_without_a_box_has_no_path() -> None:
    episodes = Episodes()
    data = finding()
    assert episodes.admit("casco", 7, None, now=T0, event_t=T0, finding_id=data["findingId"]) == "new"
    episodes.start("casco", 7, data, started_at=T0, box=None, frame=FRAME)
    message = only(episodes.observe(T0 + EXIT_SEC, []))
    assert "path" not in message


# ---------------------------------------------------------------- restart


def test_snapshot_and_restore_resume_an_episode_without_any_track_number() -> None:
    episodes = Episodes()
    fid = opened(episodes, track=424242)
    episodes.observe(T0 + 2, [person(424242, moved(BOX, 0.1))])
    saved = json.dumps(episodes.snapshot())
    assert "424242" not in saved and "tracks" not in saved and "track" not in saved.lower()

    resumed = Episodes()
    assert resumed.restore(json.loads(saved), T0 + 6) == []  # seen 4 s ago: it resumes
    assert len(resumed) == 1 and resumed.has(fid)
    # The person is back with another number, near the last box.
    assert resumed.observe(T0 + 8, [person(5, moved(BOX, 0.12))]) == []
    assert len(resumed) == 1
    message = only(resumed.observe(T0 + 8 + EXIT_SEC, []))
    assert message["findingId"] == fid
    assert message["path"][-1]["x"] == 570


def test_restore_closes_an_episode_not_seen_for_15_seconds_or_more() -> None:
    episodes = Episodes()
    fid = opened(episodes)
    episodes.observe(T0 + 2, [person(7)])
    resumed = Episodes()
    message = only(resumed.restore(episodes.snapshot(), T0 + 2 + EXIT_SEC))
    assert message["findingId"] == fid and message["closedAt"] == epoch_to_iso(T0 + 2)
    assert len(resumed) == 0


def test_a_closed_episode_stays_in_the_file_until_the_agent_takes_it() -> None:
    episodes = Episodes()
    fid = opened(episodes)
    only(episodes.observe(T0 + EXIT_SEC, []))
    saved = episodes.snapshot()
    assert [entry["findingId"] for entry in saved["episodes"]] == [fid]
    # A restart before the agent took the message sends it again (the cloud answers `repeated`).
    again = Episodes()
    assert only(again.restore(saved, T0 + 100))["findingId"] == fid
    episodes.release([fid])
    assert episodes.snapshot()["episodes"] == []
    assert episodes.changed


@pytest.mark.parametrize(
    "mutate",
    [
        lambda raw: {**raw, "version": 2},
        lambda raw: {**raw, "episodes": "x"},
        lambda raw: {**raw, "episodes": [{**raw["episodes"][0], "kind": "zona"}]},
        lambda raw: {**raw, "episodes": [{**raw["episodes"][0], "findingId": "3f2b8c1e-5a7d-4e9b-8c3a-ffffffffffff"}]},
        lambda raw: {**raw, "episodes": [{**raw["episodes"][0], "lastSeen": "now"}]},
        lambda raw: {**raw, "episodes": [{**raw["episodes"][0], "box": [2, 0, 1, 1]}]},
        lambda raw: {**raw, "episodes": [{**raw["episodes"][0], "frame": [0, 10]}]},
        lambda raw: {**raw, "episodes": [{**raw["episodes"][0], "path": [[T0, 5000, 1]]}]},
        lambda raw: {**raw, "episodes": [{**raw["episodes"][0], "path": [[T0, 1.5, 1]]}]},
        lambda raw: {**raw, "episodes": [{**raw["episodes"][0], "finding": {**finding(), "status": "closed"}}]},
        lambda raw: {**raw, "episodes": [{**raw["episodes"][0], "finding": {**finding(), "trackId": 4}}]},
        lambda raw: {**raw, "episodes": [7]},
    ],
)
def test_a_file_that_is_not_trusted_is_refused_whole(mutate: Any) -> None:
    episodes = Episodes()
    opened(episodes)
    raw = mutate(episodes.snapshot())
    with pytest.raises(ValueError, match=r"."):
        Episodes().restore(raw, T0 + 2)


def test_restore_refuses_a_file_that_is_not_an_object() -> None:
    with pytest.raises(ValueError, match="unexpected content"):
        Episodes().restore([], T0)
