"""Stand-in for the private `visionkit` SDK. This is NOT visionkit.

It implements only the calls that camera-lab makes (camera_lab_fuente_visionkit, 623d02c). It runs no model:
the people come from a script (see `_script.py`). It exists to test the plumbing between camera-lab and the
GC-HUB edge contract with simulated data.

WARNING: the stand-in anonymizer does not anonymize. Never use it with video of real people.
It refuses to work unless VISIONKIT_STANDIN_SIMULATED_ONLY=1 is set.

The classes load numpy and OpenCV on first use (PEP 562 `__getattr__`), so the guard, the licence and the script
import without them.
"""

from __future__ import annotations

from typing import Any

STANDIN = True
__version__ = "0.1.0+standin"
_CLASSES = ("Anonymizer", "PPEDetector", "PhoneUsageDetector")

__all__ = ["STANDIN", "Anonymizer", "PPEDetector", "PhoneUsageDetector"]


def __getattr__(name: str) -> Any:
    if name in _CLASSES:
        from . import _standin

        return getattr(_standin, name)
    raise AttributeError(f"module 'visionkit' has no attribute {name!r}")
