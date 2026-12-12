"""The script of the stand-in: who is in the frame at a time, and with what equipment.

A script is a JSON file (VISIONKIT_STANDIN_SCRIPT) or the default below. Boxes are normalized (x, y, w, h)
with the origin at the top left. A person moves at a constant speed and bounces on the frame edges.
`helmet`, `vest` and `phone` are a value or a list of [from_second, value] steps.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass

DEFAULT = {
    "period": 60.0,
    "persons": [
        # complies all the time, walks along the lower half
        {"track_id": 1, "box": [0.10, 0.55, 0.06, 0.30], "velocity": [0.020, 0.0], "helmet": True, "vest": True},
        # takes the helmet off at second 4
        {
            "track_id": 2,
            "box": [0.45, 0.60, 0.06, 0.30],
            "velocity": [-0.010, 0.0],
            "helmet": [[0, True], [4, False]],
            "vest": True,
        },
        # no vest from the start; phone at the head from second 6
        {
            "track_id": 3,
            "box": [0.75, 0.58, 0.06, 0.30],
            "velocity": [0.0, 0.0],
            "helmet": True,
            "vest": False,
            "phone": [[0, None], [6, "near_head"]],
        },
        # stays in the upper half: outside a "lower half" zone
        {"track_id": 4, "box": [0.30, 0.10, 0.04, 0.20], "velocity": [0.015, 0.0], "helmet": False, "vest": False},
    ],
}


@dataclass(frozen=True)
class Actor:
    track_id: int
    box: tuple[float, float, float, float]
    helmet: bool | None
    vest: bool | None
    phone_kind: str | None
    phone_since: float | None  # seconds the phone has been visible, None when there is none


def load() -> dict:
    path = os.environ.get("VISIONKIT_STANDIN_SCRIPT")
    if not path:
        return DEFAULT
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def _step(spec, t: float):
    """Value of a constant or of a [from_second, value] list at second t, and when that value started."""
    if not isinstance(spec, list):
        return spec, 0.0
    value, since = None, 0.0
    for start, item in spec:
        if t >= start:
            value, since = item, float(start)
    return value, since


def _bounce(position: float, size: float) -> float:
    """Position of a point that moves without limit, folded back into [0, 1 - size]."""
    span = max(1e-6, 1.0 - size)
    folded = position % (2 * span)
    return folded if folded <= span else 2 * span - folded


def actors(script: dict, t: float) -> list[Actor]:
    period = float(script.get("period") or 0)
    if period > 0:
        t = t % period
    out = []
    for person in script["persons"]:
        if not (person.get("start", 0.0) <= t < person.get("end", float("inf"))):
            continue
        x, y, w, h = person["box"]
        vx, vy = person.get("velocity", (0.0, 0.0))
        box = (_bounce(x + vx * t, w), _bounce(y + vy * t, h), w, h)
        helmet, _ = _step(person.get("helmet"), t)
        vest, _ = _step(person.get("vest"), t)
        kind, since = _step(person.get("phone"), t)
        out.append(Actor(int(person["track_id"]), box, helmet, vest, kind, None if kind is None else t - since))
    return out
