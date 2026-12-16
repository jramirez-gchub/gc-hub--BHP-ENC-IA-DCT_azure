from __future__ import annotations

import io
import json
import socket
from pathlib import Path
from typing import Any

import pytest

from hss_edge.config import API_ANY_INTERFACE, ApiConfig, ConfigError, load_config

from conftest import EXAMPLE_INVENTORY, with_ptz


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
        "HSS_EDGE_ALLOW_FAKE_SOURCE": "1",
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
        ("HSS_EDGE_SOURCE", "camera_lab", "must be one of"),
        ("HSS_EDGE_ALLOW_FAKE_SOURCE", "true", "HSS_EDGE_ALLOW_FAKE_SOURCE=1"),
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


def test_a_point_with_a_ptz_next_to_the_panorama_is_a_valid_inventory(env: dict[str, str], tmp_path: Path) -> None:
    inventory = with_ptz(json.loads(EXAMPLE_INVENTORY.read_text(encoding="utf-8")))
    env["HSS_EDGE_INVENTORY_FILE"] = _inventory_file(tmp_path, inventory)
    config = load_config(env)
    assert [(c["cameraId"], c["role"]) for c in config.inventory["cameras"]] == [
        ("P-11-PAN-1", "panoramic"),
        ("P-11-PTZ-1", "ptz"),
    ]
    monitoring = [z for z in config.inventory["zones"] if z["kind"] == "monitoring"]
    assert {z["zoneId"]: z["cameraIds"] for z in monitoring} == {
        "Z-P11-MON": ["P-11-PAN-1"],
        "Z-P11-PTZ": ["P-11-PTZ-1"],
    }
    assert all(z["activeEventTypeIds"] == ["no_helmet", "no_vest"] for z in monitoring)
    # A PTZ camera needs its `ptz` block (contract rule).
    del inventory["cameras"][1]["ptz"]
    env["HSS_EDGE_INVENTORY_FILE"] = _inventory_file(tmp_path, inventory)
    with pytest.raises(ConfigError, match="ptz block is required"):
        load_config(env)


# Obviously fake token, created for the tests only.
FAKE_TOKEN = "test-token-" + "z" * 32


@pytest.fixture
def lab_env(env: dict[str, str]) -> dict[str, str]:
    del env["HSS_EDGE_ALLOW_FAKE_SOURCE"]
    return {**env, "HSS_EDGE_SOURCE": "camera-lab", "HSS_EDGE_CAMERA_LAB_URL": "http://127.0.0.1:8765"}


def test_plain_rtsp_outside_the_local_network_needs_the_switch(lab_env: dict[str, str], tmp_path: Path) -> None:
    key = tmp_path / "tls" / "cmd-signing.pub"
    key.write_text("placeholder", encoding="utf-8")
    # Local network: a service name or a private address. No switch needed.
    local = ["rtsp://media-relay:8554", "rtsp://10.0.0.5:8554", "rtsp://127.0.0.1:8554", "rtsp://relay2:8554"]
    local += ["rtsp://[fd00::5]:8554", "rtsp://[fe80::1]:8554", "rtsp://[::1]:8554", "rtsp://[::ffff:10.0.0.1]:8554"]
    for url in local:
        config = load_config({**lab_env, "HSS_EDGE_LIVE_RELAY_URL": url})
        assert config.live is not None
    # Over the internet (the edge port 8554 of the AKS DEV environment, ADR 0035): only with the explicit switch.
    # A number without dots is not a service name: the C library reads `336294972` and `0x140b845c` as IPv4 addresses.
    # 6to4 (`2002::/16`) and NAT64 (`64:ff9b::/96`) carry a public IPv4.
    remote = ["rtsp://gchub-dev-edge.westus2.cloudapp.azure.com:8554", "rtsp://20.30.40.60:8554"]
    remote += ["rtsp://336294972:8554", "rtsp://0x140b845c:8554", "rtsp://relay-:8554", "rtsp://med\u0131a:8554"]
    remote += ["rtsp://[2002:1401:203::1]:8554", "rtsp://[64:ff9b::1401:203]:8554", "rtsp://[::ffff:20.1.2.3]:8554"]
    for url in remote:
        # The old value `simulated-video-only` no longer counts: an old configuration fails closed.
        for value in [None, "1", "yes", "test-bench-video ", "simulated-video-only"]:
            env = {**lab_env, "HSS_EDGE_LIVE_RELAY_URL": url}
            if value is not None:
                env["HSS_EDGE_ALLOW_PLAIN_RTSP"] = value
            with pytest.raises(ConfigError, match="HSS_EDGE_ALLOW_PLAIN_RTSP=test-bench-video"):
                load_config(env)
        switch = {"HSS_EDGE_LIVE_RELAY_URL": url, "HSS_EDGE_ALLOW_PLAIN_RTSP": "test-bench-video"}
        assert load_config({**lab_env, **switch}).live is not None


def test_fake_source_needs_the_development_switch(env: dict[str, str]) -> None:
    del env["HSS_EDGE_ALLOW_FAKE_SOURCE"]
    with pytest.raises(ConfigError, match="test double"):
        load_config(env)


def test_camera_lab_configuration(lab_env: dict[str, str]) -> None:
    config = load_config(lab_env)
    assert config.camera_lab is not None and config.upload is None
    assert (config.camera_lab.port, config.camera_lab.poll_sec, config.camera_lab.observation_period_sec) == (
        8765, 2, 300)  # fmt: skip
    config = load_config({**lab_env, "HSS_EDGE_CAMERA_LAB_URL": "http://localhost:9000/",
                          "HSS_EDGE_CAMERA_LAB_POLL_SEC": "5", "HSS_EDGE_OBSERVATION_PERIOD_SEC": "60"})  # fmt: skip
    assert config.camera_lab == type(config.camera_lab)(9000, 5, 60)


def test_camera_lab_url_is_required(lab_env: dict[str, str]) -> None:
    del lab_env["HSS_EDGE_CAMERA_LAB_URL"]
    with pytest.raises(ConfigError, match="HSS_EDGE_CAMERA_LAB_URL is required"):
        load_config(lab_env)


@pytest.mark.parametrize(
    ("value", "message"),
    [
        ("https://127.0.0.1:8765", "must use http://"),
        ("http://10.0.0.5:8765", "127.0.0.1 or localhost"),
        ("http://bench.example:8765", "127.0.0.1 or localhost"),
        ("http://127.0.0.2:8765", "127.0.0.1 or localhost"),
        ("http://[::1]:8765", "127.0.0.1 or localhost"),
        ("http://127.0.0.1", "port"),
        ("http://127.0.0.1:0", "port"),
        ("http://user:pw@127.0.0.1:8765", "credentials"),
        ("http://127.0.0.1@evil.example:8765", "credentials"),
        ("http://127.0.0.1:8765/api", "only http://host:port"),
        ("http://127.0.0.1:8765?x=1", "only http://host:port"),
        ("http://127.0.0.1:8765#x", "only http://host:port"),
        ("http://127.0.0.1:99999", "not a valid URL"),
    ],
)
def test_camera_lab_url_is_loopback_only(lab_env: dict[str, str], value: str, message: str) -> None:
    with pytest.raises(ConfigError, match=message):
        load_config({**lab_env, "HSS_EDGE_CAMERA_LAB_URL": value})


@pytest.mark.parametrize(
    ("name", "value", "message"),
    [
        ("HSS_EDGE_CAMERA_LAB_POLL_SEC", "0", "1 to 10"),
        ("HSS_EDGE_CAMERA_LAB_POLL_SEC", "11", "1 to 10"),
        ("HSS_EDGE_OBSERVATION_PERIOD_SEC", "59", "60 to 3600"),
        ("HSS_EDGE_OBSERVATION_PERIOD_SEC", "3601", "60 to 3600"),
    ],
)
def test_camera_lab_periods(lab_env: dict[str, str], name: str, value: str, message: str) -> None:
    with pytest.raises(ConfigError, match=message):
        load_config({**lab_env, name: value})


def test_upload_configuration(lab_env: dict[str, str], tmp_path: Path) -> None:
    ca = tmp_path / "upload-ca.crt"
    ca.write_text("placeholder", encoding="utf-8")
    config = load_config({**lab_env, "HSS_EDGE_UPLOAD_URL": "https://cloud.example",
                          "HSS_EDGE_UPLOAD_TOKEN": FAKE_TOKEN, "HSS_EDGE_UPLOAD_CA_FILE": str(ca)})  # fmt: skip
    assert config.upload is not None
    assert (config.upload.host, config.upload.port, config.upload.ca_file) == ("cloud.example", 443, ca)
    assert config.upload.token == FAKE_TOKEN
    # The token never appears in the representation of the configuration.
    assert FAKE_TOKEN not in repr(config)
    config = load_config({**lab_env, "HSS_EDGE_UPLOAD_URL": "https://web:8443/", "HSS_EDGE_UPLOAD_TOKEN": FAKE_TOKEN})
    assert config.upload is not None and (config.upload.port, config.upload.ca_file) == (8443, None)


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"HSS_EDGE_UPLOAD_URL": "http://web:3100"}, "must use https://"),
        ({"HSS_EDGE_UPLOAD_URL": "https://user:pw@web"}, "credentials"),
        ({"HSS_EDGE_UPLOAD_URL": "https://web/api/edge"}, "only https://host:port"),
        ({"HSS_EDGE_UPLOAD_URL": "https://web?x=1"}, "only https://host:port"),
        ({"HSS_EDGE_UPLOAD_URL": "https://"}, "no host"),
        ({"HSS_EDGE_UPLOAD_TOKEN": ""}, "HSS_EDGE_UPLOAD_TOKEN is required"),
        ({"HSS_EDGE_UPLOAD_TOKEN": "short"}, "32 to 512"),
        ({"HSS_EDGE_UPLOAD_TOKEN": "x" * 31 + " "}, "32 to 512"),
        ({"HSS_EDGE_UPLOAD_TOKEN": "x" * 40 + "\r\nX-Evil: 1"}, "32 to 512"),
        ({"HSS_EDGE_UPLOAD_CA_FILE": "/does/not/exist.crt"}, "not a regular file"),
        ({"HSS_EDGE_UPLOAD_URL": "", "HSS_EDGE_UPLOAD_TOKEN": FAKE_TOKEN}, "needs HSS_EDGE_UPLOAD_URL"),
    ],
)
def test_invalid_upload_configuration(lab_env: dict[str, str], changes: dict[str, str], message: str) -> None:
    env = {**lab_env, "HSS_EDGE_UPLOAD_URL": "https://web", "HSS_EDGE_UPLOAD_TOKEN": FAKE_TOKEN, **changes}
    with pytest.raises(ConfigError, match=message) as caught:
        load_config(env)
    assert FAKE_TOKEN not in str(caught.value)


def test_create_source_builds_the_configured_source(lab_env: dict[str, str], env: dict[str, str]) -> None:
    from hss_edge.log import Logger
    from hss_edge.sources import CameraLabSource, FakeSource, create_source

    log = Logger(io.StringIO())
    assert isinstance(create_source(load_config({**env, "HSS_EDGE_ALLOW_FAKE_SOURCE": "1"}), log), FakeSource)
    upload = {"HSS_EDGE_UPLOAD_URL": "https://web", "HSS_EDGE_UPLOAD_TOKEN": FAKE_TOKEN}
    source = create_source(load_config({**lab_env, **upload}), log)
    assert isinstance(source, CameraLabSource)


# ---------------------------------------------------------------- source `api`

API_TOKEN = "t" * 40


@pytest.fixture
def api_env(env: dict[str, str]) -> dict[str, str]:
    del env["HSS_EDGE_ALLOW_FAKE_SOURCE"]
    return {**env, "HSS_EDGE_SOURCE": "api", "HSS_EDGE_API_TOKEN": API_TOKEN}


def test_api_configuration(api_env: dict[str, str]) -> None:
    config = load_config(api_env)
    assert config.source == "api" and config.camera_lab is None and config.upload is None
    assert config.api == ApiConfig("127.0.0.1", 8780, API_TOKEN, 300, 1.0)
    config = load_config({**api_env, "HSS_EDGE_API_LISTEN": "127.0.0.1:9000", "HSS_EDGE_OBSERVATION_PERIOD_SEC": "60",
                          "HSS_EDGE_MOVEMENT_CELL_M": "0.5", "HSS_EDGE_UPLOAD_URL": "https://web",
                          "HSS_EDGE_UPLOAD_TOKEN": FAKE_TOKEN})  # fmt: skip
    assert config.api == ApiConfig("127.0.0.1", 9000, API_TOKEN, 60, 0.5)
    assert config.upload is not None and config.upload.token == FAKE_TOKEN
    # The other sources do not read the variables of the API.
    assert load_config({**api_env, "HSS_EDGE_SOURCE": "fake", "HSS_EDGE_ALLOW_FAKE_SOURCE": "1",
                        "HSS_EDGE_API_TOKEN": "short"}).api is None  # fmt: skip


def test_the_api_token_never_shows_in_the_configuration(api_env: dict[str, str]) -> None:
    config = load_config(api_env)
    assert config.api is not None and config.api.token == API_TOKEN
    assert API_TOKEN not in repr(config) and API_TOKEN not in repr(config.api) and API_TOKEN not in str(config.api)


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"HSS_EDGE_API_TOKEN": ""}, "HSS_EDGE_API_TOKEN is required"),
        ({"HSS_EDGE_API_TOKEN": "x" * 31}, "32 to 512 visible ASCII"),
        ({"HSS_EDGE_API_TOKEN": "x" * 513}, "32 to 512 visible ASCII"),
        ({"HSS_EDGE_API_TOKEN": "x" * 31 + " " + "x" * 8}, "32 to 512 visible ASCII"),
        ({"HSS_EDGE_API_TOKEN": "x" * 40 + "\n"}, "32 to 512 visible ASCII"),
        ({"HSS_EDGE_API_TOKEN": "\u00e9" * 40}, "32 to 512 visible ASCII"),
        ({"HSS_EDGE_UPLOAD_URL": "https://web", "HSS_EDGE_UPLOAD_TOKEN": API_TOKEN}, "must differ"),
        ({"HSS_EDGE_API_LISTEN": "127.0.0.1"}, "127.0.0.1:<port>"),
        ({"HSS_EDGE_API_LISTEN": "8780"}, "127.0.0.1:<port>"),
        ({"HSS_EDGE_API_LISTEN": "127.0.0.1:0"}, "127.0.0.1:<port>"),
        ({"HSS_EDGE_API_LISTEN": "127.0.0.1:65536"}, "127.0.0.1:<port>"),
        ({"HSS_EDGE_API_LISTEN": "127.0.0.1:87 80"}, "127.0.0.1:<port>"),
        ({"HSS_EDGE_API_LISTEN": "http://127.0.0.1:8780"}, "127.0.0.1:<port>"),
        ({"HSS_EDGE_API_LISTEN": "localhost:8780"}, "127.0.0.1:<port>"),
        ({"HSS_EDGE_API_LISTEN": "[::1]:8780"}, "127.0.0.1:<port>"),
        ({"HSS_EDGE_API_LISTEN": ":8780"}, "127.0.0.1:<port>"),
        ({"HSS_EDGE_API_LISTEN": "127.0.0.2:8780"}, "must use the host 127.0.0.1"),
        ({"HSS_EDGE_API_LISTEN": "127.0.0.01:8780"}, "must use the host 127.0.0.1"),
        ({"HSS_EDGE_API_LISTEN": "192.168.1.20:8780"}, "must use the host 127.0.0.1"),
        ({"HSS_EDGE_API_LISTEN": "192.168.1.20:8780", "HSS_EDGE_API_ALLOW_NON_LOOPBACK": "1"},
         "must use the host 127.0.0.1"),
        ({"HSS_EDGE_API_LISTEN": f"{API_ANY_INTERFACE}:8780"}, "HSS_EDGE_API_ALLOW_NON_LOOPBACK=1"),
        ({"HSS_EDGE_API_LISTEN": f"{API_ANY_INTERFACE}:8780", "HSS_EDGE_API_ALLOW_NON_LOOPBACK": "true"},
         "HSS_EDGE_API_ALLOW_NON_LOOPBACK=1"),
        ({"HSS_EDGE_MOVEMENT_CELL_M": "0.49"}, "0.5 to 10"),
        ({"HSS_EDGE_MOVEMENT_CELL_M": "10.001"}, "0.5 to 10"),
        ({"HSS_EDGE_MOVEMENT_CELL_M": "1e0"}, "0.5 to 10"),
        ({"HSS_EDGE_MOVEMENT_CELL_M": "nan"}, "0.5 to 10"),
        ({"HSS_EDGE_MOVEMENT_CELL_M": "-1"}, "0.5 to 10"),
        ({"HSS_EDGE_MOVEMENT_CELL_M": "1,5"}, "0.5 to 10"),
        ({"HSS_EDGE_OBSERVATION_PERIOD_SEC": "59"}, "60 to 3600"),
        ({"HSS_EDGE_OBSERVATION_PERIOD_SEC": "3601"}, "60 to 3600"),
    ],
)  # fmt: skip
def test_invalid_api_configuration(api_env: dict[str, str], changes: dict[str, str], message: str) -> None:
    with pytest.raises(ConfigError, match=message) as caught:
        load_config({**api_env, **changes})
    # The message never repeats a token.
    for name in ("HSS_EDGE_API_TOKEN", "HSS_EDGE_UPLOAD_TOKEN"):
        token = {**api_env, **changes}.get(name, "")
        assert token == "" or token not in str(caught.value)


def test_every_interface_needs_the_development_switch(api_env: dict[str, str]) -> None:
    config = load_config({**api_env, "HSS_EDGE_API_LISTEN": f"{API_ANY_INTERFACE}:8780",
                          "HSS_EDGE_API_ALLOW_NON_LOOPBACK": "1"})  # fmt: skip
    assert config.api is not None and (config.api.host, config.api.port) == (API_ANY_INTERFACE, 8780)
    # The switch alone changes nothing: the default stays on the loopback.
    config = load_config({**api_env, "HSS_EDGE_API_ALLOW_NON_LOOPBACK": "1"})
    assert config.api is not None and config.api.host == "127.0.0.1"


def test_create_source_builds_the_api_source(api_env: dict[str, str], tmp_path: Path) -> None:
    from hss_edge.log import Logger
    from hss_edge.sources import ApiSource, create_source

    with socket.socket() as probe:  # a free port, chosen by the system
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    stream = io.StringIO()
    config = load_config({**api_env, "HSS_EDGE_API_LISTEN": f"127.0.0.1:{port}", "HSS_EDGE_MOVEMENT_CELL_M": "2.5",
                          "HSS_EDGE_OBSERVATION_PERIOD_SEC": "120", "HSS_EDGE_UPLOAD_URL": "https://web",
                          "HSS_EDGE_UPLOAD_TOKEN": FAKE_TOKEN})  # fmt: skip
    source = create_source(config, Logger(stream))
    try:
        assert isinstance(source, ApiSource) and source.port == port
        status = source.get_status()
        assert (status["observationPeriodSec"], status["movementCellM"], status["uploadConfigured"]) == (120, 2.5, True)
        # The port is taken from the creation of the source: a second `hss-edge` on it fails at start.
        with pytest.raises(OSError, match="in use"):
            create_source(config, Logger(stream))
    finally:
        source.stop()
    assert API_TOKEN not in stream.getvalue() and FAKE_TOKEN not in stream.getvalue()


def test_the_upload_presents_the_point_certificate_with_every_source(
    env: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The upload gateway of AKS DEV asks for the point certificate (ADR 0035): a target without it gets a final 400."""
    from hss_edge import sources
    from hss_edge.log import Logger

    targets: list[Any] = []

    def capture(target: Any) -> Any:
        targets.append(target)
        return lambda path, headers, body: 201

    monkeypatch.setattr(sources, "https_sender", capture)
    upload = {"HSS_EDGE_UPLOAD_URL": "https://web", "HSS_EDGE_UPLOAD_TOKEN": FAKE_TOKEN}
    with socket.socket() as probe:  # a free port, chosen by the system
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    del env["HSS_EDGE_ALLOW_FAKE_SOURCE"]
    lab = {"HSS_EDGE_SOURCE": "camera-lab", "HSS_EDGE_CAMERA_LAB_URL": "http://127.0.0.1:8765"}
    api = {"HSS_EDGE_SOURCE": "api", "HSS_EDGE_API_TOKEN": API_TOKEN, "HSS_EDGE_API_LISTEN": f"127.0.0.1:{port}"}
    for source_env in (lab, api):
        config = load_config({**env, **source_env, **upload})
        source = sources.create_source(config, Logger(io.StringIO()))
        if isinstance(source, sources.ApiSource):
            source.stop()
        assert targets.pop().client_dir == config.tls_dir
    assert targets == []


def test_the_live_relay_is_refused_with_the_api_source(api_env: dict[str, str]) -> None:
    # The live video comes from the bench of `camera-lab`: the source `api` has none.
    with pytest.raises(ConfigError, match="needs HSS_EDGE_SOURCE=camera-lab"):
        load_config({**api_env, "HSS_EDGE_LIVE_RELAY_URL": "rtsp://relay:8554"})


def test_the_api_source_takes_no_command_of_the_cloud(api_env: dict[str, str]) -> None:
    """Live video, snapshots, evidence on demand and PTZ need the bench: with the source `api` every command of the
    cloud stays off, also with the upload on and the signing key of the commands in its place."""
    from typing import cast

    from hss_edge.__main__ import build_commands
    from hss_edge.link import MqttLink
    from hss_edge.log import Logger
    from hss_edge.sources import FakeSource

    (Path(api_env["HSS_EDGE_TLS_DIR"]) / "cmd-signing.pub").write_text("placeholder", encoding="utf-8")
    config = load_config({**api_env, "HSS_EDGE_UPLOAD_URL": "https://web", "HSS_EDGE_UPLOAD_TOKEN": FAKE_TOKEN})
    assert config.upload is not None and config.live is None
    subscribed: list[str] = []

    class Link:
        def subscribe_commands(self, topic_filter: str, handler: object) -> None:
            subscribed.append(topic_filter)

    result = build_commands(config, cast(MqttLink, Link()), FakeSource("P-11"), Logger(io.StringIO()))
    assert result == (None, None)
    assert subscribed == []


def test_create_source_gives_the_backlog_of_the_outbox_to_the_api_source(api_env: dict[str, str]) -> None:
    from hss_edge.api import ApiError
    from hss_edge.contract.envelope import iso_now
    from hss_edge.log import Logger
    from hss_edge.sources import ApiSource, create_source
    from hss_edge.sources.api import MAX_OUTBOX_BACKLOG

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    config = load_config({**api_env, "HSS_EDGE_API_LISTEN": f"127.0.0.1:{port}"})
    pending = [MAX_OUTBOX_BACKLOG]
    source = create_source(config, Logger(io.StringIO()), backlog=lambda: pending[0])
    try:
        assert isinstance(source, ApiSource)
        source.start()
        event = {"eventId": "evt-1", "eventType": "no_helmet", "cameraId": "P-11-PAN-1", "zoneId": None,
                 "capturedAt": iso_now(), "status": "open", "confidence": 0.5,
                 "frame": {"width": 100, "height": 100}, "boxes": []}  # fmt: skip
        with pytest.raises(ApiError, match="queue_full"):
            source.post_events({"events": [event]})
        pending[0] = 0
        assert source.post_events({"events": [event]})["results"][0]["result"] == "accepted"
    finally:
        source.stop()
