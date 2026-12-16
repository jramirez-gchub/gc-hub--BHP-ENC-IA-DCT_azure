"""Tests of the example sender of the input API. No network: the API and the truth server are fakes in memory."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest


def _load() -> ModuleType:
    """The sender is one script, not a package: load it from its file."""
    spec = importlib.util.spec_from_file_location("api_sender", Path(__file__).resolve().parents[1] / "sender.py")
    assert spec is not None
    assert spec.loader is not None
    loaded = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = loaded
    spec.loader.exec_module(loaded)
    return loaded


module = _load()
Config, ConfigError, Endpoint, Sender = module.Config, module.ConfigError, module.Endpoint, module.Sender
conditions, inside, load_config = module.conditions, module.inside, module.load_config
parse_truth, parse_zones = module.parse_truth, module.parse_zones

FAKE_TOKEN = "t" * 40
ENV = {
    "API_SENDER_SIMULATED_ONLY": "1",
    "API_SENDER_API_URL": "http://hss-edge:8780",
    "API_SENDER_API_TOKEN": FAKE_TOKEN,
    "API_SENDER_TRUTH_URL": "http://simulator:8710",
    "API_SENDER_TRUTH_TOKEN": FAKE_TOKEN,
    "API_SENDER_TRUTH_CAMERA": "p01-pan1",
    "API_SENDER_CAMERA_ID": "P-11-PAN-1",
}
POINT = {
    "pointId": "P-11",
    "zones": [
        {
            "zoneId": "Z-P11-MON",
            "polygon": [[-100, 0], [100, 0], [100, 100], [-100, 100]],
            "cameraIds": ["P-11-PAN-1"],
            "activeEventTypeIds": ["no_helmet", "no_vest"],
        },
        {
            "zoneId": "Z-P11-EXC",
            "polygon": [[40, 40], [60, 40], [60, 60], [40, 60]],
            "cameraIds": ["P-11-PAN-1"],
            "activeEventTypeIds": ["restricted_zone_entry"],
        },
        {
            "zoneId": "Z-P11-CEL",
            "polygon": [[-20, 40], [0, 40], [0, 60], [-20, 60]],
            "cameraIds": ["P-11-PAN-1"],
            "activeEventTypeIds": ["phone_in_prohibited_zone"],
        },
        {"zoneId": "Z-P11-OTR", "polygon": [[0, 0], [1, 0], [1, 1]], "cameraIds": [], "activeEventTypeIds": []},
    ],
}


def truth(*persons: dict[str, Any]) -> dict[str, Any]:
    return {"cameraId": "p01-pan1", "tick": 1, "frame": {"width": 1280, "height": 720}, "persons": list(persons)}


def person(
    track: int, ground: tuple[float, float], *, helmet: bool = True, vest: bool = True, phone: bool = False
) -> dict[str, Any]:
    return {
        "track": track,
        "box": [0.5, 0.5, 0.05, 0.2],
        "head": None,
        "ground": list(ground),
        "helmet": helmet,
        "vest": vest,
        "phone": phone,
        "visiblePx": 900,
    }


class FakeApi:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, Any]] = []
        self.status = 200

    def request(self, method: str, path: str, body: bytes | None, content_type: str | None) -> tuple[int, bytes]:
        payload: Any = body
        if content_type == "application/json" and body is not None:
            payload = json.loads(body)
        self.calls.append((method, path, payload))
        if path == "/v1/point":
            return self.status, json.dumps(POINT).encode()
        return self.status, b"{}"

    def bodies(self, path: str) -> list[Any]:
        return [body for _, called, body in self.calls if called == path]


class FakeTruth:
    def __init__(self) -> None:
        self.document: dict[str, Any] | None = truth()

    def request(self, method: str, path: str, body: bytes | None, content_type: str | None) -> tuple[int, bytes]:
        assert (method, path) == ("GET", "/truth/p01-pan1/latest")
        if self.document is None:
            return 204, b""
        return 200, json.dumps(self.document).encode()


class Clock:
    def __init__(self) -> None:
        self.now = 1_800_000_000.0

    def __call__(self) -> float:
        self.now += 0.5
        return self.now


def make() -> tuple[Any, FakeApi, FakeTruth]:
    api, source = FakeApi(), FakeTruth()
    config = Config(Endpoint("a", 1, FAKE_TOKEN), Endpoint("b", 2, FAKE_TOKEN), "p01-pan1", "P-11-PAN-1", 0.5)
    return Sender(config, api, source, b"\xff\xd8\xff" + b"0" * 32, Clock()), api, source


def test_config_needs_the_guard() -> None:
    assert load_config(ENV).camera_id == "P-11-PAN-1"
    with pytest.raises(ConfigError, match="API_SENDER_SIMULATED_ONLY"):
        load_config({**ENV, "API_SENDER_SIMULATED_ONLY": ""})


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("API_SENDER_API_URL", "https://hss-edge:8780"),
        ("API_SENDER_API_URL", "http://user:pw@hss-edge:8780"),
        ("API_SENDER_API_URL", "http://hss-edge"),
        ("API_SENDER_API_TOKEN", "short"),
        ("API_SENDER_TRUTH_CAMERA", "P01/../x"),
        ("API_SENDER_CAMERA_ID", "p01-pan1"),
        ("API_SENDER_PERIOD_SEC", "0.01"),
        ("API_SENDER_PERIOD_SEC", "fast"),
    ],
)
def test_config_rejects_bad_values(name: str, value: str) -> None:
    with pytest.raises(ConfigError):
        load_config({**ENV, name: value})


def test_config_never_shows_the_token() -> None:
    assert FAKE_TOKEN not in repr(load_config(ENV))


def test_inside() -> None:
    square = [(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)]
    assert inside(square, 5, 5)
    assert not inside(square, 15, 5)


def test_parse_truth_makes_pixel_boxes_inside_the_frame() -> None:
    frame = parse_truth(truth(person(7, (12.34567, 45.6))))
    assert frame is not None
    assert frame.people[0].bbox == (640, 360, 64, 144)
    assert frame.people[0].ground == (12.35, 45.6)
    assert parse_truth({"frame": {}}) is None
    assert parse_truth(truth({"track": 1})) is None
    # A number that is not finite (Python reads `Infinity` and `1e999` from JSON) is a broken truth too.
    assert parse_truth(truth(person(1, (1.0, 2.0)))) is not None
    assert parse_truth(truth({**person(1, (1.0, 2.0)), "box": [float("inf"), 0.5, 0.05, 0.2]})) is None
    assert parse_truth(truth(person(1, (float("inf"), 2.0)))) is None


def test_zones_of_another_camera_are_left_out() -> None:
    assert [zone.zone_id for zone in parse_zones(POINT, "P-11-PAN-1")] == ["Z-P11-MON", "Z-P11-EXC", "Z-P11-CEL"]
    assert parse_zones({"zones": "x"}, "P-11-PAN-1") == []


def test_conditions() -> None:
    zones = parse_zones(POINT, "P-11-PAN-1")
    frame = parse_truth(
        truth(
            person(1, (10, 10), helmet=False),
            person(2, (50, 50)),
            person(3, (-10, 50), phone=True),
            person(4, (-10, 50)),
            person(5, (10, 10)),
        )
    )
    assert frame is not None
    found = [conditions(p, zones) for p in frame.people]
    assert found[0] == {"no_helmet": "Z-P11-MON"}
    assert found[1] == {"restricted_zone_entry": "Z-P11-EXC"}
    assert found[2] == {"phone_in_prohibited_zone": "Z-P11-CEL"}
    assert found[3] == {}
    assert found[4] == {}


def test_a_step_sends_camera_status_metrics_and_people() -> None:
    sender, api, source = make()
    source.document = truth(person(1, (10, 10)))
    sender.step()
    assert api.bodies("/v1/cameras")[0]["cameras"][0] == {
        "cameraId": "P-11-PAN-1",
        "online": True,
        "reason": None,
        "anonymization": "active",
        "observedAt": api.bodies("/v1/cameras")[0]["cameras"][0]["observedAt"],
    }
    assert len(api.bodies("/v1/metrics")) == 1
    people = api.bodies("/v1/frames")[0]["frames"][0]["people"]
    assert people == [
        {
            "bbox": [640, 360, 64, 144],
            "helmet": "yes",
            "vest": "yes",
            "phone": "no",
            "ground": {"x": 10.0, "y": 10.0},
            "track": 1,
        }
    ]
    assert api.bodies("/v1/events") == []


def test_an_event_opens_after_the_hold_and_closes_when_the_condition_ends() -> None:
    sender, api, source = make()
    source.document = truth(person(1, (10, 10), helmet=False))
    for _ in range(module.HOLD_SAMPLES - 1):
        sender.step()
    assert api.bodies("/v1/events") == []
    sender.step()
    opened = api.bodies("/v1/events")[0]["events"][0]
    assert opened["eventType"] == "no_helmet"
    assert opened["status"] == "open"
    assert opened["zoneId"] == "Z-P11-MON"
    assert opened["thumbnail"]["bytes"] == 35
    assert opened["modelVersion"] == "api-sender-sim-1"
    assert [path for method, path, _ in api.calls if method == "PUT"] == [f"/v1/events/{opened['eventId']}/thumbnail"]
    for _ in range(5):
        sender.step()
    assert len(api.bodies("/v1/events")) == 1
    source.document = truth(person(1, (10, 10)))
    for _ in range(module.CLOSE_AFTER_SAMPLES - 1):
        sender.step()
    assert len(api.bodies("/v1/events")) == 1
    sender.step()
    closed = api.bodies("/v1/events")[1]["events"][0]
    assert closed["eventId"] == opened["eventId"]
    assert closed["status"] == "closed"
    assert closed["closedAt"] > closed["capturedAt"]


def test_the_camera_goes_offline_when_the_truth_stops() -> None:
    sender, api, source = make()
    sender.step()
    source.document = None
    for _ in range(module.OFFLINE_AFTER_MISSES):
        sender.step()
    last = api.bodies("/v1/cameras")[-1]["cameras"][0]
    assert (last["online"], last["reason"], last["anonymization"]) == (False, "video_loss", "inactive")


def test_nothing_is_sent_until_the_api_answers(capsys: pytest.CaptureFixture[str]) -> None:
    sender, api, _ = make()
    api.status = 401
    sender.step()
    assert [path for _, path, _ in api.calls] == ["/v1/point"]
    assert FAKE_TOKEN not in capsys.readouterr().out


def test_a_second_person_does_not_open_the_same_event_inside_the_gap() -> None:
    sender, api, source = make()
    source.document = truth(person(1, (10, 10), helmet=False))
    for _ in range(module.HOLD_SAMPLES):
        sender.step()
    source.document = truth(person(1, (10, 10), helmet=False), person(2, (20, 10), helmet=False))
    for _ in range(module.HOLD_SAMPLES + 2):
        sender.step()
    assert len(api.bodies("/v1/events")) == 1
    for _ in range(int(module.MIN_EVENT_GAP_SEC / 0.5)):
        sender.step()
    opened = [body["events"][0]["eventId"] for body in api.bodies("/v1/events")]
    assert len(opened) == 2
    assert opened[0] != opened[1]


def test_no_event_opens_right_after_the_camera_comes_back() -> None:
    sender, api, source = make()
    source.document = None
    for _ in range(module.OFFLINE_AFTER_MISSES):
        sender.step()
    source.document = truth(person(1, (10, 10), helmet=False))
    for _ in range(module.HOLD_SAMPLES - 1):
        sender.step()
    assert api.bodies("/v1/cameras")[-1]["cameras"][0]["online"] is True
    assert api.bodies("/v1/events") == []
    sender.step()
    assert len(api.bodies("/v1/events")) == 1
    reported = api.bodies("/v1/cameras")[-1]["cameras"][0]["observedAt"]
    assert api.bodies("/v1/events")[0]["events"][0]["capturedAt"] > reported
