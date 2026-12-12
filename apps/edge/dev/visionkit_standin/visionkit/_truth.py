"""Ground truth of the simulated world for the stand-in: the frame code reader and the truth client.

The coded stream of the simulator (`rtsp://mediamtx:8554/lab-<camera>`) carries a frame code in its OSD strip: the
tick at which the frame was rendered (`apps/simulator/src/video/frame-code.ts`). The stand-in reads the code from
the frame it gets and asks the simulator for the truth of that tick (`GET /truth/<camera>?tick=<n>`, port 8710):
the persons, their boxes, their head boxes, helmet, vest and phone. No model runs.

Fail closed: without a readable code, or without the truth of the tick, `lookup` returns None. The classes then give
a black frame and no persons. A real camera has no code: an image of it leaves the stand-in only if noise passes the
sync, contrast, border and CRC-8 checks by chance AND names a tick that has truth. The probability is low, not zero:
the guard variable VISIONKIT_STANDIN_SIMULATED_ONLY and the rule "simulated video only" stay the main controls.

Configuration (environment, validated once, on first use):
- VISIONKIT_STANDIN_TRUTH_URL: `http://<host>:<port>` of the simulator. http only, no credentials, no path.
- VISIONKIT_STANDIN_CAMERA: the camera id of the simulated world (`p01-pan1`).
- VISIONKIT_STANDIN_TRUTH_TOKEN_FILE: absolute path of the file with the truth token (default
  /run/camera-lab/truth-token). A regular file of the process user, mode 0600 or 0400, no symbolic link. The token
  never goes into a process argument, a log, an error message or a `repr`.

This module imports numpy only inside `read_tick`: the pure-logic tests run with the standard library.
"""

from __future__ import annotations

import http.client
import json
import math
import os
import re
import stat
import threading
import time
from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

URL_VARIABLE = "VISIONKIT_STANDIN_TRUTH_URL"
CAMERA_VARIABLE = "VISIONKIT_STANDIN_CAMERA"
TOKEN_FILE_VARIABLE = "VISIONKIT_STANDIN_TRUTH_TOKEN_FILE"  # noqa: S105 - a variable name, not a secret
DEFAULT_TOKEN_FILE = "/run/camera-lab/truth-token"  # noqa: S105 - a path, not a secret

# ---------------------------------------------------------------- frame code (apps/simulator/src/video/frame-code.ts)
CELLS = 28
SYNC = (1, 0, 1, 0)
CELL_DIVISOR = 160
CELL_MIN = 4
X0_FRACTION = 0.6
Y0_FRACTION = 0.0125
TICK_SPACE = 65536
# Least luma difference between the white and the black sync cells. Below it the strip is not a code.
MIN_CONTRAST = 64.0

# ---------------------------------------------------------------- truth client limits
TIMEOUT_SEC = 0.3
MAX_RESPONSE_BYTES = 256 * 1024
MAX_PERSONS = 200
MAX_ZONES = 64
MAX_ZONE_POINTS = 512
MAX_DIMENSION = 10_000
CACHE_SIZE = 64
# The truth of a tick does not change, but a reset of the world starts the ticks again: keep it a short time.
FOUND_TTL_SEC = 10.0
MISSING_TTL_SEC = 2.0
# After a network failure, no request for this long: a stand-in that waits on a dead server would stall the bench.
BACKOFF_SEC = 1.0

HOST = re.compile(r"[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?", re.ASCII)
CAMERA = re.compile(r"p[0-9]{2}-[a-z0-9]{1,32}", re.ASCII)
TOKEN = re.compile(r"[A-Za-z0-9._~+/=-]{16,512}", re.ASCII)
MAX_TOKEN_FILE_BYTES = 1024

Box = tuple[float, float, float, float]


class ConfigError(RuntimeError):
    """The configuration of the truth client is not valid. The message names the variable, never the value."""


class TruthUnavailable(Exception):  # noqa: N818 - a state, not a programming error
    """The simulator did not answer, or answered something the client does not accept."""


# ---------------------------------------------------------------- frame code


def _round_half_up(value: float) -> int:
    return math.floor(value + 0.5)


def geometry(width: int, height: int) -> tuple[int, int, int]:
    """(cell, x0, y0): cell side and top-left pixel of the first data cell, as in `frameCodeGeometry`."""
    return (
        max(CELL_MIN, _round_half_up(width / CELL_DIVISOR)),
        _round_half_up(width * X0_FRACTION),
        _round_half_up(height * Y0_FRACTION),
    )


def code_rect(width: int, height: int) -> tuple[int, int, int, int]:
    """[x, y, w, h] of the code with its quiet border, as in `frameCodeRect`."""
    cell, x0, y0 = geometry(width, height)
    return (x0 - cell, y0 - cell, (CELLS + 2) * cell, 3 * cell)


def crc8(data: bytes | list[int]) -> int:
    """CRC-8, polynomial 0x07, initial value 0x00, no reflection, no final XOR."""
    crc = 0
    for byte in data:
        crc ^= byte & 0xFF
        for _ in range(8):
            crc = ((crc << 1) ^ 0x07) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def encode(tick: int) -> list[int]:
    """The 28 bits of the code of `tick` (tests, and the drawing helper of the tests)."""
    if tick < 0:
        raise ValueError("tick must be non-negative")
    t = tick % TICK_SPACE
    bits = list(SYNC)
    bits += [(t >> k) & 1 for k in range(15, -1, -1)]
    crc = crc8([t >> 8, t & 0xFF])
    bits += [(crc >> k) & 1 for k in range(7, -1, -1)]
    return bits


def decode_bits(bits: list[int]) -> int | None:
    """`tick mod 65536` of 28 bits, or None when the sync or the CRC does not match."""
    if len(bits) != CELLS or tuple(bits[:4]) != SYNC:
        return None
    tick = 0
    for bit in bits[4:20]:
        tick = (tick << 1) | bit
    crc = 0
    for bit in bits[20:28]:
        crc = (crc << 1) | bit
    return tick if crc8([tick >> 8, tick & 0xFF]) == crc else None


def read_tick(bgr: Any) -> int | None:
    """`tick mod 65536` of the frame code of a BGR frame, or None.

    The geometry follows the frame size. Each cell is the mean luma of its inner half. The threshold is the midpoint
    between the white and the black sync cells, so it follows the contrast that H.264 and JPEG leave. The sync, the
    quiet border (darker than the threshold) and the CRC must match.
    """
    import numpy as np

    if not isinstance(bgr, np.ndarray) or bgr.ndim != 3 or bgr.shape[2] < 3 or bgr.dtype != np.uint8:
        return None
    height, width = bgr.shape[:2]
    cell, x0, y0 = geometry(width, height)
    inset = cell // 4
    if x0 - cell < 0 or y0 - cell < 0 or x0 + (CELLS + 1) * cell > width or y0 + 2 * cell > height:
        return None
    band = bgr[y0 - cell : y0 + 2 * cell, x0 - cell : x0 + (CELLS + 1) * cell, :3].astype(np.float32)
    luma = 0.114 * band[..., 0] + 0.587 * band[..., 1] + 0.299 * band[..., 2]

    def mean(row: int, column: int) -> float:
        """Mean luma of the inner half of the cell at (row, column) of the band (row 1, column 1 = first data cell)."""
        ya, yb = row * cell + inset, (row + 1) * cell - inset
        xa, xb = column * cell + inset, (column + 1) * cell - inset
        return float(luma[ya:yb, xa:xb].mean())

    means = [mean(1, k + 1) for k in range(CELLS)]
    white = (means[0] + means[2]) / 2
    black = (means[1] + means[3]) / 2
    if white - black < MIN_CONTRAST:
        return None
    threshold = (white + black) / 2
    # The quiet border: the cells left and right of the row and the rows above and below the sync cells.
    border = [mean(1, 0), mean(1, CELLS + 1)] + [mean(row, k) for row in (0, 2) for k in range(1, 5)]
    if any(value >= threshold for value in border):
        return None
    return decode_bits([1 if value >= threshold else 0 for value in means])


# ---------------------------------------------------------------- configuration


@dataclass(frozen=True)
class Config:
    host: str
    port: int
    camera: str
    token: str = field(repr=False)


def _read_token(path: str) -> str:
    if not os.path.isabs(path):
        raise ConfigError(f"{TOKEN_FILE_VARIABLE} must be an absolute path")
    try:
        handle = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except OSError:
        raise ConfigError(f"{TOKEN_FILE_VARIABLE}: the token file cannot be opened") from None
    try:
        info = os.fstat(handle)
        if not stat.S_ISREG(info.st_mode):
            raise ConfigError(f"{TOKEN_FILE_VARIABLE}: the token file is not a regular file")
        if info.st_uid != os.getuid():
            raise ConfigError(f"{TOKEN_FILE_VARIABLE}: the token file belongs to another user")
        if info.st_mode & 0o077:
            raise ConfigError(f"{TOKEN_FILE_VARIABLE}: the token file must have mode 0600 or 0400")
        raw = os.read(handle, MAX_TOKEN_FILE_BYTES + 1)
    finally:
        os.close(handle)
    if len(raw) > MAX_TOKEN_FILE_BYTES:
        raise ConfigError(f"{TOKEN_FILE_VARIABLE}: the token file is too large")
    try:
        token = raw.decode("ascii").rstrip("\n")
    except UnicodeDecodeError:
        raise ConfigError(f"{TOKEN_FILE_VARIABLE}: the token is not valid") from None
    if not TOKEN.fullmatch(token):
        raise ConfigError(f"{TOKEN_FILE_VARIABLE}: the token is not valid")
    return token


def load_config(environ: Mapping[str, str] | None = None) -> Config:
    env = os.environ if environ is None else environ
    url = env.get(URL_VARIABLE, "")
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        raise ConfigError(f"{URL_VARIABLE} must be http://<host>:<port>") from None
    host = parts.hostname or ""
    if (
        parts.scheme != "http"
        or parts.username is not None
        or parts.password is not None
        or "@" in parts.netloc
        or parts.path not in ("", "/")
        or parts.query
        or parts.fragment
        or port is None
        or not 1 <= port <= 65535
        or not HOST.fullmatch(host)
    ):
        raise ConfigError(f"{URL_VARIABLE} must be http://<host>:<port>, without credentials, path or query")
    camera = env.get(CAMERA_VARIABLE, "")
    if not CAMERA.fullmatch(camera):
        raise ConfigError(f"{CAMERA_VARIABLE} must match p[0-9]{{2}}-[a-z0-9]+")
    token = _read_token(env.get(TOKEN_FILE_VARIABLE, DEFAULT_TOKEN_FILE))
    return Config(host, port, camera, token)


# ---------------------------------------------------------------- truth documents


@dataclass(frozen=True)
class TruthPerson:
    track: int
    box: Box
    head: Box | None
    helmet: bool
    vest: bool
    phone: bool


@dataclass(frozen=True)
class Truth:
    tick: int
    width: int
    height: int
    persons: tuple[TruthPerson, ...]


@dataclass(frozen=True)
class TruthZone:
    zone_id: str
    contract_id: str | None
    kind: str
    polygon: tuple[tuple[float, float], ...]


def _int(value: Any, low: int, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise TruthUnavailable("bad integer")
    return value


def _unit(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise TruthUnavailable("bad number")
    if not 0.0 <= value <= 1.0:
        raise TruthUnavailable("number out of 0..1")
    return float(value)


def _box(value: Any) -> Box:
    if not isinstance(value, list) or len(value) != 4:
        raise TruthUnavailable("bad box")
    x, y, w, h = (_unit(v) for v in value)
    # The simulator rounds each value to 5 decimals: the sum may pass 1 by a little.
    if x + w > 1.0 + 1e-4 or y + h > 1.0 + 1e-4:
        raise TruthUnavailable("box out of the frame")
    return (x, y, w, h)


def _bool(value: Any) -> bool:
    if not isinstance(value, bool):
        raise TruthUnavailable("bad boolean")
    return value


def _frame(value: Any) -> tuple[int, int]:
    if not isinstance(value, dict):
        raise TruthUnavailable("bad frame")
    return _int(value.get("width"), 1, MAX_DIMENSION), _int(value.get("height"), 1, MAX_DIMENSION)


def parse_truth(document: Any, camera: str, tick16: int) -> Truth:
    """Checks every field of a `/truth/<camera>?tick=` answer. Raises TruthUnavailable on any mismatch."""
    if not isinstance(document, dict) or document.get("cameraId") != camera:
        raise TruthUnavailable("bad document")
    tick = _int(document.get("tick"), 0, 2**53)
    if tick % TICK_SPACE != tick16:
        raise TruthUnavailable("tick does not match")
    width, height = _frame(document.get("frame"))
    raw = document.get("persons")
    if not isinstance(raw, list) or len(raw) > MAX_PERSONS:
        raise TruthUnavailable("bad persons")
    persons = []
    for item in raw:
        if not isinstance(item, dict):
            raise TruthUnavailable("bad person")
        head = item.get("head")
        persons.append(
            TruthPerson(
                track=_int(item.get("track"), 0, 2**31 - 1),
                box=_box(item.get("box")),
                head=None if head is None else _box(head),
                helmet=_bool(item.get("helmet")),
                vest=_bool(item.get("vest")),
                phone=_bool(item.get("phone")),
            )
        )
        _int(item.get("visiblePx"), 0, MAX_DIMENSION * MAX_DIMENSION)
    return Truth(tick, width, height, tuple(persons))


def parse_zones(document: Any, camera: str) -> list[TruthZone]:
    """Checks every field of a `/truth/<camera>/zones` answer. Raises TruthUnavailable on any mismatch."""
    if not isinstance(document, dict) or document.get("cameraId") != camera:
        raise TruthUnavailable("bad document")
    _frame(document.get("frame"))
    raw = document.get("zones")
    if not isinstance(raw, list) or len(raw) > MAX_ZONES:
        raise TruthUnavailable("bad zones")
    zones = []
    for item in raw:
        if not isinstance(item, dict):
            raise TruthUnavailable("bad zone")
        zone_id, contract_id, kind = item.get("id"), item.get("contractId"), item.get("kind")
        if not isinstance(zone_id, str) or not 1 <= len(zone_id) <= 64:
            raise TruthUnavailable("bad zone id")
        if contract_id is not None and (not isinstance(contract_id, str) or not 1 <= len(contract_id) <= 16):
            raise TruthUnavailable("bad contract id")
        if kind not in ("exclusion", "no_phone"):
            raise TruthUnavailable("bad zone kind")
        polygon = item.get("polygon")
        if not isinstance(polygon, list) or not 3 <= len(polygon) <= MAX_ZONE_POINTS:
            raise TruthUnavailable("bad polygon")
        points = []
        for point in polygon:
            if not isinstance(point, list) or len(point) != 2:
                raise TruthUnavailable("bad point")
            points.append((_unit(point[0]), _unit(point[1])))
        zones.append(TruthZone(zone_id, contract_id, kind, tuple(points)))
    return zones


# ---------------------------------------------------------------- client


class Client:
    """Thread safe: one keep-alive connection per thread, one lock for the cache and the back-off."""

    def __init__(self, config: Config) -> None:
        self.config = config
        self._local = threading.local()
        self._lock = threading.Lock()
        self._cache: OrderedDict[int, tuple[float, Truth | None]] = OrderedDict()
        self._down_until = 0.0

    def __repr__(self) -> str:
        return f"Client(host={self.config.host!r}, port={self.config.port}, camera={self.config.camera!r})"

    def _connection(self) -> http.client.HTTPConnection:
        connection = getattr(self._local, "connection", None)
        if connection is None:
            connection = http.client.HTTPConnection(self.config.host, self.config.port, timeout=TIMEOUT_SEC)
            self._local.connection = connection
        return connection

    def _drop(self) -> None:
        connection = getattr(self._local, "connection", None)
        if connection is not None:
            connection.close()
        self._local.connection = None

    def _get(self, path: str) -> tuple[int, bytes]:
        """GET on the simulator. Status and body (at most MAX_RESPONSE_BYTES). Raises TruthUnavailable."""
        headers = {"Authorization": f"Bearer {self.config.token}", "Accept": "application/json"}
        for attempt in (0, 1):
            connection = self._connection()
            reused = connection.sock is not None
            try:
                connection.request("GET", path, headers=headers)
                response = connection.getresponse()
                body = response.read(MAX_RESPONSE_BYTES + 1)
                if len(body) > MAX_RESPONSE_BYTES or not response.isclosed():
                    # Too large, or a body left unread: the connection cannot be reused.
                    self._drop()
                if len(body) > MAX_RESPONSE_BYTES:
                    raise TruthUnavailable("response too large")
                content_type = (response.getheader("content-type") or "").split(";")[0].strip()
                if response.status == 200 and content_type != "application/json":
                    raise TruthUnavailable("bad content type")
                return response.status, body
            except (http.client.RemoteDisconnected, ConnectionResetError, BrokenPipeError):
                # A keep-alive connection the server closed: one new attempt.
                self._drop()
                if attempt == 0 and reused:
                    continue
                raise TruthUnavailable("connection closed") from None
            except (OSError, http.client.HTTPException):
                self._drop()
                raise TruthUnavailable("no answer") from None
        raise TruthUnavailable("no answer")

    def frame(self, tick16: int) -> Truth | None:
        """The truth of the frame coded with `tick16`, or None (no truth, no answer, bad answer)."""
        if not 0 <= tick16 < TICK_SPACE:
            return None
        now = time.monotonic()
        with self._lock:
            cached = self._cache.get(tick16)
            if cached is not None and cached[0] > now:
                self._cache.move_to_end(tick16)
                return cached[1]
            if now < self._down_until:
                return None
        try:
            status, body = self._get(f"/truth/{self.config.camera}?tick={tick16}")
            if status == 200:
                truth: Truth | None = parse_truth(json.loads(body), self.config.camera, tick16)
                ttl = FOUND_TTL_SEC
            elif status == 404:
                truth, ttl = None, MISSING_TTL_SEC
            else:
                raise TruthUnavailable("unexpected status")
        except (TruthUnavailable, ValueError):
            with self._lock:
                self._down_until = time.monotonic() + BACKOFF_SEC
            return None
        with self._lock:
            self._cache[tick16] = (time.monotonic() + ttl, truth)
            self._cache.move_to_end(tick16)
            while len(self._cache) > CACHE_SIZE:
                self._cache.popitem(last=False)
        return truth

    def lookup(self, bgr: Any) -> Truth | None:
        """The truth of a BGR frame: its frame code, then the truth of that tick. None when either is missing."""
        tick16 = read_tick(bgr)
        return None if tick16 is None else self.frame(tick16)

    def zones(self) -> list[TruthZone]:
        """The `exclusion` and `no_phone` zones of the camera, in the image. Raises TruthUnavailable."""
        status, body = self._get(f"/truth/{self.config.camera}/zones")
        if status != 200:
            raise TruthUnavailable("no zones")
        try:
            return parse_zones(json.loads(body), self.config.camera)
        except ValueError:
            raise TruthUnavailable("bad zones") from None


# The client of the process: an empty list, or a list with 1 client.
_shared: list[Client] = []
_shared_lock = threading.Lock()


def client() -> Client:
    """The client of the process. The configuration is read once; a bad configuration raises ConfigError."""
    with _shared_lock:
        if not _shared:
            _shared.append(Client(load_config()))
        return _shared[0]


def reset() -> None:
    """Forget the client of the process (tests)."""
    with _shared_lock:
        _shared.clear()
