"""Temperature of the edge computer, from the Linux thermal zones (`/sys/class/thermal/thermal_zone*/`).

On a Jetson (ZED Box) the `tj-thermal` zone is the junction temperature: the hottest point of the chip, the one
the throttling follows. Without it, the hottest zone is reported. A machine without thermal zones (Windows, a
container) reports `None`: the telemetry sends `null`, never a made-up value.
"""

from __future__ import annotations

from pathlib import Path

THERMAL_ROOT = Path("/sys/class/thermal")
JUNCTION_ZONE = "tj-thermal"
# A reading outside this range is a broken sensor (some report -40 or 0 when off), not a temperature.
MIN_C = -30.0
MAX_C = 150.0


def _read_c(zone: Path) -> float | None:
    try:
        value = int(zone.joinpath("temp").read_text(encoding="ascii").strip()) / 1000
    except (OSError, ValueError):
        return None
    return value if MIN_C <= value <= MAX_C else None


def edge_temp_c(root: Path = THERMAL_ROOT) -> float | None:
    """The junction temperature when the machine has one, else the hottest zone, else `None`. One decimal."""
    readings: dict[str, float] = {}
    try:
        zones = sorted(root.glob("thermal_zone*"))
    except OSError:
        return None
    for zone in zones:
        value = _read_c(zone)
        if value is None:
            continue
        try:
            kind = zone.joinpath("type").read_text(encoding="ascii").strip()
        except OSError:
            kind = zone.name
        readings[kind] = value
    if not readings:
        return None
    return round(readings.get(JUNCTION_ZONE, max(readings.values())), 1)
