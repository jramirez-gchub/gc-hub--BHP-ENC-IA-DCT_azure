"""The three classes camera-lab builds: Anonymizer, PPEDetector and PhoneUsageDetector.

Signatures and result shapes follow what camera_lab_fuente_visionkit/adapters.py reads (camera-lab 623d02c).
What the real SDK returns beyond those attributes is unknown.

The persons, their PPE, their phone and their head come from the simulated world (`_truth.py`): the frame code of the
coded stream names the tick, the simulator gives the truth of that tick. Fail closed: a frame without a readable code,
or a tick without truth, gives a black frame (Anonymizer) and no persons (detectors).
"""

from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

from . import _guard, _truth

BANNER = "DOBLE DE PRUEBA - SOLO VIDEO SIMULADO"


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


def _pixels(box: _truth.Box, width: int, height: int) -> Box:
    x, y, w, h = box
    return Box(x * width, y * height, (x + w) * width, (y + h) * height)


def _overlap(a: Box, b: Box) -> float:
    return max(0.0, min(a.x2, b.x2) - max(a.x1, b.x1)) * max(0.0, min(a.y2, b.y2) - max(a.y1, b.y1))


# The patch is aligned to the 8 px grid of the luma blocks of a JPEG. A block that is one flat colour stays one flat
# luma value after the JPEG of the event photo, so a check can prove that the head is hidden. The colour of the patch
# can take a tint from its neighbours (the chroma blocks of a 4:2:0 JPEG are 16 px): that tint comes from the scene
# around the patch, never from the head, which is replaced before the JPEG. A smaller patch keeps more of a person
# visible: at 20 m a person is 12 px tall.
GRID_PX = 8
EDGE_PX = 0


def head_region(head: _truth.Box, padding: float, width: int, height: int) -> tuple[int, int, int, int]:
    """Pixel rectangle (x1, y1, x2, y2) that the anonymizer fills: the head box plus `padding` of its size on each
    side plus EDGE_PX, widened to the GRID_PX grid and clipped to the frame."""
    x, y, w, h = head
    pad_x, pad_y = w * padding, h * padding
    x1 = int(np.floor((x - pad_x) * width)) - EDGE_PX
    y1 = int(np.floor((y - pad_y) * height)) - EDGE_PX
    x2 = int(np.ceil((x + w + pad_x) * width)) + EDGE_PX
    y2 = int(np.ceil((y + h + pad_y) * height)) + EDGE_PX
    x1, y1 = x1 // GRID_PX * GRID_PX, y1 // GRID_PX * GRID_PX
    x2, y2 = -(-x2 // GRID_PX) * GRID_PX, -(-y2 // GRID_PX) * GRID_PX
    return max(0, x1), max(0, y1), min(width, x2), min(height, y2)


def banner_height(width: int) -> int:
    return int(34 * max(0.4, width / 1600))


def _banner(out: np.ndarray) -> None:
    """The notice, in a black strip at the BOTTOM of the frame: the frame code at the top stays readable."""
    height, width = out.shape[:2]
    scale = max(0.4, width / 1600)
    top = height - banner_height(width)
    cv2.rectangle(out, (0, top), (width, height), (0, 0, 0), -1)
    cv2.putText(
        out,
        BANNER,
        (8, height - int(10 * scale)),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.7 * scale,
        (0, 220, 255),
        max(1, int(2 * scale)),
        cv2.LINE_AA,
    )


class Anonymizer:
    """Hides the head of every person of the tick with a flat patch of its mean colour (`head_region`), then stamps
    the notice. Patches that touch (persons side by side) become one patch of one colour: 2 colours inside one head
    box would not be flat.

    `method` is accepted and ignored: the patch is always flat, so a check can prove it (near-zero variance).
    Without a code or without truth the output is a black frame: no image of an unknown scene leaves.
    """

    def __init__(self, method: str = "blur", padding: float = 0.25, **_ignored) -> None:
        _guard.require()
        self.method = method
        self.padding = min(1.0, max(0.0, float(padding)))
        self._truth = _truth.client()

    def __call__(self, bgr: np.ndarray):
        truth = self._truth.lookup(bgr)
        if truth is None:
            return np.zeros_like(bgr), []
        out = bgr.copy()
        height, width = out.shape[:2]
        hidden = []
        mask = np.zeros((height, width), np.uint8)
        for person in truth.persons:
            if person.head is None:
                continue
            x1, y1, x2, y2 = head_region(person.head, self.padding, width, height)
            if x2 <= x1 or y2 <= y1:
                continue
            mask[y1:y2, x1:x2] = 1
            hidden.append(Box(float(x1), float(y1), float(x2), float(y2)))
        if hidden:
            # One flat colour for each group of patches that share an edge: the mean colour of the group.
            count, labels = cv2.connectedComponents(mask, connectivity=4)
            for label in range(1, count):
                group = labels == label
                out[group] = bgr[group].mean(axis=0).round().astype(np.uint8)
        _banner(out)
        return out, hidden


class PPEDetector:
    def __init__(
        self, require=("helmet", "vest"), process_fps: float = 5.0, min_confidence: float = 0.3, **_ignored
    ) -> None:
        _guard.require()
        self.require = tuple(require)
        self._truth = _truth.client()

    def warmup(self, person_detector: bool = True) -> None:
        return None

    def reset(self) -> None:
        return None

    def _value(self, value: bool, name: str) -> bool | None:
        return value if name in self.require else None

    def __call__(self, bgr: np.ndarray, timestamp: float | None = None) -> Result:
        truth = self._truth.lookup(bgr)
        if truth is None:
            return Result([])
        height, width = bgr.shape[:2]
        return Result(
            [
                Person(
                    _pixels(p.box, width, height),
                    p.track,
                    self._value(p.helmet, "helmet"),
                    self._value(p.vest, "vest"),
                )
                for p in truth.persons
            ]
        )

    def classify_persons(self, bgr: np.ndarray, boxes, track_ids=None, timestamp: float | None = None) -> Result:
        """Helmet and vest of boxes found by another source: the truth person that overlaps each box most."""
        truth = self._truth.lookup(bgr)
        height, width = bgr.shape[:2]
        found = [] if truth is None else [(_pixels(p.box, width, height), p) for p in truth.persons]
        out = []
        for index, (x1, y1, x2, y2) in enumerate(boxes):
            box = Box(x1, y1, x2, y2)
            best, best_area = None, 0.0
            for pixels, person in found:
                area = _overlap(box, pixels)
                if area > best_area:
                    best, best_area = person, area
            track = track_ids[index] if track_ids is not None else None
            out.append(
                Person(
                    box,
                    track,
                    None if best is None else self._value(best.helmet, "helmet"),
                    None if best is None else self._value(best.vest, "vest"),
                )
            )
        return Result(out)


class PhoneUsageDetector:
    """Phone use from the world: `using_phone` and `kind` "near_head" when the person holds the phone.

    `sustain_seconds` is accepted and ignored: the world already says when the phone is in use.
    """

    def __init__(self, sustain_seconds: float = 2.0, **_ignored) -> None:
        _guard.require()
        self.sustain_seconds = sustain_seconds
        self._truth = _truth.client()

    def reset(self) -> None:
        return None

    def __call__(self, bgr: np.ndarray, timestamp: float | None = None) -> Result:
        truth = self._truth.lookup(bgr)
        if truth is None:
            return Result([])
        height, width = bgr.shape[:2]
        return Result(
            [
                PhonePerson(_pixels(p.box, width, height), p.track, p.phone, "near_head" if p.phone else None)
                for p in truth.persons
            ]
        )
