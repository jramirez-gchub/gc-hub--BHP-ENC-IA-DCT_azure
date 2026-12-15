"""HTTP server of the edge input API: routing, authentication and limits. Standard library only.

The server knows HTTP and the request schemas. What a request means is the work of the `Backend` (`sources/api.py`).

Rules (`apps/edge/AGENTS.md` section 4: every request is untrusted input):
- Authentication first: every request needs `Authorization: Bearer <token>`, compared in constant time. A request
  without the token gets 401 for any path and any method, so it learns nothing about the routes.
- Only the listed methods and exact paths. A path is matched as it arrived in the request line: no decoding, no
  normalization. The `eventId` of a path matches `^[A-Za-z0-9_-]{1,64}$` before any use and never becomes a file
  path.
- HTTP/1.0 and HTTP/1.1 only. Every reply has a status line and headers, also the reply to a request line the
  server cannot parse.
- A body needs `Content-Length`, checked before any read: 256 KiB for JSON, 1 MiB for a photo. `Transfer-Encoding`
  is refused. The server reads exactly that many bytes.
- Before the token is checked the server reads little and waits little: the request line and the headers have
  `MAX_HEAD_BYTES` in total (414 or 431 over it) and `HEAD_DEADLINE_SEC` from the first byte, and a new connection
  has `HEAD_DEADLINE_SEC` to send its first byte. A 401 always closes the connection. So a client without the token
  holds a connection slot for a few seconds at most, and a few kilobytes of memory.
- Deadlines: a request has `REQUEST_DEADLINE_SEC` from its first byte to the end of its body (a watchdog shuts the
  socket down, so a sender that drips bytes cannot hold a thread). A connection may stay idle for
  `IDLE_TIMEOUT_SEC` only after a request with the token. The reply has `REQUEST_DEADLINE_SEC` to leave.
- At most `MAX_CONNECTIONS` connections at a time. When all are taken, a new connection takes the place of the
  oldest one that never showed the token; a connection that showed the token is never closed for another. With no
  such place, the new connection gets 503 and is closed. So connections without the token cannot keep the sender
  out by number alone. Limit: a local process that opens connections faster than the sender shows its token can
  still push it out; the complete control is an access check of the operating system on the socket.
- No file serving, no CORS header, no version in the `Server` header.
- Logs: an event name, the operation, a status and a count. Never a body, a header value, a token or a path. A
  refusal is logged at most once per `REFUSAL_LOG_SEC` for each (operation, status, code), with its count.
- Errors: `{"error": {"code", "issues": [{"path", "code"}]}}`. Codes only, never the value that was received.
"""

from __future__ import annotations

import contextlib
import functools
import hmac
import http.client
import io
import json
import math
import re
import socket
import socketserver
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Protocol, cast

from ..log import Logger
from .schema import Issue, body_issues

MAX_JSON_BYTES = 256 * 1024
MAX_PHOTO_BYTES = 1_048_576
# Request line plus headers. The standard library alone accepts 100 header lines of 65536 bytes.
MAX_HEAD_BYTES = 16 * 1024
MAX_CONNECTIONS = 8
REQUEST_DEADLINE_SEC = 5.0
# A new connection has this long to send its first byte, and every request this long to send its line and headers.
HEAD_DEADLINE_SEC = 2.0
# Only for a connection whose last request had the token.
IDLE_TIMEOUT_SEC = 15.0
WATCHDOG_PERIOD_SEC = 0.25
# A refused request with a body: the server reads and drops up to this much before it closes, so the reply is not
# lost in a connection reset.
LINGER_BYTES = MAX_PHOTO_BYTES + 64 * 1024
LINGER_SEC = 1.0
# The accept loop waits this long for the thread of a connection that lost its place.
EVICT_WAIT_SEC = 0.25
REFUSAL_LOG_SEC = 10.0
MAX_REFUSAL_KEYS = 200
STOP_TIMEOUT_SEC = 5.0
SERVER_NAME = "hss-edge"
JPEG_MAGIC = b"\xff\xd8\xff"
MAX_DIGITS = 400
LONG_NUMBER = re.compile(rb"[0-9]{%d}" % MAX_DIGITS)
EVENT_PATH = re.compile(r"/v1/events/([A-Za-z0-9_-]{1,64})/(thumbnail|clip)", re.ASCII)
CAMERA_QUERY = re.compile(r"cameraId=(P-\d{2}-(?:PAN|PTZ)-[1-8])", re.ASCII)
CHARSET = re.compile(r"charset=\"?utf-8\"?", re.ASCII | re.IGNORECASE)
# Operation -> method, for the exact paths.
ROUTES: Mapping[str, tuple[str, str]] = {
    "/v1/status": ("status", "GET"),
    "/v1/point": ("point", "GET"),
    "/v1/events": ("events", "POST"),
    "/v1/cameras": ("cameras", "POST"),
    "/v1/frames": ("frames", "POST"),
    "/v1/metrics": ("metrics", "POST"),
    "/v1/movement": ("movement", "GET"),
}
# Operation -> schema of `components.schemas` of the OpenAPI document.
BODY_SCHEMAS: Mapping[str, str] = {
    "events": "EventsRequest",
    "cameras": "CamerasRequest",
    "frames": "FramesRequest",
    "metrics": "MetricsRequest",
}
# Errors the standard library handler raises while it parses a request -> (status, code) of this API.
PARSE_ERRORS: Mapping[int, tuple[int, str]] = {
    400: (400, "bad_request"),
    408: (408, "request_timeout"),
    414: (414, "uri_too_long"),
    431: (431, "headers_too_large"),
    505: (505, "http_version_not_supported"),
}


class ApiError(Exception):
    """A refused request: HTTP status, a short code and the issues. Never carries a received value."""

    def __init__(
        self, status: int, code: str, issues: Sequence[Issue] = (), headers: Mapping[str, str] | None = None
    ) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.issues = list(issues)
        self.headers = dict(headers or {})

    def body(self) -> dict[str, Any]:
        return {"error": {"code": self.code, "issues": [issue.as_json() for issue in self.issues]}}


class Backend(Protocol):
    """What the operations mean. Each method gets a body that already passed its schema, and returns the JSON reply.
    A method raises `ApiError` to refuse the request; then it has applied nothing."""

    def get_status(self) -> dict[str, Any]: ...

    def get_point(self) -> dict[str, Any]: ...

    def get_movement(self, camera_id: str | None) -> dict[str, Any]: ...

    def post_events(self, body: Mapping[str, Any]) -> dict[str, Any]: ...

    def post_cameras(self, body: Mapping[str, Any]) -> dict[str, Any]: ...

    def post_frames(self, body: Mapping[str, Any]) -> dict[str, Any]: ...

    def post_metrics(self, body: Mapping[str, Any]) -> dict[str, Any]: ...

    def check_thumbnail(self, event_id: str, size: int) -> dict[str, Any] | None:
        """The checks made BEFORE the photo is read from the socket. Returns a final reply (a repeated photo), or
        `None` when the server may read the photo."""

    def put_thumbnail(self, event_id: str, content: bytes) -> dict[str, Any]: ...


@dataclass
class _Refusals:
    count: int = 0
    logged_at: float | None = None


def _reject_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate key")
        result[key] = value
    return result


def _reject_constant(name: str) -> None:
    raise ValueError("not JSON")


def _finite_float(text: str) -> float:
    value = float(text)
    if not math.isfinite(value):
        # `1e999` is valid JSON text, and Python reads it as infinity.
        raise ValueError("number out of range")
    return value


def parse_json(raw: bytes) -> object:
    """Strict JSON: UTF-8, no NaN or Infinity, no number that overflows to infinity, no repeated key, no number of
    `MAX_DIGITS` digits or more. Raises `ApiError` 422 `invalid_json`."""
    try:
        # Python 3.10 converts a number of any length, in quadratic time.
        if LONG_NUMBER.search(raw) is not None:
            raise ValueError("number too long")
        loaded: object = json.loads(
            raw.decode("utf-8"),
            parse_constant=_reject_constant,
            parse_float=_finite_float,
            object_pairs_hook=_reject_duplicates,
        )
    except (ValueError, RecursionError) as error:
        raise ApiError(422, "invalid_json") from error
    return loaded


class _HeadTooLarge(http.client.HTTPException):
    """The request line and the headers are over `MAX_HEAD_BYTES`. The standard library answers 431 to an
    `HTTPException` raised while it reads the headers."""


class _HeadReader(io.BufferedIOBase):
    """Reads the lines of a request head from `raw`, with a budget of bytes for all of them. It never asks `raw`
    for more than the budget plus 1 byte, so the memory of a request without the token has a bound."""

    def __init__(self, raw: io.BufferedIOBase, budget: int) -> None:
        self._raw = raw
        self._left = budget

    def readline(self, size: int | None = -1, /) -> bytes:
        limit = self._left + 1
        line = self._raw.readline(limit if size is None or size < 0 else min(size, limit))
        self._left -= len(line)
        if self._left < 0:
            raise _HeadTooLarge("request head too large")
        return line

    def read1(self, size: int = -1, /) -> bytes:
        # Only to drop the rest of a refused request (`_linger`): no budget, the caller has its own bound.
        return self._raw.read1(size)


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = HEAD_DEADLINE_SEC
    server: _Httpd
    _operation = "unknown"
    # The request announced a body that was not read: the connection closes after the reply.
    _unread = False
    # The last request of this connection had the token.
    _trusted = False
    # Time of the first byte of the current request.
    _began = 0.0

    # ------------------------------------------------------------------ standard library hooks

    def version_string(self) -> str:
        return SERVER_NAME

    def log_message(self, format: str, *args: Any) -> None:
        # The default access log prints the request line. This API logs codes and counts only.
        return None

    def handle_expect_100(self) -> bool:
        # `100 Continue` is sent only after the checks of the request passed (`_read_body`).
        return True

    def handle_one_request(self) -> None:
        """One request. Not the method of the standard library: that one reads the request line and the headers
        without a total bound. Every method, listed or not, takes the same path (`_dispatch`)."""
        api = self.server.api
        raw = self.rfile
        try:
            # Waits for the first byte of a request. A connection that never showed the token waits less.
            self.connection.settimeout(IDLE_TIMEOUT_SEC if self._trusted else api.first_byte_sec)
            if not cast(io.BufferedReader, raw).peek(1):
                self.close_connection = True
                return
        except OSError:
            self.close_connection = True
            return
        self._operation = "unknown"
        self._unread = False
        self._began = api.monotonic()
        api.watch(self.connection, self._began + api.head_deadline_sec)
        try:
            self.connection.settimeout(api.head_deadline_sec)
            self.rfile = _HeadReader(raw, MAX_HEAD_BYTES)
            try:
                self.raw_requestline = self.rfile.readline()
                parsed = bool(self.raw_requestline) and self.parse_request()
            except _HeadTooLarge:
                self.requestline, self.request_version, self.command = "", "", ""
                self.send_error(HTTPStatus.REQUEST_URI_TOO_LONG)
                parsed = False
            finally:
                self.rfile = raw
            if not self.raw_requestline:
                self.close_connection = True
            elif parsed:
                self._dispatch(self.command)
        except OSError:
            # A read or a write timed out, or the watchdog shut the socket down.
            self.close_connection = True
        finally:
            api.unwatch(self.connection)

    def send_error(self, code: int, message: str | None = None, explain: str | None = None) -> None:
        # Called by the standard library for a request it cannot parse. Same JSON body as every other error.
        status, name = PARSE_ERRORS.get(code, (400, "bad_request"))
        self.close_connection = True
        # The rest of the request was not read: the reply must not be lost in a connection reset (`_linger`).
        self._unread = True
        self._refuse(ApiError(status, name))

    # ------------------------------------------------------------------ request

    def _dispatch(self, method: str) -> None:
        self._operation = "unknown"
        if self.request_version == "HTTP/0.9":
            # A request line without a version. Refused: an HTTP/0.9 reply has no status line.
            self.close_connection = True
            self._refuse(ApiError(400, "bad_request"))
            return
        self._unread = (
            self.headers.get("Transfer-Encoding") is not None or self.headers.get("Content-Length", "0").strip() != "0"
        )
        if not self._unread:
            # The request is complete: its deadline ends here. A request with a body keeps it until the body is read.
            self.server.api.unwatch(self.connection)
        try:
            payload = self._serve(method)
        except ApiError as error:
            if error.status == 401:
                # No second try on this connection: a client without the token cannot keep a slot.
                self.close_connection = True
            self._refuse(error)
            return
        except Exception as error:  # a defect must not show a traceback with request data
            self.server.api.log.error("api request failed", operation=self._operation, error=type(error).__name__)
            self._refuse(ApiError(500, "internal_error"))
            return
        self._reply(200, payload, {})

    def _serve(self, method: str) -> dict[str, Any]:  # noqa: PLR0911, PLR0912 - one branch per operation
        api = self.server.api
        if not self._authorized():
            raise ApiError(401, "unauthorized", headers={"WWW-Authenticate": "Bearer"})
        self._trusted = True
        api.trust(self.connection)
        self.connection.settimeout(api.request_deadline_sec)
        if self._unread:
            # The body may take the rest of the deadline of the request.
            api.watch(self.connection, self._began + api.request_deadline_sec)
        # Not `self.path`: the standard library changes a path that starts with `//`.
        path, has_query, query = self.requestline.split()[1].partition("?")
        event = EVENT_PATH.fullmatch(path)
        if event is not None:
            operation, allowed = event.group(2), "PUT"
        elif path in ROUTES:
            operation, allowed = ROUTES[path]
        else:
            raise ApiError(404, "not_found")
        if has_query and operation != "movement":
            raise ApiError(404, "not_found")
        self._operation = operation
        if method != allowed:
            raise ApiError(405, "method_not_allowed", headers={"Allow": allowed})
        backend = api.backend
        if operation == "status":
            self._no_body()
            return backend.get_status()
        if operation == "point":
            self._no_body()
            return backend.get_point()
        if operation == "movement":
            self._no_body()
            return backend.get_movement(self._camera_query(query) if has_query else None)
        if operation == "clip":
            raise ApiError(501, "not_implemented")
        if event is not None:
            return self._thumbnail(backend, event.group(1))
        length = self._content_length(MAX_JSON_BYTES)
        self._content_type("application/json")
        body = parse_json(self._read_body(length))
        issues = body_issues(BODY_SCHEMAS[operation], body)
        if issues or not isinstance(body, dict):
            raise ApiError(422, "validation_failed", issues)
        if operation == "events":
            return backend.post_events(body)
        if operation == "cameras":
            return backend.post_cameras(body)
        if operation == "frames":
            return backend.post_frames(body)
        return backend.post_metrics(body)

    def _thumbnail(self, backend: Backend, event_id: str) -> dict[str, Any]:
        length = self._content_length(MAX_PHOTO_BYTES)
        self._content_type("image/jpeg")
        if length == 0:
            raise ApiError(422, "empty_body")
        # Fail closed: the photo is not read from the socket before the backend confirms it may enter.
        early = backend.check_thumbnail(event_id, length)
        if early is not None:
            return early
        content = self._read_body(length)
        if not content.startswith(JPEG_MAGIC):
            raise ApiError(422, "not_jpeg")
        return backend.put_thumbnail(event_id, content)

    def _authorized(self) -> bool:
        values = self.headers.get_all("Authorization") or []
        if len(values) != 1:
            return False
        scheme, _, credential = values[0].partition(" ")
        if scheme.lower() != "bearer":
            return False
        try:
            given = credential.encode("latin-1")
        except UnicodeEncodeError:
            return False
        return hmac.compare_digest(given, self.server.api.token)

    def _camera_query(self, query: str) -> str:
        match = CAMERA_QUERY.fullmatch(query)
        if match is None:
            raise ApiError(422, "validation_failed", [Issue("/cameraId", "pattern")])
        return match.group(1)

    def _no_body(self) -> None:
        if self._unread:
            raise ApiError(413, "payload_too_large")

    def _content_length(self, limit: int) -> int:
        if self.headers.get("Transfer-Encoding") is not None:
            raise ApiError(411, "length_required")
        values = self.headers.get_all("Content-Length") or []
        if not values:
            raise ApiError(411, "length_required")
        value = values[0].strip()
        if len(values) != 1 or not value.isascii() or not value.isdigit() or len(value) > 12:
            raise ApiError(400, "bad_request")
        length = int(value)
        if length > limit:
            raise ApiError(413, "payload_too_large")
        return length

    def _content_type(self, expected: str) -> None:
        media, _, parameters = self.headers.get("Content-Type", "").partition(";")
        if media.strip().lower() != expected:
            raise ApiError(415, "unsupported_media_type")
        parameters = parameters.strip()
        if parameters != "" and (expected != "application/json" or CHARSET.fullmatch(parameters) is None):
            raise ApiError(415, "unsupported_media_type")

    def _read_body(self, length: int) -> bytes:
        """Exactly `length` bytes. The socket timeout and the watchdog bound the time."""
        try:
            if self.headers.get("Expect", "").strip().lower() == "100-continue":
                self.wfile.write(b"HTTP/1.1 100 Continue\r\n\r\n")
            content = self.rfile.read(length)
        except OSError as error:
            self.close_connection = True
            raise ApiError(408, "request_timeout") from error
        if len(content) != length:
            self.close_connection = True
            raise ApiError(400, "incomplete_body")
        self._unread = False
        # The request is complete: the deadline of the request ends here.
        self.server.api.unwatch(self.connection)
        return content

    # ------------------------------------------------------------------ reply

    def _refuse(self, error: ApiError) -> None:
        self.server.api.note_refusal(self._operation, error.status, error.code)
        self._reply(error.status, error.body(), error.headers)

    def _reply(self, status: int, payload: Mapping[str, Any], headers: Mapping[str, str]) -> None:
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        close = self._unread or self.close_connection
        # Not `send_response`: it sends no status line after a request line it cannot parse, and it writes the
        # headers and the body apart. The header values come from fixed lists, never from the request.
        lines = [
            f"HTTP/1.1 {status} {HTTPStatus(status).phrase}",
            f"Server: {SERVER_NAME}",
            f"Date: {self.date_time_string()}",
            "Content-Type: application/json; charset=utf-8",
            f"Content-Length: {len(body)}",
            "Cache-Control: no-store",
            "X-Content-Type-Options: nosniff",
            *(f"{name}: {value}" for name, value in headers.items()),
        ]
        if close:
            lines.append("Connection: close")
        head = ("\r\n".join(lines) + "\r\n\r\n").encode("ascii")
        try:
            # One write: the status line, the headers and the body leave together.
            self.wfile.write(head if self.command == "HEAD" else head + body)
        except OSError:
            self.close_connection = True
            return
        if self._unread:
            self._linger()

    def _linger(self) -> None:
        """Read and drop what the sender still sends, bounded in bytes and in time. Closing a socket with unread
        data resets the connection, and the sender may lose the reply."""
        self.close_connection = True
        reader = cast(io.BufferedReader, self.rfile)
        end = time.monotonic() + LINGER_SEC
        left = LINGER_BYTES
        with contextlib.suppress(OSError):
            self.connection.shutdown(socket.SHUT_WR)
            while left > 0:
                remaining = end - time.monotonic()
                if remaining <= 0:
                    break
                self.connection.settimeout(remaining)
                chunk = reader.read1(min(65536, left))
                if not chunk:
                    break
                left -= len(chunk)


class _Httpd(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], api: ApiServer) -> None:
        self.api = api
        super().__init__(address, _Handler)

    def server_bind(self) -> None:
        # Not `HTTPServer.server_bind`: it asks the resolver for the name of the host.
        socketserver.TCPServer.server_bind(self)
        self.server_name = SERVER_NAME
        self.server_port = int(self.server_address[1])

    def process_request(self, request: Any, client_address: Any) -> None:
        if not self.api.admit(request):
            with contextlib.suppress(OSError):
                request.settimeout(0.5)
                request.sendall(BUSY_REPLY)
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            # The thread did not start (no memory, no thread left): nobody else gives the slot back.
            self.api.release(request)
            raise

    def process_request_thread(self, request: Any, client_address: Any) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.api.release(request)

    def handle_error(self, request: Any, client_address: Any) -> None:
        # The default prints a traceback. A broken connection is normal; anything else is a count in the log.
        self.api.note_refusal("connection", 0, "connection_error")


_BUSY_BODY = json.dumps(ApiError(503, "busy").body(), separators=(",", ":")).encode("utf-8")
BUSY_REPLY = (
    b"HTTP/1.1 503 Service Unavailable\r\n"
    b"Server: " + SERVER_NAME.encode("ascii") + b"\r\n"
    b"Content-Type: application/json; charset=utf-8\r\n"
    b"Content-Length: " + str(len(_BUSY_BODY)).encode("ascii") + b"\r\n"
    b"Retry-After: 1\r\n"
    b"Connection: close\r\n\r\n" + _BUSY_BODY
)


class ApiServer:
    """The listening socket, the serving thread and the watchdog. The socket is bound in the constructor, so a port
    that is taken fails when the source is created. Requests are served from `start()` to `stop()`."""

    def __init__(
        self,
        listen: tuple[str, int],
        token: str,
        backend: Backend,
        log: Logger,
        *,
        max_connections: int = MAX_CONNECTIONS,
        request_deadline_sec: float = REQUEST_DEADLINE_SEC,
        head_deadline_sec: float = HEAD_DEADLINE_SEC,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self.token = token.encode("ascii")
        self.backend = backend
        self.log = log
        self.request_deadline_sec = request_deadline_sec
        # A new connection has this long to send its first byte.
        self.first_byte_sec = head_deadline_sec
        # A request has this long, from its first byte, to send its line and its headers.
        self.head_deadline_sec = min(head_deadline_sec, request_deadline_sec)
        self.monotonic = monotonic
        self._max_connections = max_connections
        self._lock = threading.Condition()
        # Open connection -> it showed the token. Oldest first. At most `max_connections`.
        self._connections: dict[socket.socket, bool] = {}
        # Connections that lost their place and are shut down; their threads end at once. Part of `_connections`.
        self._evicted: set[socket.socket] = set()
        # Connection -> time when its current request must be complete. At most one entry per connection.
        self._deadlines: dict[socket.socket, float] = {}
        # (operation, status, code) -> refusals since the last log line. The keys come from fixed lists.
        self._refusals: dict[tuple[str, int, str], _Refusals] = {}
        self._stop = threading.Event()
        self._threads: list[threading.Thread] = []
        self._httpd = _Httpd(listen, self)

    @property
    def port(self) -> int:
        return int(self._httpd.server_address[1])

    def start(self) -> None:
        if self._threads:
            return
        self._stop.clear()
        serve = functools.partial(self._httpd.serve_forever, poll_interval=0.2)
        self._threads = [
            threading.Thread(target=serve, name="hss-edge-api", daemon=True),
            threading.Thread(target=self._watchdog, name="hss-edge-api-watchdog", daemon=True),
        ]
        for thread in self._threads:
            thread.start()
        self.log.info("api listening", port=self.port)

    def stop(self) -> None:
        """Stop accepting, end the open connections and wait for their threads."""
        self._stop.set()
        if self._threads:
            self._httpd.shutdown()
        self._httpd.server_close()
        with self._lock:
            for connection in self._connections:
                with contextlib.suppress(OSError):
                    connection.shutdown(socket.SHUT_RDWR)
            end = self.monotonic() + STOP_TIMEOUT_SEC
            while self._connections and self.monotonic() < end:
                self._lock.wait(timeout=0.1)
            left = len(self._connections)
        for thread in self._threads:
            thread.join(timeout=STOP_TIMEOUT_SEC)
        self._threads = []
        if left:
            self.log.warn("api connections still open at stop", count=left)

    # ------------------------------------------------------------------ connections (called by the HTTP threads)

    def admit(self, connection: socket.socket) -> bool:
        """Called by the accept loop, one connection at a time."""
        evicted = False
        with self._lock:
            if not self._stop.is_set() and len(self._connections) >= self._max_connections:
                evicted = self._evict()
            if self._stop.is_set() or len(self._connections) >= self._max_connections:
                refused = True
            else:
                self._connections[connection] = False
                refused = False
        if evicted:
            self.note_refusal("connection", 0, "replaced")
        if refused:
            self.note_refusal("connection", 503, "busy")
        return not refused

    def _evict(self) -> bool:
        """Full (lock held): shut down the oldest connection that never showed the token and wait for its thread, so
        the number of threads keeps its bound. Returns whether a connection was shut down."""
        victim = next((c for c, trusted in self._connections.items() if not trusted and c not in self._evicted), None)
        if victim is None:
            return False
        self._evicted.add(victim)
        self._deadlines.pop(victim, None)
        with contextlib.suppress(OSError):
            victim.shutdown(socket.SHUT_RDWR)
        end = time.monotonic() + EVICT_WAIT_SEC
        while len(self._connections) >= self._max_connections and not self._stop.is_set():
            left = end - time.monotonic()
            if left <= 0:
                break
            self._lock.wait(timeout=left)
        return True

    def trust(self, connection: socket.socket) -> None:
        """The connection showed the token: it never loses its place to a new connection."""
        with self._lock:
            if connection in self._connections:
                self._connections[connection] = True

    def release(self, connection: socket.socket) -> None:
        with self._lock:
            self._connections.pop(connection, None)
            self._evicted.discard(connection)
            self._deadlines.pop(connection, None)
            self._lock.notify_all()

    def watch(self, connection: socket.socket, deadline: float) -> None:
        """Shut the connection down at `deadline` (monotonic time), unless `unwatch` comes first."""
        with self._lock:
            self._deadlines[connection] = deadline

    def unwatch(self, connection: socket.socket) -> None:
        with self._lock:
            self._deadlines.pop(connection, None)

    def _watchdog(self) -> None:
        while not self._stop.wait(WATCHDOG_PERIOD_SEC):
            expired = 0
            # The lock is held while a socket is shut down: its thread cannot close it (and free its descriptor
            # number for another socket) before `unwatch` returns.
            with self._lock:
                now = self.monotonic()
                for connection, deadline in list(self._deadlines.items()):
                    if now >= deadline:
                        del self._deadlines[connection]
                        expired += 1
                        with contextlib.suppress(OSError):
                            connection.shutdown(socket.SHUT_RDWR)
            if expired:
                self.note_refusal("connection", 408, "request_timeout", expired)

    # ------------------------------------------------------------------ log

    def note_refusal(self, operation: str, status: int, code: str, count: int = 1) -> None:
        """Count a refused request. One log line per key every `REFUSAL_LOG_SEC` at most, with the count."""
        key = (operation, status, code)
        with self._lock:
            entry = self._refusals.get(key)
            if entry is None:
                if len(self._refusals) >= MAX_REFUSAL_KEYS:
                    key = ("other", 0, "other")
                entry = self._refusals.setdefault(key, _Refusals())
            entry.count += count
            now = self.monotonic()
            if entry.logged_at is not None and now - entry.logged_at < REFUSAL_LOG_SEC:
                return
            total, entry.count, entry.logged_at = entry.count, 0, now
        self.log.warn("api request refused", operation=key[0], status=key[1], code=key[2], count=total)
