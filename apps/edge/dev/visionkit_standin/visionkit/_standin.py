"""The three classes camera-lab builds: Anonymizer, PPEDetector and PhoneUsageDetector.

Signatures and result shapes follow what camera_lab_fuente_visionkit/adapters.py reads (camera-lab 623d02c).
What the real SDK returns beyond those attributes is unknown.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field

import cv2
import numpy as np

from . import _guard, _script

BANNER = "DOBLE DE PRUEBA - SIN ANONIMIZAR - SOLO DATOS SIMULADOS"


@dataclass(frozen=True)
class Box:
    x1: float
    y1: float
    x2: float
    y2: float


@dataclass(frozen=True)
class Person:
    box: Box
    track_id: int | None
    helmet: bool | None = None
    vest: bool | None = None


@dataclass(frozen=True)
class PhonePerson:
    box: Box
    track_id: int | None
    using_phone: bool = False
    kind: str | None = None


@dataclass(frozen=True)
class Result:
    persons: list = field(default_factory=list)


class _Clock:
    """Seconds since the first frame. camera-lab passes its own timestamp; without one, the wall clock."""

    def __init__(self) -> None:
        self._first: float | None = None

    def __call__(self, timestamp: float | None) -> float:
        now = time.monotonic() if timestamp is None else float(timestamp)
        if self._first is None:
            self._first = now
        return max(0.0, now - self._first)

    def reset(self) -> None:
        self._first = None


def _pixels(box, width: int, height: int) -> Box:
    x, y, w, h = box
    return Box(x * width, y * height, (x + w) * width, (y + h) * height)


class Anonymizer:
    """Does NOT anonymize: it stamps a banner so nobody takes the output for anonymized video."""

    def __init__(self, method: str = "blur", padding: float = 0.25, **_ignored) -> None:
        _guard.require()
        self.method, self.padding = method, padding

    def __call__(self, bgr: np.ndarray):
        out = bgr.copy()
        width = out.shape[1]
        scale = max(0.4, width / 1600)
        cv2.rectangle(out, (0, 0), (width, int(34 * scale)), (0, 0, 0), -1)
        cv2.putText(
            out,
            BANNER,
            (8, int(24 * scale)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.7 * scale,
            (0, 220, 255),
            max(1, int(2 * scale)),
            cv2.LINE_AA,
        )
        return out, []


class PPEDetector:
    def __init__(
        self, require=("helmet", "vest"), process_fps: float = 5.0, min_confidence: float = 0.3, **_ignored
    ) -> None:
        _guard.require()
        self.require = tuple(require)
        self._script = _script.load()
        self._clock = _Clock()

    def warmup(self, person_detector: bool = True) -> None:
        return None

    def reset(self) -> None:
        self._clock.reset()

    def _value(self, actor, name: str):
        return getattr(actor, name) if name in self.require else None

    def __call__(self, bgr: np.ndarray, timestamp: float | None = None) -> Result:
        height, width = bgr.shape[:2]
        t = self._clock(timestamp)
        return Result(
            [
                Person(_pixels(a.box, width, height), a.track_id, self._value(a, "helmet"), self._value(a, "vest"))
                for a in _script.actors(self._script, t)
            ]
        )

    def classify_persons(self, bgr: np.ndarray, boxes, track_ids=None, timestamp: float | None = None) -> Result:
        """Helmet and vest of boxes found by another source: the script actor that overlaps each box most."""
        height, width = bgr.shape[:2]
        found = _script.actors(self._script, self._clock(timestamp))
        out = []
        for index, (x1, y1, x2, y2) in enumerate(boxes):
            best, best_area = None, 0.0
            for actor in found:
                b = _pixels(actor.box, width, height)
                area = max(0.0, min(x2, b.x2) - max(x1, b.x1)) * max(0.0, min(y2, b.y2) - max(y1, b.y1))
                if area > best_area:
                    best, best_area = actor, area
            track = track_ids[index] if track_ids is not None else None
            out.append(
                Person(
                    Box(x1, y1, x2, y2),
                    track,
                    None if best is None else self._value(best, "helmet"),
                    None if best is None else self._value(best, "vest"),
                )
            )
        return Result(out)


class PhoneUsageDetector:
    def __init__(self, sustain_seconds: float = 2.0, **_ignored) -> None:
        _guard.require()
        self.sustain_seconds = sustain_seconds
        self._script = _script.load()
        self._clock = _Clock()

    def reset(self) -> None:
        self._clock.reset()

    def __call__(self, bgr: np.ndarray, timestamp: float | None = None) -> Result:
        height, width = bgr.shape[:2]
        out = []
        for actor in _script.actors(self._script, self._clock(timestamp)):
            using = actor.phone_since is not None and actor.phone_since >= self.sustain_seconds
            out.append(PhonePerson(_pixels(actor.box, width, height), actor.track_id, using, actor.phone_kind))
        return Result(out)
