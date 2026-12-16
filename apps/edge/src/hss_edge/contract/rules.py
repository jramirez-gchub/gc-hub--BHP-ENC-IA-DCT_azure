"""Python port of the `refine` and `superRefine` rules of the contract for the messages the edge sends.

The JSON Schema cannot express these rules. Sources: `packages/edge-contract/src/messages.ts` (`finding`,
`evidenceManifest`, `health`) and `src/inventory.ts` (`inventory` and its cameras, ranges, plan and features;
`observations`). `state` and `telemetry` have no such rule. Each function expects `data` that already passed the
JSON Schema, and returns the issues as `path: message`.

`z.string().trim().min(1)` (names and labels of the inventory) is a rule here too: the JSON Schema keeps only
`minLength`, so a text of blanks passes it. The check trims the blanks JavaScript `trim` removes.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

from .envelope import iso_to_epoch_ms
from .ids import point_id_of_camera, point_id_of_zone

MAX_OBSERVATION_PERIOD_MIN = 60
# Characters JavaScript `String.prototype.trim` removes (WhiteSpace and LineTerminator).
JS_BLANKS = (
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000\ufeff"
)
_ROLE_OF_PREFIX = {"PAN": "panoramic", "PTZ": "ptz"}

Data = Mapping[str, Any]


def _blank(text: str) -> bool:
    return text.strip(JS_BLANKS) == ""


def _camera_issues(camera: Data, path: str) -> list[str]:
    issues: list[str] = []
    camera_id: str = camera["cameraId"]
    code: str = camera["code"]
    if camera_id != f"{point_id_of_camera(camera_id)}-{code}":
        issues.append(f"{path}.code: cameraId does not end with code")
    if _ROLE_OF_PREFIX.get(code[:3]) != camera["role"]:
        issues.append(f"{path}.role: code prefix does not match role (PAN is panoramic, PTZ is ptz)")
    if (camera["role"] == "ptz") != ("ptz" in camera):
        issues.append(f"{path}.ptz: ptz block is required for role ptz and forbidden for role panoramic")
    if _blank(camera["label"]):
        issues.append(f"{path}.label: blank")
    ptz = camera.get("ptz")
    if ptz is not None:
        for name in ("panRange", "tiltRange", "zoomRange"):
            if ptz[name]["min"] > ptz[name]["max"]:
                issues.append(f"{path}.ptz.{name}: min is greater than max")
        for index, preset in enumerate(ptz["presets"]):
            if _blank(preset["name"]):
                issues.append(f"{path}.ptz.presets.{index}.name: blank")
    return issues


def _plan_issues(plan: Data) -> list[str]:
    issues: list[str] = []
    extent = plan["extent"]
    if not (extent["minX"] < extent["maxX"] and extent["minY"] < extent["maxY"]):
        issues.append("plan.extent: extent is empty")
    for index, feature in enumerate(plan["features"]):
        if feature["shape"] == "polygon" and len(feature["points"]) < 3:
            issues.append(f"plan.features.{index}.points: a polygon needs 3 points or more")
        if "label" in feature and _blank(feature["label"]):
            issues.append(f"plan.features.{index}.label: blank")
    return issues


def inventory_issues(data: Data) -> list[str]:
    issues = [f"{key}: blank" for key in ("name", "front") if _blank(data[key])]
    point_id = data["pointId"]
    camera_ids: set[str] = set()
    for index, camera in enumerate(data["cameras"]):
        issues += _camera_issues(camera, f"cameras.{index}")
        if point_id_of_camera(camera["cameraId"]) != point_id:
            issues.append(f"cameras.{index}.cameraId: cameraId is not in pointId")
        if camera["cameraId"] in camera_ids:
            issues.append(f"cameras.{index}.cameraId: duplicate cameraId")
        camera_ids.add(camera["cameraId"])
    if data["cameras"] and not any(camera["role"] == "panoramic" for camera in data["cameras"]):
        issues.append("cameras: a point needs at least 1 panoramic camera")
    zone_ids: set[str] = set()
    for index, zone in enumerate(data["zones"]):
        if point_id_of_zone(zone["zoneId"]) != point_id:
            issues.append(f"zones.{index}.zoneId: zoneId is not in pointId")
        if zone["zoneId"] in zone_ids:
            issues.append(f"zones.{index}.zoneId: duplicate zoneId")
        zone_ids.add(zone["zoneId"])
        if _blank(zone["name"]):
            issues.append(f"zones.{index}.name: blank")
        for camera_index, camera_id in enumerate(zone["cameraIds"]):
            if camera_id not in camera_ids:
                issues.append(f"zones.{index}.cameraIds.{camera_index}: zone camera is not in cameras")
    if (data["activation"] == "not_activated") != (data["activatedAt"] is None):
        issues.append("activatedAt: activatedAt is null only when the point is not activated")
    if "plan" in data:
        issues += _plan_issues(data["plan"])
    return issues


def observations_issues(data: Data) -> list[str]:
    issues: list[str] = []
    if point_id_of_zone(data["zoneId"]) != data["pointId"]:
        issues.append("zoneId: zoneId is not in pointId")
    try:
        minutes = (iso_to_epoch_ms(data["periodEnd"]) - iso_to_epoch_ms(data["periodStart"])) / 60_000
    except ValueError:
        minutes = -1.0
    if not 1 <= minutes <= MAX_OBSERVATION_PERIOD_MIN:
        issues.append("periodEnd: period must last 1 to 60 minutes")
    if data["compliant"] > data["observations"]:
        issues.append("compliant: compliant is greater than observations")
    if data["noHelmet"] + data["noVest"] > data["observations"] * 2:
        issues.append("noVest: noHelmet + noVest is greater than observations x 2")
    occupancy = data.get("occupancy")
    if occupancy is not None:
        if point_id_of_camera(occupancy["cameraId"]) != data["pointId"]:
            issues.append("occupancy.cameraId: cameraId is not in pointId")
        if len(occupancy["cells"]) != occupancy["cols"] * occupancy["rows"]:
            issues.append("occupancy.cells: cells length is not cols x rows")
    return issues


def finding_issues(data: Data) -> list[str]:
    issues: list[str] = []
    if point_id_of_camera(data["cameraId"]) != data["pointId"]:
        issues.append("cameraId: cameraId is not in pointId")
    if data["zoneId"] is not None and point_id_of_zone(data["zoneId"]) != data["pointId"]:
        issues.append("zoneId: zoneId is not in pointId")
    if (data["status"] == "closed") != (data["closedAt"] is not None):
        issues.append("closedAt: closedAt is set only when status is closed")
    frame = data["frame"]
    for index, box in enumerate(data["boxes"]):
        x, y, width, height = box["bbox"]
        if x + width > frame["width"] or y + height > frame["height"]:
            issues.append(f"boxes.{index}.bbox: bbox is outside the frame")
    for index, point in enumerate(data.get("path", [])):
        if point["x"] > frame["width"] or point["y"] > frame["height"]:
            issues.append(f"path.{index}: path point is outside the frame")
    return issues


def evidence_issues(data: Data) -> list[str]:
    if point_id_of_camera(data["cameraId"]) != data["pointId"]:
        return ["cameraId: cameraId is not in pointId"]
    return []


def health_issues(data: Data) -> list[str]:
    issues: list[str] = []
    if (data["component"] == "camera") != (data["cameraId"] is not None):
        issues.append("cameraId: cameraId is set only for the camera component")
    if data["status"] != "ok" and data["reason"] is None:
        issues.append("reason: reason is required when status is not ok")
    return issues


def _none(data: Data) -> list[str]:
    return []


RULES_OF_KIND: Mapping[str, Callable[[Data], list[str]]] = {
    "state": _none,
    "inventory": inventory_issues,
    "obs": observations_issues,
    "finding": finding_issues,
    "evidence": evidence_issues,
    "health": health_issues,
    "tel": _none,
}


def rule_issues(kind: str, data: Data) -> list[str]:
    return [f"data.{issue}" for issue in RULES_OF_KIND[kind](data)]
