"""Unit tests of the ported rules. The shared vectors cover each rule against TypeScript too."""

from __future__ import annotations

import copy
from typing import Any

import pytest

from hss_edge.contract import data_check
from hss_edge.contract.rules import JS_BLANKS, rule_issues

T0 = "2026-12-11T10:00:00Z"


def _finding() -> dict[str, Any]:
    return {
        "findingId": "3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c",
        "eventTypeId": "no_vest",
        "severity": "non_critical",
        "pointId": "P-11",
        "cameraId": "P-11-PAN-1",
        "zoneId": None,
        "capturedAt": T0,
        "confidence": 0.5,
        "condition": "normal",
        "frame": {"width": 100, "height": 50},
        "boxes": [{"kind": "person", "bbox": [0, 0, 100, 50]}],
        "anonymized": True,
        "anonymizedAt": "edge",
        "evidence": {"thumbnail": None, "clip": None},
        "status": "open",
        "closedAt": None,
    }


def test_valid_inventory_and_finding_have_no_issue(inventory: dict[str, Any]) -> None:
    assert data_check("inventory", inventory) == []
    assert data_check("finding", _finding()) == []


def test_issues_name_the_path_and_never_the_value() -> None:
    finding = {**_finding(), "cameraId": "P-12-PAN-1", "status": "closed"}
    issues = data_check("finding", finding)
    assert issues == [
        "data.cameraId: cameraId is not in pointId",
        "data.closedAt: closedAt is set only when status is closed",
    ]
    schema_issues = data_check("finding", {**_finding(), "eventTypeId": "secret-value"})
    assert schema_issues == ["data.eventTypeId: enum"]


def test_box_on_the_frame_edge_is_inside_and_one_pixel_more_is_outside() -> None:
    finding = _finding()
    assert rule_issues("finding", finding) == []
    finding["boxes"][0]["bbox"] = [0.5, 0, 100, 50]
    assert rule_issues("finding", finding) == ["data.boxes.0.bbox: bbox is outside the frame"]


@pytest.mark.parametrize(
    ("mutate", "issue"),
    [
        (lambda inv: inv["cameras"].append(copy.deepcopy(inv["cameras"][0])), "duplicate cameraId"),
        (lambda inv: inv["zones"][0].update(cameraIds=["P-11-PAN-2"]), "zone camera is not in cameras"),
        (lambda inv: inv["zones"].append(copy.deepcopy(inv["zones"][0])), "duplicate zoneId"),
        (lambda inv: inv.update(activatedAt=None), "activatedAt is null only when"),
        (lambda inv: inv["cameras"][0].update(code="PAN-2"), "cameraId does not end with code"),
        (lambda inv: inv.update(front=JS_BLANKS), "front: blank"),
    ],
)
def test_inventory_rules(inventory: dict[str, Any], mutate: Any, issue: str) -> None:
    mutate(inventory)
    issues = data_check("inventory", inventory)
    assert any(issue in item for item in issues), issues


def test_health_rules() -> None:
    health = {"component": "link", "cameraId": None, "status": "degraded", "reason": None, "observedAt": T0}
    assert data_check("health", health) == ["data.reason: reason is required when status is not ok"]


def test_non_object_data_fails_the_schema_only() -> None:
    for kind in ("state", "inventory", "obs", "finding", "evidence", "health", "tel"):
        issues = data_check(kind, [])
        assert issues != []
        assert all(issue.startswith("data.(root): ") for issue in issues)
