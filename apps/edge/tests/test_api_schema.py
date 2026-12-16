"""The OpenAPI document of the edge input API is complete, strict and in step with the edge contract."""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

import pytest

from hss_edge.api import API_VERSION, ApiError
from hss_edge.api.schema import MAX_ISSUES, Issue, body_issues, enum_values, openapi_document, validator
from hss_edge.api.server import BODY_SCHEMAS, MAX_JSON_BYTES, ROUTES, parse_json
from hss_edge.contract.schema import contract_schema

OPERATIONS = {
    ("get", "/v1/status"),
    ("get", "/v1/point"),
    ("post", "/v1/events"),
    ("put", "/v1/events/{eventId}/thumbnail"),
    ("put", "/v1/events/{eventId}/clip"),
    ("post", "/v1/cameras"),
    ("post", "/v1/frames"),
    ("post", "/v1/metrics"),
    ("get", "/v1/movement"),
}


def _operations() -> Iterator[tuple[str, str, dict[str, Any]]]:
    for path, item in openapi_document()["paths"].items():
        for method, operation in item.items():
            yield method, path, operation


def _resolve(node: dict[str, Any]) -> dict[str, Any]:
    while "$ref" in node:
        target: Any = openapi_document()
        for part in node["$ref"].removeprefix("#/").split("/"):
            target = target[part]
        node = target
    return node


def _schema_name(content: dict[str, Any]) -> str:
    name: str = content["schema"]["$ref"].rsplit("/", 1)[1]
    return name


def _objects(node: Any, path: str = "") -> Iterator[tuple[str, dict[str, Any]]]:
    if isinstance(node, dict):
        if node.get("type") == "object" or "properties" in node:
            yield path, node
        for key, value in node.items():
            yield from _objects(value, f"{path}/{key}")
    elif isinstance(node, list):
        for index, value in enumerate(node):
            yield from _objects(value, f"{path}/{index}")


def _valid_event() -> dict[str, Any]:
    example: dict[str, Any] = openapi_document()["paths"]["/v1/events"]["post"]["requestBody"]["content"][
        "application/json"
    ]["example"]["events"][0]
    return json.loads(json.dumps(example))  # type: ignore[no-any-return]


def test_the_document_lists_exactly_the_operations_of_the_server() -> None:
    document = openapi_document()
    assert document["openapi"].startswith("3.1")
    assert document["info"]["version"] == API_VERSION == "1.0.0-draft"
    assert {(method, path) for method, path, _ in _operations()} == OPERATIONS
    # The exact paths of the server and their methods are the ones of the document.
    assert {(method.lower(), path) for path, (_, method) in ROUTES.items()} == {
        (method, path) for method, path in OPERATIONS if "{" not in path
    }
    # Every operation needs the token, and the token scheme is Bearer.
    assert document["security"] == [{"bearerAuth": []}]
    assert document["components"]["securitySchemes"]["bearerAuth"] == {
        **document["components"]["securitySchemes"]["bearerAuth"],
        "type": "http",
        "scheme": "bearer",
    }
    assert all("security" not in operation for _, _, operation in _operations())


def test_every_operation_documents_its_errors_and_an_example() -> None:
    for method, path, operation in _operations():
        where = f"{method} {path}"
        assert operation["operationId"] and operation["summary"] and operation["description"], where
        responses = operation["responses"]
        assert {"401", "404", "405", "414", "431", "500", "503"} <= set(responses), where
        if "requestBody" in operation:
            (content,) = operation["requestBody"]["content"].values()
            assert "example" in content, where
        if method == "post":
            assert {"400", "411", "413", "415", "422", "429"} <= set(responses), where
        for status, response in responses.items():
            content = _resolve(response)["content"]["application/json"]
            assert "example" in content, f"{where} {status}"
            assert body_issues(_schema_name(content), content["example"]) == [], f"{where} {status}"
            if status != "200":
                assert _schema_name(content) == "Error", f"{where} {status}"
    clip = openapi_document()["paths"]["/v1/events/{eventId}/clip"]["put"]["responses"]
    assert "200" not in clip and clip["501"]["content"]["application/json"]["example"]["error"]["code"] == (
        "not_implemented"
    )


def test_request_examples_are_valid_and_the_server_uses_those_schemas() -> None:
    used: dict[str, str] = {}
    for method, path, operation in _operations():
        content = operation.get("requestBody", {}).get("content", {}).get("application/json")
        if content is None:
            continue
        assert body_issues(_schema_name(content), content["example"]) == [], f"{method} {path}"
        used[ROUTES[path][0]] = _schema_name(content)
    assert used == dict(BODY_SCHEMAS)


def test_every_object_refuses_unknown_fields() -> None:
    schemas = openapi_document()["components"]["schemas"]
    found = list(_objects(schemas))
    assert len(found) > 20
    for path, node in found:
        # `if`, `then` and `else` only add rules to an object that is already closed.
        if any(part in path.split("/") for part in ("if", "then", "else")):
            continue
        assert node.get("additionalProperties") is False, path


def test_enums_and_patterns_match_the_edge_contract() -> None:
    messages = contract_schema()["messages"]
    finding = messages["finding"]["properties"]
    schemas = openapi_document()["components"]["schemas"]
    assert enum_values("EventType") == finding["eventTypeId"]["enum"]
    assert len(enum_values("EventType")) == 6
    assert enum_values("Condition") == finding["condition"]["enum"]
    health_reasons = messages["health"]["properties"]["reason"]["anyOf"][0]["enum"]
    assert enum_values("CameraReason") == health_reasons[:5]
    assert schemas["Timestamp"]["pattern"] == finding["capturedAt"]["pattern"]
    assert schemas["Timestamp"]["maxLength"] == finding["capturedAt"]["maxLength"]
    assert schemas["CameraId"]["pattern"] == finding["cameraId"]["pattern"]
    assert schemas["ZoneId"]["pattern"] == finding["zoneId"]["anyOf"][0]["pattern"]
    thumbnail = finding["evidence"]["properties"]["thumbnail"]["anyOf"][0]["properties"]
    assert schemas["ThumbnailDescriptor"]["properties"]["sha256"]["pattern"] == thumbnail["sha256"]["pattern"]
    assert schemas["ThumbnailDescriptor"]["properties"]["bytes"]["maximum"] == thumbnail["bytes"]["maximum"]
    telemetry = messages["telemetry"]["properties"]
    metrics = schemas["MetricsRequest"]["properties"]
    for ours, theirs in (("inferenceFps", "inferenceFps"), ("edgeTempC", "edgeTempC")):
        limits = telemetry[theirs]["anyOf"][0]
        assert (metrics[ours]["minimum"], metrics[ours]["maximum"]) == (limits["minimum"], limits["maximum"])


def test_an_unknown_name_has_no_validator() -> None:
    with pytest.raises(KeyError):
        validator("Nope")


@pytest.mark.parametrize(
    ("change", "issue"),
    [
        ({"confidence": 1.5}, Issue("/events/0/confidence", "maximum")),
        ({"confidence": "0.5"}, Issue("/events/0/confidence", "type")),
        ({"confidence": True}, Issue("/events/0/confidence", "type")),
        ({"surprise": 1}, Issue("/events/0", "additionalProperties")),
        ({"eventId": "a/b"}, Issue("/events/0/eventId", "pattern")),
        ({"eventId": "../../etc/passwd"}, Issue("/events/0/eventId", "pattern")),
        ({"eventId": "x" * 65}, Issue("/events/0/eventId", "pattern")),
        ({"eventId": "evt-1\n"}, Issue("/events/0/eventId", "pattern")),
        ({"eventType": "vehicle"}, Issue("/events/0/eventType", "enum")),
        ({"cameraId": "P-\u0661\u0661-PAN-1"}, Issue("/events/0/cameraId", "pattern")),
        ({"zoneId": "Z-P11-mon"}, Issue("/events/0/zoneId", "pattern")),
        ({"capturedAt": "2026-12-14 15:04:05"}, Issue("/events/0/capturedAt", "pattern")),
        ({"capturedAt": "2026-12-14T15:04:05"}, Issue("/events/0/capturedAt", "pattern")),
        ({"capturedAt": "2026-12-14T15:04:05." + "0" * 40 + "Z"}, Issue("/events/0/capturedAt", "maxLength")),
        ({"status": "closed"}, Issue("/events/0", "required")),
        ({"status": "open", "closedAt": "2026-12-14T15:04:05Z"}, Issue("/events/0/closedAt", "type")),
        ({"condition": "fog"}, Issue("/events/0/condition", "enum")),
        ({"frame": {"width": 0, "height": 1080}}, Issue("/events/0/frame/width", "minimum")),
        ({"frame": {"width": 1920.5, "height": 1080}}, Issue("/events/0/frame/width", "type")),
        ({"boxes": [{"kind": "person", "bbox": [1, 2, 3]}]}, Issue("/events/0/boxes/0/bbox", "minItems")),
        ({"boxes": [{"kind": "person", "bbox": [1, 2, 3, 4, 5]}]}, Issue("/events/0/boxes/0/bbox", "maxItems")),
        ({"boxes": [{"kind": "person", "bbox": [1, 2, 0, 4]}]}, Issue("/events/0/boxes/0/bbox/2", "exclusiveMinimum")),
        ({"boxes": [{"kind": "face", "bbox": [1, 2, 3, 4]}]}, Issue("/events/0/boxes/0/kind", "enum")),
        ({"boxes": [{"kind": "person", "bbox": [1, 2, 3, 4]}] * 21}, Issue("/events/0/boxes", "maxItems")),
        ({"ground": {"x": 10001, "y": 0}}, Issue("/events/0/ground/x", "maximum")),
        ({"ground": {"x": 1e400, "y": 0}}, Issue("/events/0/ground/x", "maximum")),
        ({"groupSize": 21}, Issue("/events/0/groupSize", "maximum")),
        ({"modelVersion": ""}, Issue("/events/0/modelVersion", "pattern")),
        ({"modelVersion": "a b"}, Issue("/events/0/modelVersion", "pattern")),
        ({"thumbnail": {"sha256": "A" * 64, "bytes": 10}}, Issue("/events/0/thumbnail/sha256", "pattern")),
        ({"thumbnail": {"sha256": "a" * 64, "bytes": 1_048_577}}, Issue("/events/0/thumbnail/bytes", "maximum")),
        ({"thumbnail": 7}, Issue("/events/0/thumbnail", "anyOf")),
    ],
)
def test_event_rules(change: dict[str, Any], issue: Issue) -> None:
    event = {**_valid_event(), **change}
    issues = body_issues("EventsRequest", {"events": [event]})
    assert issue in issues, issues


def test_a_missing_field_and_the_list_limits() -> None:
    event = _valid_event()
    del event["zoneId"]
    assert body_issues("EventsRequest", {"events": [event]}) == [Issue("/events/0", "required")]
    assert body_issues("EventsRequest", {"events": []}) == [Issue("/events", "minItems")]
    assert body_issues("EventsRequest", {"events": [_valid_event()] * 21}) == [Issue("/events", "maxItems")]
    assert body_issues("EventsRequest", []) == [Issue("", "type")]
    assert body_issues("EventsRequest", {"events": [_valid_event()], "extra": 1}) == [Issue("", "additionalProperties")]
    closed = {**_valid_event(), "status": "closed", "closedAt": "2026-12-14T15:05:00Z"}
    assert body_issues("EventsRequest", {"events": [closed, {**_valid_event(), "zoneId": None}]}) == []


def test_issues_never_carry_a_received_value_or_name() -> None:
    event = {**_valid_event(), "eventId": "SECRET/value", "s3cret-field": "SECRET", "modelVersion": "SECRET value"}
    issues = body_issues("EventsRequest", {"events": [event], "SECRET-root": {"SECRET": 1}})
    text = json.dumps([issue.as_json() for issue in issues])
    assert issues and "SECRET" not in text and "s3cret" not in text


def test_the_issues_of_one_body_have_a_bound() -> None:
    bad = {**_valid_event(), "confidence": 2, "groupSize": 0, "eventType": "x"}
    assert len(body_issues("EventsRequest", {"events": [bad] * 20})) == MAX_ISSUES


@pytest.mark.parametrize(
    ("change", "issue"),
    [
        ({"helmet": "maybe"}, Issue("/frames/0/people/0/helmet", "enum")),
        ({"phone": None}, Issue("/frames/0/people/0/phone", "enum")),
        ({"track": -1}, Issue("/frames/0/people/0/track", "minimum")),
        ({"track": 2_147_483_648}, Issue("/frames/0/people/0/track", "maximum")),
        ({"track": 1.5}, Issue("/frames/0/people/0/track", "type")),
        ({"track": "17"}, Issue("/frames/0/people/0/track", "type")),
        ({"name": "x"}, Issue("/frames/0/people/0", "additionalProperties")),
        ({"personId": 4}, Issue("/frames/0/people/0", "additionalProperties")),
        ({"ground": {"x": 1}}, Issue("/frames/0/people/0/ground", "required")),
        ({"bbox": [-1, 0, 5, 5]}, Issue("/frames/0/people/0/bbox/0", "minimum")),
    ],
)
def test_frame_rules(change: dict[str, Any], issue: Issue) -> None:
    example = openapi_document()["paths"]["/v1/frames"]["post"]["requestBody"]["content"]["application/json"]["example"]
    frame = json.loads(json.dumps(example["frames"][0]))
    frame["people"][0].update(change)
    assert issue in body_issues("FramesRequest", {"frames": [frame]})
    frame["people"] = [frame["people"][0]] * 201
    assert Issue("/frames/0/people", "maxItems") in body_issues("FramesRequest", {"frames": [frame]})


def test_camera_and_metrics_rules() -> None:
    report = {"cameraId": "P-11-PAN-1", "online": True, "reason": None, "anonymization": "active",
              "observedAt": "2026-12-14T15:04:05Z"}  # fmt: skip
    assert body_issues("CamerasRequest", {"cameras": [report]}) == []
    assert body_issues("CamerasRequest", {"cameras": [{**report, "reason": "battery_low"}]}) == [
        Issue("/cameras/0/reason", "enum")
    ]
    assert body_issues("CamerasRequest", {"cameras": [{**report, "reason": 5}]}) == [Issue("/cameras/0/reason", "enum")]
    assert body_issues("CamerasRequest", {"cameras": [{**report, "anonymization": "yes"}]}) == [
        Issue("/cameras/0/anonymization", "enum")
    ]
    assert body_issues("CamerasRequest", {"cameras": [{**report, "online": 1}]}) == [Issue("/cameras/0/online", "type")]
    assert body_issues("CamerasRequest", {"cameras": [report] * 9}) == [Issue("/cameras", "maxItems")]
    metrics = {"inferenceFps": 9.5, "edgeTempC": None, "observedAt": "2026-12-14T15:04:05Z"}
    assert body_issues("MetricsRequest", metrics) == []
    assert body_issues("MetricsRequest", {**metrics, "inferenceFps": 1000.1}) == [Issue("/inferenceFps", "maximum")]
    assert body_issues("MetricsRequest", {**metrics, "edgeTempC": -61}) == [Issue("/edgeTempC", "minimum")]
    assert body_issues("MetricsRequest", {"observedAt": metrics["observedAt"]}) == [Issue("", "required")]


@pytest.mark.parametrize(
    "raw",
    [
        b"{nope",
        b"[NaN]",
        b"[Infinity]",
        b'{"a": 1, "a": 2}',
        b"\xff\xfe",
        b"[" * 100_000,
        b"[" + b"9" * 400 + b"]",
        b"[1e999]",
        b"[-1e999]",
        b'{"inferenceFps": 1E400, "edgeTempC": null}',
        b"[0." + b"0" * 350 + b"1e999]",
        b"",
    ],
)
def test_strict_json(raw: bytes) -> None:
    with pytest.raises(ApiError) as caught:
        parse_json(raw)
    assert (caught.value.status, caught.value.code, caught.value.issues) == (422, "invalid_json", [])


def test_strict_json_keeps_the_finite_numbers() -> None:
    assert parse_json(b'{"a": [1e308, -1.5, 2, 1e-999, 0.25E2]}') == {"a": [1e308, -1.5, 2, 0.0, 25.0]}


def test_the_largest_valid_frames_body_is_checked_in_bounded_time() -> None:
    import time

    people = [{"bbox": [1, 2, 3, 4], "helmet": "yes", "vest": "no", "track": index} for index in range(200)]
    frame = {"cameraId": "P-11-PAN-1", "capturedAt": "2026-12-14T15:04:05Z", "frame": {"width": 100, "height": 100},
             "people": people}  # fmt: skip
    body = {"frames": [frame] * 10}
    assert len(json.dumps(body)) < MAX_JSON_BYTES
    parsed = parse_json(json.dumps(body).encode("utf-8"))
    started = time.monotonic()
    assert body_issues("FramesRequest", parsed) == []
    assert time.monotonic() - started < 5.0
