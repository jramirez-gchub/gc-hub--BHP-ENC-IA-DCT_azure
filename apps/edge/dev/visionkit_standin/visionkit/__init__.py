"""Stand-in for the private `visionkit` SDK. This is NOT visionkit.

It implements only the calls that camera-lab makes (camera_lab_fuente_visionkit, 623d02c). It runs no model:
the persons, their helmet, vest and phone and the position of their head come from the simulated world, through the
frame code of the coded stream `lab-<camera>` and the truth route of the simulator (see `_truth.py`). It exists to
test the chain between camera-lab and the GC-HUB edge contract with simulated video whose labels match the image.

WARNING: the stand-in is not an anonymizer. It hides the heads that the simulator reports; it sees nothing in the
image. With a real camera there is no frame code and every output frame is black. Never use it with video of real
people. It refuses to work unless VISIONKIT_STANDIN_SIMULATED_ONLY=1 is set.

The classes load numpy and OpenCV on first use (PEP 562 `__getattr__`), so the guard, the licence and the truth
client import without them.
"""

from __future__ import annotations

from typing import Any

STANDIN = True
__version__ = "0.2.0+standin"
_CLASSES = ("Anonymizer", "PPEDetector", "PhoneUsageDetector")

__all__ = ["STANDIN", "Anonymizer", "PPEDetector", "PhoneUsageDetector"]


def __getattr__(name: str) -> Any:
    if name in _CLASSES:
        from . import _standin

        return getattr(_standin, name)
    raise AttributeError(f"module 'visionkit' has no attribute {name!r}")
