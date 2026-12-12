"""Ids of the contract (`packages/edge-contract/src/ids.ts`). Matching is ASCII only, as in JavaScript."""

from __future__ import annotations

import re

POINT_ID = re.compile(r"P-\d{2}", re.ASCII)
ZONE_ID = re.compile(r"Z-P\d{2}-[A-Z]{2,4}", re.ASCII)
CAMERA_ID = re.compile(r"P-\d{2}-(?:PAN|PTZ)-[1-8]", re.ASCII)


def is_point_id(value: object) -> bool:
    return isinstance(value, str) and POINT_ID.fullmatch(value) is not None


def point_id_of_camera(camera_id: str) -> str:
    """`P-01-PAN-1` gives `P-01`."""
    return camera_id[:4]


def point_id_of_zone(zone_id: str) -> str:
    """`Z-P01-ACC` gives `P-01`."""
    return f"P-{zone_id[3:5]}"
