"""Licence calls camera-lab makes. The stand-in has no licence: it is "entitled" only with the guard variable."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from pathlib import Path

from . import _guard

LICENSE_FILE = Path.home() / ".visionkit" / "license.key"
SOLUTIONS = ("anonymize", "ppe", "phone")


@dataclass(frozen=True)
class License:
    customer: str
    solutions: tuple[str, ...]
    expires: date | None


def is_entitled(solution: str) -> bool:
    return _guard.acknowledged() and solution in SOLUTIONS


def verify_key(key: str) -> License:
    raise ValueError("visionkit stand-in: there is no real licence to verify")
