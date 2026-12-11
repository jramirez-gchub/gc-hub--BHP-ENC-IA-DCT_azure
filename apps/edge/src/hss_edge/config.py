"""Configuration from environment variables only. Invalid configuration raises `ConfigError` with a clear message.

| Variable | Meaning |
| --- | --- |
| `HSS_EDGE_POINT_ID` | Point id, for example `P-11`. Also the MQTT client id and the certificate CN |
| `HSS_EDGE_MQTT_URL` | Broker URL, `mqtts://host:port` (TLS only; port 8883 by default) |
| `HSS_EDGE_TLS_DIR` | Folder with `ca.crt`, `client.crt` and `client.key` |
| `HSS_EDGE_DATA_DIR` | Writable folder. The outbox lives in `<dir>/outbox` |
| `HSS_EDGE_INVENTORY_FILE` | JSON file with the contract `inventory` of the point |
| `HSS_EDGE_HEARTBEAT_SEC` | Period of the `state` heartbeat, 5 to 3600 s. Default 60 |
| `HSS_EDGE_SOURCE` | Source of cameras and events. Values: `fake` |
"""

from __future__ import annotations

import os
import stat
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from .contract.envelope import decode_json
from .contract.ids import is_point_id
from .contract.validate import data_check

TLS_FILES = ("ca.crt", "client.crt", "client.key")
SOURCES = ("fake",)
MAX_INVENTORY_BYTES = 64 * 1024
DEFAULT_HEARTBEAT_SEC = 60


class ConfigError(ValueError):
    """The configuration is invalid. The message names the variable, never a secret."""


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


def _heartbeat(env: Mapping[str, str]) -> int:
    value = env.get("HSS_EDGE_HEARTBEAT_SEC", "").strip()
    if value == "":
        return DEFAULT_HEARTBEAT_SEC
    if not value.isascii() or not value.isdigit() or not 5 <= int(value) <= 3600:
        raise ConfigError("HSS_EDGE_HEARTBEAT_SEC must be an integer from 5 to 3600")
    return int(value)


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
    inventory = load_inventory(Path(_required(env, "HSS_EDGE_INVENTORY_FILE")), point_id)
    data_dir = _data_dir(_required(env, "HSS_EDGE_DATA_DIR"))
    return Config(point_id, host, port, tls_dir, data_dir, inventory, heartbeat_sec, source)
