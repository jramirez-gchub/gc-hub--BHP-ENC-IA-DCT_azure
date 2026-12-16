"""Episodes of non-compliance: ONE finding per episode of one person (ADR 0034).

The bench re-arms an alarm after 1 s and its tracker renumbers people, so an office with 6 people without helmets
made a new finding every few seconds. An episode is the time one person lacks one item (helmet or vest). The first
bench event of the episode opens the finding (`open`); the episode closes it later with the same message plus
`closedAt` and `path`. Everything here is pure: the caller gives the time (`now`, epoch seconds) and the people.

Rules:
- A bench event for a track that is already in an open episode of the same kind opens nothing. A NEW track opens
  nothing either when its box is near the last box of an open episode of that kind whose tracks vanished at most
  `MERGE_SEC` ago (the tracker renumbered the person). Near: IoU >= `NEAR_IOU`, or the foot points are at most
  `NEAR_FOOT` x the box height apart (measured in pixels). The same join runs on the people of each observation.
- While a track of the episode is visible, the episode extends `last_seen` and appends the foot point (bottom centre
  of the box) to the path, in pixels of the frame of the finding: at most 1 point per cycle, none closer than
  `DEDUPE_FRACTION` of the width to the last one, at most `MAX_PATH_POINTS` (thinned evenly).
- Close: the item is seen `yes` without a break for `COMPLIANT_SEC` (`closedAt` is the first `yes`); or no track of the
  episode is seen for `EXIT_SEC` (`closedAt` is the last time it was seen); or the episode lasts `MAX_EPISODE_SEC`
  (a new one may open). A person who comes back later is a new episode. Each kind has its own episode.
- The closed message is the open finding again, with `status` `closed`, `closedAt` and `path` (only the points up to
  `closedAt`). The cloud accepts it for the same `findingId`.

PRIVACY (ADR 0034): the track numbers live only in memory (`Episode.tracks`, `recent`): they are never logged, sent or
saved. `episodes.json` holds the finding, the box, the times and the path, which is what is sent anyway. The path is the
route of the one person of the finding, only while the episode lasts. Nothing links one episode to another.
Pending validation with the tower owner and the client before production use.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from .contract import data_check
from .mapping import MAX_EPOCH_S, MIN_EPOCH_S, Person, epoch_to_iso

Box = tuple[float, float, float, float]
Verdict = Literal["new", "known", "merged", "stale", "full"]

# Bench event kind -> field of `/api/observations` that says if the person has the item.
STATE_OF_KIND: Mapping[str, str] = {"casco": "helmet", "chaleco": "vest"}

MERGE_SEC = 8.0
COMPLIANT_SEC = 5.0
EXIT_SEC = 15.0
MAX_EPISODE_SEC = 4 * 3600.0
NEAR_IOU = 0.3
NEAR_FOOT = 0.6
DEDUPE_FRACTION = 0.01
MAX_PATH_POINTS = 600
# Bounds (AGENTS.md 4.19). An event over `MAX_OPEN` goes out as a finding without episode.
MAX_OPEN = 100
MAX_TRACKS_PER_EPISODE = 8
MAX_RECENT = 400
# A closed episode remembers its tracks this long, to drop the older events of the bench list that still arrive.
RECENT_SEC = 60.0
MAX_FILE_BYTES = 8 * 1024 * 1024
FILE_VERSION = 1


@dataclass
class Episode:
    finding_id: str
    kind: str
    started_at: float
    last_seen: float
    # Last box of the person (normalized) and the frame of the finding (pixels).
    box: Box
    frame: tuple[int, int]
    # The open finding as it was sent. The closed message copies it.
    finding: dict[str, Any]
    # (time, x, y) in pixels of `frame`, oldest first.
    path: list[tuple[float, int, int]] = field(default_factory=list)
    # One point in `stride` is kept (it doubles each time the path is thinned, so the points stay evenly spread).
    stride: int = 1
    skipped: int = 0
    # The last foot point, kept or not: it ends the path when the episode closes.
    latest: tuple[float, int, int] | None = None
    # In memory only. Never sent, logged or saved.
    tracks: list[int] = field(default_factory=list, repr=False)
    compliant_since: float | None = None
    seen_now: bool = False
    # Set when closed, until `release`.
    closed_at: float | None = None


def iou(a: Box, b: Box) -> float:
    left, top = max(a[0], b[0]), max(a[1], b[1])
    right, bottom = min(a[0] + a[2], b[0] + b[2]), min(a[1] + a[3], b[1] + b[3])
    inner = max(0.0, right - left) * max(0.0, bottom - top)
    union = a[2] * a[3] + b[2] * b[3] - inner
    return inner / union if union > 0 else 0.0


def foot(box: Box) -> tuple[float, float]:
    """Bottom centre of a normalized box."""
    return box[0] + box[2] / 2, box[1] + box[3]


def foot_distance_px(a: Box, b: Box, frame: tuple[int, int]) -> float:
    (ax, ay), (bx, by) = foot(a), foot(b)
    return math.hypot((ax - bx) * frame[0], (ay - by) * frame[1])


def near(reference: Box, other: Box, frame: tuple[int, int]) -> bool:
    """`other` is the same person as `reference`: boxes that overlap, or feet that are close compared to the height."""
    if iou(reference, other) >= NEAR_IOU:
        return True
    return foot_distance_px(reference, other, frame) <= NEAR_FOOT * reference[3] * frame[1]


def foot_pixels(box: Box, frame: tuple[int, int]) -> tuple[int, int]:
    x, y = foot(box)
    return min(max(round(x * frame[0]), 0), frame[0]), min(max(round(y * frame[1]), 0), frame[1])


def thin(path: list[tuple[float, int, int]]) -> list[tuple[float, int, int]]:
    """Drop every other point, keeping the first and the last: the path keeps its shape over its whole length."""
    return [*path[:-1:2], path[-1]] if path else path


class Episodes:
    def __init__(self) -> None:
        self._open: dict[str, Episode] = {}
        # Closed episodes whose message the agent has not taken yet. Saved, so a crash does not lose the message.
        self._closing: dict[str, Episode] = {}
        # (kind, track) -> time the episode of that track closed. In memory only.
        self._recent: dict[tuple[str, int], float] = {}
        self.changed = False
        self.merged = 0
        self.stale = 0
        self.refused = 0

    # ------------------------------------------------------------------ queries

    def __len__(self) -> int:
        return len(self._open)

    def has(self, finding_id: str) -> bool:
        return finding_id in self._open or finding_id in self._closing

    # ------------------------------------------------------------------ events of the bench

    def admit(self, kind: str, track: int, box: Box | None, *, now: float, event_t: float, finding_id: str) -> Verdict:
        """What a bench event does: `new` opens an episode (call `start`); `known`, `merged` and `stale` open nothing;
        `full` means too many open episodes (the caller sends the finding without episode)."""
        if self.has(finding_id):
            return "known"  # the same event again (a restart): the finding was already sent
        if any(episode.kind == kind and track in episode.tracks for episode in self._open.values()):
            return "known"
        closed_at = self._recent.get((kind, track))
        if closed_at is not None and event_t <= closed_at:
            self.stale += 1
            return "stale"
        if box is not None:
            joined = self._match(kind, box, now)
            if joined is not None:
                self._adopt(joined, track)
                self.merged += 1
                return "merged"
        return "new" if len(self._open) < MAX_OPEN else "full"

    def start(
        self,
        kind: str,
        track: int,
        finding: dict[str, Any],
        *,
        started_at: float,
        box: Box | None,
        frame: tuple[int, int],
    ) -> None:
        """Open the episode of an event that `admit` called `new`. `finding` is the open finding that was queued."""
        box = box if box is not None else (0.0, 0.0, 0.0, 0.0)
        episode = Episode(finding["findingId"], kind, started_at, started_at, box, frame, dict(finding), tracks=[track])
        if box[2] > 0 and box[3] > 0:
            self._append_point(episode, started_at, box)
        self._open[episode.finding_id] = episode
        self.changed = True

    # ------------------------------------------------------------------ people of the observations

    def observe(self, now: float, people: Sequence[Person] | None) -> list[dict[str, Any]]:
        """One sample of the people (`None`: no usable data). Returns the closed finding messages, oldest first."""
        for episode in self._open.values():
            episode.seen_now = False
        if people is not None:
            by_track = {person.track_id: person for person in people if person.track_id is not None}
            for episode in self._open.values():
                visible = [by_track[track] for track in episode.tracks if track in by_track]
                if visible:
                    self._see(episode, visible, now)
            self._adopt_new_tracks(people, by_track, now)
        closed = [message for episode in list(self._open.values()) if (message := self._close_if_due(episode, now))]
        self._forget_recent(now)
        return closed

    def _adopt_new_tracks(self, people: Sequence[Person], by_track: Mapping[int, Person], now: float) -> None:
        """The tracker renumbered a person without the item: its new track joins the episode that just lost its own."""
        for person in people:
            track = person.track_id
            if track is None:
                continue
            for kind, attribute in STATE_OF_KIND.items():
                if getattr(person, attribute) != "no":
                    continue
                if any(kind == e.kind and track in e.tracks for e in self._open.values()):
                    continue
                episode = self._match(kind, person.bbox, now)
                if episode is not None:
                    self._adopt(episode, track)
                    self.merged += 1
                    self._see(episode, [by_track[track]], now)

    def _match(self, kind: str, box: Box, now: float) -> Episode | None:
        """The open episode of `kind` that lost its tracks at most `MERGE_SEC` ago and whose last box is near `box`."""
        best: tuple[float, float] | None = None
        found: Episode | None = None
        for episode in self._open.values():
            if episode.kind != kind or episode.seen_now or not 0 <= now - episode.last_seen <= MERGE_SEC:
                continue
            if not near(episode.box, box, episode.frame):
                continue
            score = (-iou(episode.box, box), foot_distance_px(episode.box, box, episode.frame))
            if best is None or score < best:
                best, found = score, episode
        return found

    @staticmethod
    def _adopt(episode: Episode, track: int) -> None:
        episode.tracks.append(track)
        del episode.tracks[:-MAX_TRACKS_PER_EPISODE]

    def _see(self, episode: Episode, visible: Sequence[Person], now: float) -> None:
        episode.last_seen = now
        episode.seen_now = True
        person = visible[0]
        episode.box = person.bbox
        self._append_point(episode, now, person.bbox)
        states = [getattr(p, STATE_OF_KIND[episode.kind]) for p in visible]
        if all(state == "yes" for state in states):
            if episode.compliant_since is None:
                episode.compliant_since = now
        else:
            # `no` or unknown: the item is not proven, so the count of the compliant seconds starts again.
            episode.compliant_since = None

    def _append_point(self, episode: Episode, at: float, box: Box) -> None:
        x, y = foot_pixels(box, episode.frame)
        if episode.latest is not None and at < episode.latest[0]:
            return
        episode.latest = (at, x, y)
        if episode.path:
            _, last_x, last_y = episode.path[-1]
            if math.hypot(x - last_x, y - last_y) < DEDUPE_FRACTION * episode.frame[0]:
                return
        episode.skipped += 1
        if episode.skipped < episode.stride:
            return
        episode.skipped = 0
        episode.path.append((at, x, y))
        if len(episode.path) > MAX_PATH_POINTS:
            episode.path = thin(episode.path)
            episode.stride *= 2

    # ------------------------------------------------------------------ closing

    def _close_if_due(self, episode: Episode, now: float) -> dict[str, Any] | None:
        closed_at: float
        since = episode.compliant_since
        if since is not None and episode.last_seen - since >= COMPLIANT_SEC:
            closed_at = since
        elif now - episode.last_seen >= EXIT_SEC or now - episode.started_at >= MAX_EPISODE_SEC:
            closed_at = episode.last_seen
        else:
            return None
        return self._close(episode, closed_at)

    def _close(self, episode: Episode, closed_at: float) -> dict[str, Any]:
        # `closedAt` never goes before the start of the episode (the event time).
        episode.closed_at = max(closed_at, episode.started_at)
        del self._open[episode.finding_id]
        self._closing[episode.finding_id] = episode
        self.changed = True
        for track in episode.tracks:
            self._recent[(episode.kind, track)] = episode.closed_at
        episode.tracks = []
        return self.closed_message(episode)

    @staticmethod
    def closed_message(episode: Episode) -> dict[str, Any]:
        closed_at = episode.closed_at if episode.closed_at is not None else episode.last_seen
        message = {**episode.finding, "status": "closed", "closedAt": epoch_to_iso(closed_at)}
        points = [point for point in episode.path if point[0] <= closed_at]
        latest = episode.latest
        if latest is not None and latest[0] <= closed_at and (not points or points[-1][1:] != latest[1:]):
            # The path ends where the person was last seen, even if that point was skipped or too close to the last one.
            if len(points) >= MAX_PATH_POINTS:
                points.pop()
            points.append(latest)
        path = [{"at": epoch_to_iso(at), "x": x, "y": y} for at, x, y in points]
        if path:
            message["path"] = path
        return message

    def release(self, finding_ids: Sequence[str]) -> None:
        """The agent took these closed messages: they no longer need to survive a restart."""
        for finding_id in finding_ids:
            if self._closing.pop(finding_id, None) is not None:
                self.changed = True

    def _forget_recent(self, now: float) -> None:
        for key, closed_at in list(self._recent.items()):
            if now - closed_at > RECENT_SEC:
                del self._recent[key]
        excess = len(self._recent) - MAX_RECENT
        for key in list(self._recent)[: max(excess, 0)]:
            del self._recent[key]

    # ------------------------------------------------------------------ restart

    def snapshot(self) -> dict[str, Any]:
        """What survives a restart: the finding, the times, the last box and the path. Never a track number."""
        entries = [self._entry(episode) for episode in (*self._open.values(), *self._closing.values())]
        return {"version": FILE_VERSION, "episodes": entries}

    @staticmethod
    def _entry(episode: Episode) -> dict[str, Any]:
        return {
            "findingId": episode.finding_id,
            "kind": episode.kind,
            "startedAt": episode.started_at,
            "lastSeen": episode.last_seen,
            "closedAt": episode.closed_at,
            "box": list(episode.box),
            "frame": list(episode.frame),
            "finding": episode.finding,
            "path": [[at, x, y] for at, x, y in episode.path],
            "stride": episode.stride,
        }

    def restore(self, raw: object, now: float) -> list[dict[str, Any]]:
        """Load a saved snapshot. Returns the closed messages to send: the episodes that were closing, and the ones
        not seen for `EXIT_SEC` or more. The others resume without tracks: a person near the last box that appears in
        `MERGE_SEC` joins them, otherwise they close after `EXIT_SEC`. Raises `ValueError` for an untrusted file."""
        if (
            not isinstance(raw, Mapping)
            or raw.get("version") != FILE_VERSION
            or not isinstance(raw.get("episodes"), list)
        ):
            raise ValueError("unexpected content")
        loaded = [self._load_entry(item) for item in raw["episodes"][: MAX_OPEN * 2]]
        messages: list[dict[str, Any]] = []
        for episode in loaded:
            episode.last_seen = min(episode.last_seen, now)
            if episode.closed_at is not None:
                self._closing[episode.finding_id] = episode
                messages.append(self.closed_message(episode))
            elif now - episode.last_seen >= EXIT_SEC:
                self._open[episode.finding_id] = episode
                messages.append(self._close(episode, episode.last_seen))
            elif len(self._open) < MAX_OPEN:
                self._open[episode.finding_id] = episode
        self.changed = True
        return messages

    @staticmethod
    def _load_entry(item: object) -> Episode:
        if not isinstance(item, Mapping):
            raise ValueError("entry")
        fid, kind, finding = item.get("findingId"), item.get("kind"), item.get("finding")
        started, seen, closed = item.get("startedAt"), item.get("lastSeen"), item.get("closedAt")
        if (
            not isinstance(fid, str)
            or kind not in STATE_OF_KIND
            or not isinstance(finding, dict)
            or finding.get("findingId") != fid
            or finding.get("status") != "open"
            or data_check("finding", finding)
        ):
            raise ValueError("entry")
        times = [value for value in (started, seen, closed) if value is not None]
        if started is None or seen is None or any(not _epoch(value) for value in times):
            raise ValueError("entry")
        box, frame = _box(item.get("box")), _frame(item.get("frame"))
        path = _path(item.get("path"), frame)
        stride = item.get("stride", 1)
        if isinstance(stride, bool) or not isinstance(stride, int) or not 1 <= stride <= 2**30:
            raise ValueError("entry")
        episode = Episode(fid, str(kind), float(started), float(seen), box, frame, dict(finding), path, stride=stride)
        episode.latest = path[-1] if path else None
        episode.closed_at = None if closed is None else float(closed)
        message = Episodes.closed_message(episode)
        if data_check("finding", message):
            raise ValueError("entry")
        return episode


def _epoch(value: object) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(value)
        and MIN_EPOCH_S <= value <= MAX_EPOCH_S
    )


def _number(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("number")
    return float(value)


def _box(value: object) -> Box:
    if not isinstance(value, list) or len(value) != 4:
        raise ValueError("box")
    x, y, w, h = (_number(item) for item in value)
    if not (0 <= x <= 1 and 0 <= y <= 1 and 0 <= w <= 1 and 0 <= h <= 1):
        raise ValueError("box")
    return x, y, w, h


def _frame(value: object) -> tuple[int, int]:
    if not isinstance(value, list) or len(value) != 2:
        raise ValueError("frame")
    sides = []
    for side in value:
        if isinstance(side, bool) or not isinstance(side, int) or not 1 <= side <= 16384:
            raise ValueError("frame")
        sides.append(side)
    return sides[0], sides[1]


def _path(value: object, frame: tuple[int, int]) -> list[tuple[float, int, int]]:
    if not isinstance(value, list) or len(value) > MAX_PATH_POINTS:
        raise ValueError("path")
    path: list[tuple[float, int, int]] = []
    for item in value:
        if not isinstance(item, list) or len(item) != 3:
            raise ValueError("path")
        at, x, y = item
        if (
            not _epoch(at)
            or isinstance(x, bool)
            or isinstance(y, bool)
            or not isinstance(x, int)
            or not isinstance(y, int)
        ):
            raise ValueError("path")
        if not (0 <= x <= frame[0] and 0 <= y <= frame[1]):
            raise ValueError("path")
        path.append((float(at), x, y))
    return path
