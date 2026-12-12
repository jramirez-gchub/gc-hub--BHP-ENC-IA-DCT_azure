"""The stand-in works only when the operator states that the video is simulated."""

import os

VARIABLE = "VISIONKIT_STANDIN_SIMULATED_ONLY"


def acknowledged() -> bool:
    return os.environ.get(VARIABLE) == "1"


def require() -> None:
    if not acknowledged():
        raise RuntimeError(f"visionkit stand-in: set {VARIABLE}=1 to state that the video has no real people")
