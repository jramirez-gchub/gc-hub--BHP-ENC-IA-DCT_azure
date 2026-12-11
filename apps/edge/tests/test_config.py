from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from hss_edge.config import ConfigError, load_config

from conftest import EXAMPLE_INVENTORY


@pytest.fixture
def env(tmp_path: Path) -> dict[str, str]:
    tls = tmp_path / "tls"
    tls.mkdir()
    for name in ("ca.crt", "client.crt", "client.key"):
        (tls / name).write_text("placeholder", encoding="utf-8")
    (tls / "client.key").chmod(0o600)
    return {
        "HSS_EDGE_POINT_ID": "P-11",
        "HSS_EDGE_MQTT_URL": "mqtts://mqtt:8883",
        "HSS_EDGE_TLS_DIR": str(tls),
        "HSS_EDGE_DATA_DIR": str(tmp_path / "data"),
        "HSS_EDGE_INVENTORY_FILE": str(EXAMPLE_INVENTORY),
        "HSS_EDGE_SOURCE": "fake",
    }


def test_valid_configuration(env: dict[str, str], tmp_path: Path) -> None:
    config = load_config(env)
    assert (config.point_id, config.mqtt_host, config.mqtt_port) == ("P-11", "mqtt", 8883)
    assert config.heartbeat_sec == 60
    assert config.source == "fake"
    assert config.outbox_dir == tmp_path / "data" / "outbox"
    assert config.inventory["zones"][0]["cameraIds"] == ["P-11-PAN-1"]
    assert (tmp_path / "data").is_dir()


def test_defaults_and_overrides(env: dict[str, str]) -> None:
    config = load_config({**env, "HSS_EDGE_MQTT_URL": "mqtts://broker.example", "HSS_EDGE_HEARTBEAT_SEC": "15"})
    assert (config.mqtt_host, config.mqtt_port, config.heartbeat_sec) == ("broker.example", 8883, 15)


@pytest.mark.parametrize(
    "name",
    [
        "HSS_EDGE_POINT_ID",
        "HSS_EDGE_MQTT_URL",
        "HSS_EDGE_TLS_DIR",
        "HSS_EDGE_DATA_DIR",
        "HSS_EDGE_INVENTORY_FILE",
        "HSS_EDGE_SOURCE",
    ],
)
def test_each_required_variable(env: dict[str, str], name: str) -> None:
    del env[name]
    with pytest.raises(ConfigError, match=f"{name} is required"):
        load_config(env)


@pytest.mark.parametrize(
    ("name", "value", "message"),
    [
        ("HSS_EDGE_POINT_ID", "P-1", "look like P-11"),
        ("HSS_EDGE_POINT_ID", "P-\u0661\u0661", "look like P-11"),
        ("HSS_EDGE_MQTT_URL", "mqtt://mqtt:1883", "mqtts://"),
        ("HSS_EDGE_MQTT_URL", "mqtts://", "no host"),
        ("HSS_EDGE_MQTT_URL", "mqtts://user:pw@mqtt:8883", "credentials"),
        ("HSS_EDGE_MQTT_URL", "mqtts://mqtt:8883/path", "only mqtts://host:port"),
        ("HSS_EDGE_MQTT_URL", "mqtts://mqtt:99999", "not a valid URL"),
        ("HSS_EDGE_HEARTBEAT_SEC", "4", "5 to 3600"),
        ("HSS_EDGE_HEARTBEAT_SEC", "3601", "5 to 3600"),
        ("HSS_EDGE_HEARTBEAT_SEC", "1e3", "5 to 3600"),
        ("HSS_EDGE_HEARTBEAT_SEC", "\u0661\u0665", "5 to 3600"),
        ("HSS_EDGE_SOURCE", "camera-lab", "must be one of"),
        ("HSS_EDGE_INVENTORY_FILE", "/does/not/exist.json", "not a regular file"),
    ],
)
def test_invalid_values(env: dict[str, str], name: str, value: str, message: str) -> None:
    env[name] = value
    with pytest.raises(ConfigError, match=message):
        load_config(env)


def test_missing_tls_file(env: dict[str, str]) -> None:
    (Path(env["HSS_EDGE_TLS_DIR"]) / "client.key").unlink()
    with pytest.raises(ConfigError, match=r"HSS_EDGE_TLS_DIR lacks client\.key"):
        load_config(env)


@pytest.mark.parametrize("mode", [0o640, 0o604, 0o644])
def test_private_key_open_to_other_users(env: dict[str, str], mode: int) -> None:
    (Path(env["HSS_EDGE_TLS_DIR"]) / "client.key").chmod(mode)
    with pytest.raises(ConfigError, match=r"client\.key .* owner only"):
        load_config(env)


def _inventory_file(tmp_path: Path, content: Any) -> str:
    path = tmp_path / "inventory.json"
    path.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
    return str(path)


def test_inventory_must_be_a_regular_file(env: dict[str, str], tmp_path: Path) -> None:
    env["HSS_EDGE_INVENTORY_FILE"] = str(tmp_path)
    with pytest.raises(ConfigError, match="not a regular file"):
        load_config(env)


def test_inventory_of_another_point(env: dict[str, str], tmp_path: Path) -> None:
    env["HSS_EDGE_POINT_ID"] = "P-12"
    with pytest.raises(ConfigError, match="another point"):
        load_config(env)


def test_inventory_not_json_too_large_or_invalid(env: dict[str, str], tmp_path: Path) -> None:
    env["HSS_EDGE_INVENTORY_FILE"] = _inventory_file(tmp_path, "{nope")
    with pytest.raises(ConfigError, match="not valid JSON"):
        load_config(env)
    env["HSS_EDGE_INVENTORY_FILE"] = _inventory_file(tmp_path, " " * (64 * 1024 + 1))
    with pytest.raises(ConfigError, match="64 KiB"):
        load_config(env)
    inventory = json.loads(EXAMPLE_INVENTORY.read_text(encoding="utf-8"))
    inventory["zones"][0]["cameraIds"] = ["P-11-PTZ-1"]
    env["HSS_EDGE_INVENTORY_FILE"] = _inventory_file(tmp_path, inventory)
    with pytest.raises(ConfigError, match="zone camera is not in cameras"):
        load_config(env)


def test_example_inventory_has_a_zone_for_its_panoramic_camera() -> None:
    inventory = json.loads(EXAMPLE_INVENTORY.read_text(encoding="utf-8"))
    assert inventory["activation"] == "operating"
    assert [camera["cameraId"] for camera in inventory["cameras"]] == ["P-11-PAN-1"]
    assert len(inventory["zones"]) >= 1
    assert "P-11-PAN-1" in inventory["zones"][0]["cameraIds"]
