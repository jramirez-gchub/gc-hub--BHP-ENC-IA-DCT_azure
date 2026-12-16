"""Configuration from environment variables only. Invalid configuration raises `ConfigError` with a clear message.

| Variable | Meaning |
| --- | --- |
| `HSS_EDGE_POINT_ID` | Point id, for example `P-11`. Also the MQTT client id and the certificate CN |
| `HSS_EDGE_MQTT_URL` | Broker URL, `mqtts://host:port` (TLS only; port 8883 by default) |
| `HSS_EDGE_TLS_DIR` | Folder with `ca.crt`, `client.crt` and `client.key` |
| `HSS_EDGE_DATA_DIR` | Writable folder. The outbox lives in `<dir>/outbox` |
| `HSS_EDGE_INVENTORY_FILE` | JSON file with the contract `inventory` of the point |
| `HSS_EDGE_HEARTBEAT_SEC` | Period of the `state` heartbeat, 5 to 3600 s. Default 60 |
| `HSS_EDGE_SOURCE` | Source of cameras and events. Values: `camera-lab`, `fake` |
| `HSS_EDGE_ALLOW_FAKE_SOURCE` | Must be `1` to use the source `fake` (a test double, development only) |
| `HSS_EDGE_CAMERA_LAB_URL` | Required with `camera-lab`. `http://127.0.0.1:<port>` or `http://localhost:<port>` |
| `HSS_EDGE_CAMERA_LAB_POLL_SEC` | Period of the bench reads, 1 to 10 s (the window of the photo proofs). Default 2 |
| `HSS_EDGE_OBSERVATION_PERIOD_SEC` | Period of the `observations`, 60 to 3600 s. Default 300 |
| `HSS_EDGE_UPLOAD_URL` | Optional. Cloud base URL for the evidence upload: `https://host[:port]` only |
| `HSS_EDGE_UPLOAD_TOKEN` | Required with `HSS_EDGE_UPLOAD_URL`. Bearer token, 32 to 512 visible ASCII characters |
| `HSS_EDGE_UPLOAD_CA_FILE` | Optional. PEM file of the CA that signs the upload server. Default: the system store |
| `HSS_EDGE_LIVE_RELAY_URL` | Optional. Cloud media relay for live video: `rtsp://host:port` only. Needs `camera-lab` |
| `HSS_EDGE_ALLOW_PLAIN_RTSP` | Must be `test-bench-video` for a relay outside the local network (ADR 0035) |
| `HSS_EDGE_FFMPEG` | Optional. Path of the ffmpeg binary of the live publisher. Default `ffmpeg` |
| `HSS_EDGE_CMD_SIGNING_KEY` | Optional. Ed25519 key (PEM) of the cloud commands. Default `<TLS dir>/cmd-signing.pub` |

SSRF rule (`AGENTS.md` 5.8): both URLs come from configuration only. The bench URL is loopback only; the upload URL
is HTTPS only. Neither may carry credentials, a path, a query or a fragment.
"""

from __future__ import annotations

import ipaddress
import os
import re
import stat
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from .contract.envelope import decode_json
from .contract.ids import is_point_id
from .contract.validate import data_check

TLS_FILES = ("ca.crt", "client.crt", "client.key")
SOURCES = ("camera-lab", "fake")
LOOPBACK_HOSTS = ("127.0.0.1", "localhost")
TOKEN = re.compile(r"[\x21-\x7e]{32,512}", re.ASCII)
MAX_CA_FILE_BYTES = 1024 * 1024
MAX_INVENTORY_BYTES = 64 * 1024
DEFAULT_HEARTBEAT_SEC = 60


class ConfigError(ValueError):
    """The configuration is invalid. The message names the variable, never a secret."""


@dataclass(frozen=True)
class CameraLabConfig:
    port: int
    poll_sec: int = 2
    observation_period_sec: int = 300


@dataclass(frozen=True)
class UploadConfig:
    host: str
    port: int
    # Never printed: the token stays out of `repr`, so it cannot reach a log through the configuration.
    token: str = field(repr=False)
    ca_file: Path | None = None


@dataclass(frozen=True)
class LiveRelayConfig:
    host: str
    port: int
    ffmpeg: str
    signing_key: Path


@dataclass(frozen=True)
class Config:
    point_id: str
    mqtt_host: str
    mqtt_port: int
    tls_dir: Path
    data_dir: Path
    inventory: dict[str, Any]
    heartbeat_sec: int
    source: str
    camera_lab: CameraLabConfig | None = None
    upload: UploadConfig | None = None
    live: LiveRelayConfig | None = None

    @property
    def outbox_dir(self) -> Path:
        return self.data_dir / "outbox"


def _required(env: Mapping[str, str], name: str) -> str:
    value = env.get(name, "").strip()
    if value == "":
        raise ConfigError(f"{name} is required")
    return value


def _broker(url: str) -> tuple[str, int]:
    try:
        parts = urlsplit(url)
        port = parts.port or 8883
    except ValueError as error:
        raise ConfigError("HSS_EDGE_MQTT_URL is not a valid URL") from error
    if parts.scheme != "mqtts":
        raise ConfigError("HSS_EDGE_MQTT_URL must use mqtts:// (TLS is mandatory)")
    if not parts.hostname:
        raise ConfigError("HSS_EDGE_MQTT_URL has no host")
    if parts.username is not None or parts.password is not None:
        raise ConfigError("HSS_EDGE_MQTT_URL must not carry credentials (the edge uses mutual TLS)")
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        raise ConfigError("HSS_EDGE_MQTT_URL must be only mqtts://host:port")
    return parts.hostname, port


def _tls_dir(value: str) -> Path:
    folder = Path(value)
    missing = [name for name in TLS_FILES if not (folder / name).is_file()]
    if missing:
        raise ConfigError(f"HSS_EDGE_TLS_DIR lacks {', '.join(missing)}")
    # The private key identifies the point: no other user of the device may read it.
    if stat.S_IMODE((folder / "client.key").stat().st_mode) & 0o077:
        raise ConfigError("client.key of HSS_EDGE_TLS_DIR must be readable by its owner only (mode 0600 or 0400)")
    return folder


def _data_dir(value: str) -> Path:
    folder = Path(value)
    try:
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    except OSError as error:
        raise ConfigError("HSS_EDGE_DATA_DIR cannot be created") from error
    if not os.access(folder, os.W_OK):
        raise ConfigError("HSS_EDGE_DATA_DIR is not writable")
    return folder


def load_inventory(path: Path, point_id: str) -> dict[str, Any]:
    """Read and validate the contract `inventory` of the point."""
    if not path.is_file():
        raise ConfigError("HSS_EDGE_INVENTORY_FILE is not a regular file")
    try:
        with path.open("rb") as handle:
            raw = handle.read(MAX_INVENTORY_BYTES + 1)
    except OSError as error:
        raise ConfigError("HSS_EDGE_INVENTORY_FILE cannot be read") from error
    if len(raw) > MAX_INVENTORY_BYTES:
        raise ConfigError("HSS_EDGE_INVENTORY_FILE is larger than 64 KiB")
    try:
        inventory = decode_json(raw)
    except ValueError as error:
        raise ConfigError("HSS_EDGE_INVENTORY_FILE is not valid JSON") from error
    issues = data_check("inventory", inventory)
    if issues:
        raise ConfigError(f"HSS_EDGE_INVENTORY_FILE breaks the contract: {'; '.join(issues[:5])}")
    if not isinstance(inventory, dict) or inventory["pointId"] != point_id:
        raise ConfigError("HSS_EDGE_INVENTORY_FILE describes another point than HSS_EDGE_POINT_ID")
    return inventory


def _integer(env: Mapping[str, str], name: str, default: int, low: int, high: int) -> int:
    value = env.get(name, "").strip()
    if value == "":
        return default
    if not value.isascii() or not value.isdigit() or not low <= int(value) <= high:
        raise ConfigError(f"{name} must be an integer from {low} to {high}")
    return int(value)


def _heartbeat(env: Mapping[str, str]) -> int:
    return _integer(env, "HSS_EDGE_HEARTBEAT_SEC", DEFAULT_HEARTBEAT_SEC, 5, 3600)


def _url_parts(name: str, url: str, scheme: str) -> tuple[str, int | None]:
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError as error:
        raise ConfigError(f"{name} is not a valid URL") from error
    if parts.scheme != scheme:
        raise ConfigError(f"{name} must use {scheme}://")
    if not parts.hostname:
        raise ConfigError(f"{name} has no host")
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise ConfigError(f"{name} must not carry credentials")
    if parts.path not in ("", "/") or parts.query or parts.fragment or "?" in url or "#" in url:
        raise ConfigError(f"{name} must be only {scheme}://host:port")
    return parts.hostname, port


def _camera_lab(env: Mapping[str, str]) -> CameraLabConfig:
    name = "HSS_EDGE_CAMERA_LAB_URL"
    host, port = _url_parts(name, _required(env, name), "http")
    # The bench has no authentication and listens on the loopback interface only (ADR 0033).
    if host not in LOOPBACK_HOSTS:
        raise ConfigError(f"{name} must point to 127.0.0.1 or localhost (the bench is local only)")
    if port is None or port == 0:
        raise ConfigError(f"{name} must name the port of the bench")
    return CameraLabConfig(
        port=port,
        poll_sec=_integer(env, "HSS_EDGE_CAMERA_LAB_POLL_SEC", 2, 1, 10),
        observation_period_sec=_integer(env, "HSS_EDGE_OBSERVATION_PERIOD_SEC", 300, 60, 3600),
    )


def _upload(env: Mapping[str, str]) -> UploadConfig | None:
    url = env.get("HSS_EDGE_UPLOAD_URL", "").strip()
    token = env.get("HSS_EDGE_UPLOAD_TOKEN", "")
    if url == "":
        if token != "":
            raise ConfigError("HSS_EDGE_UPLOAD_TOKEN needs HSS_EDGE_UPLOAD_URL")
        return None
    host, port = _url_parts("HSS_EDGE_UPLOAD_URL", url, "https")
    if token == "":
        raise ConfigError("HSS_EDGE_UPLOAD_TOKEN is required with HSS_EDGE_UPLOAD_URL")
    if TOKEN.fullmatch(token) is None:
        raise ConfigError("HSS_EDGE_UPLOAD_TOKEN must have 32 to 512 visible ASCII characters")
    ca_value = env.get("HSS_EDGE_UPLOAD_CA_FILE", "").strip()
    ca_file = None
    if ca_value != "":
        ca_file = Path(ca_value)
        if not ca_file.is_file() or ca_file.stat().st_size > MAX_CA_FILE_BYTES:
            raise ConfigError("HSS_EDGE_UPLOAD_CA_FILE is not a regular file of 1 MiB at most")
    return UploadConfig(host, port or 443, token, ca_file)


# Test-bench video: simulated video, or a bench camera that never shows real people (ADR 0035, decision 7).
PLAIN_RTSP_ACK = "test-bench-video"


def _local_network_host(host: str) -> bool:
    """A single-label name (a Compose or Kubernetes service, `media-relay`) or a private, loopback or link-local IP."""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return "." not in host
    return address.is_private or address.is_loopback or address.is_link_local


def _live(env: Mapping[str, str], source: str, tls_dir: Path) -> LiveRelayConfig | None:
    url = env.get("HSS_EDGE_LIVE_RELAY_URL", "").strip()
    if url == "":
        return None
    if source != "camera-lab":
        raise ConfigError("HSS_EDGE_LIVE_RELAY_URL needs HSS_EDGE_SOURCE=camera-lab (the video comes from the bench)")
    host, port = _url_parts("HSS_EDGE_LIVE_RELAY_URL", url, "rtsp")
    # RTSP has no TLS: the video and the session token travel in clear. Over the internet (the AKS DEV edge port 8554)
    # that is accepted for test-bench video only (never real people), and the operator says so explicitly (ADR 0035).
    if not _local_network_host(host) and env.get("HSS_EDGE_ALLOW_PLAIN_RTSP", "") != PLAIN_RTSP_ACK:
        raise ConfigError(
            "HSS_EDGE_LIVE_RELAY_URL is outside the local network and RTSP has no TLS: "
            f"set HSS_EDGE_ALLOW_PLAIN_RTSP={PLAIN_RTSP_ACK} (test-bench video only, never real people, ADR 0035)"
        )
    ffmpeg = env.get("HSS_EDGE_FFMPEG", "").strip() or "ffmpeg"
    key = Path(env.get("HSS_EDGE_CMD_SIGNING_KEY", "").strip() or tls_dir / "cmd-signing.pub")
    if not key.is_file():
        raise ConfigError("HSS_EDGE_CMD_SIGNING_KEY is not a file (live video needs the command signing key)")
    return LiveRelayConfig(host, port or 8554, ffmpeg, key)


def load_config(env: Mapping[str, str] | None = None) -> Config:
    env = os.environ if env is None else env
    point_id = _required(env, "HSS_EDGE_POINT_ID")
    if not is_point_id(point_id):
        raise ConfigError("HSS_EDGE_POINT_ID must look like P-11")
    host, port = _broker(_required(env, "HSS_EDGE_MQTT_URL"))
    tls_dir = _tls_dir(_required(env, "HSS_EDGE_TLS_DIR"))
    heartbeat_sec = _heartbeat(env)
    source = _required(env, "HSS_EDGE_SOURCE")
    if source not in SOURCES:
        raise ConfigError(f"HSS_EDGE_SOURCE must be one of: {', '.join(SOURCES)}")
    # A real source exists: the test double needs an explicit development switch (apps/edge/AGENTS.md 4.10).
    if source == "fake" and env.get("HSS_EDGE_ALLOW_FAKE_SOURCE", "") != "1":
        raise ConfigError("HSS_EDGE_SOURCE=fake is a test double: set HSS_EDGE_ALLOW_FAKE_SOURCE=1 (development only)")
    camera_lab = _camera_lab(env) if source == "camera-lab" else None
    upload = _upload(env)
    inventory = load_inventory(Path(_required(env, "HSS_EDGE_INVENTORY_FILE")), point_id)
    data_dir = _data_dir(_required(env, "HSS_EDGE_DATA_DIR"))
    live = _live(env, source, tls_dir)
    return Config(point_id, host, port, tls_dir, data_dir, inventory, heartbeat_sec, source, camera_lab, upload, live)
