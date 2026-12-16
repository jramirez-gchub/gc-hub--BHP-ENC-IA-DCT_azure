"""HTTP side of the edge input API: authentication, routing, limits and replies. The server listens on 127.0.0.1, on a
port the system chooses. No other network. Simulated data only."""

from __future__ import annotations

import contextlib
import io
import json
import re
import socket
import socketserver
import threading
import time
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Any

import pytest

from hss_edge.api import ApiError, ApiServer
from hss_edge.api.mapping import finding_id
from hss_edge.api.schema import body_issues, openapi_document
from hss_edge.api.server import (
    HEAD_DEADLINE_SEC,
    IDLE_TIMEOUT_SEC,
    MAX_CONNECTIONS,
    MAX_HEAD_BYTES,
    MAX_JSON_BYTES,
    MAX_PHOTO_BYTES,
    _HeadReader,
    _HeadTooLarge,
)
from hss_edge.contract import data_check
from hss_edge.log import Logger

from api_helpers import CAMERA, TOKEN, ApiSetup, Reply, auth_line, call, person, raw_call, thumbnail_of
from fake_bench import FAKE_JPEG

WRONG_TOKEN = "w" * 40
JSON = {"Content-Type": "application/json"}
JPEG = {"Content-Type": "image/jpeg"}
# (method, path, headers of a valid request). The body does not matter for the checks made before it is read.
OPERATIONS = [
    ("GET", "/v1/status", {}),
    ("GET", "/v1/point", {}),
    ("GET", "/v1/movement", {}),
    ("POST", "/v1/events", JSON),
    ("POST", "/v1/cameras", JSON),
    ("POST", "/v1/frames", JSON),
    ("POST", "/v1/metrics", JSON),
    ("PUT", "/v1/events/evt-1/thumbnail", JPEG),
    ("PUT", "/v1/events/evt-1/clip", {"Content-Type": "video/mp4"}),
]
JSON_OPERATIONS = [path for method, path, _ in OPERATIONS if method == "POST"]


@pytest.fixture
def api(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> Iterator[ApiSetup]:
    setup = ApiSetup(tmp_path, inventory, log, http=True)
    yield setup
    setup.source.stop()


class StubBackend:
    """A backend that answers at once. `fail` makes every operation raise a defect."""

    def __init__(self) -> None:
        self.fail = False
        self.photos: list[bytes] = []

    def _reply(self) -> dict[str, Any]:
        if self.fail:
            raise RuntimeError("SECRET detail of a defect")
        return {"ok": True}

    def get_status(self) -> dict[str, Any]:
        return self._reply()

    def get_point(self) -> dict[str, Any]:
        return self._reply()

    def get_movement(self, camera_id: str | None) -> dict[str, Any]:
        return {"cameraId": camera_id}

    def post_events(self, body: Mapping[str, Any]) -> dict[str, Any]:
        return self._reply()

    def post_cameras(self, body: Mapping[str, Any]) -> dict[str, Any]:
        return self._reply()

    def post_frames(self, body: Mapping[str, Any]) -> dict[str, Any]:
        return self._reply()

    def post_metrics(self, body: Mapping[str, Any]) -> dict[str, Any]:
        return self._reply()

    def check_thumbnail(self, event_id: str, size: int) -> dict[str, Any] | None:
        return None

    def put_thumbnail(self, event_id: str, content: bytes) -> dict[str, Any]:
        self.photos.append(content)
        return self._reply()


@pytest.fixture
def stub() -> StubBackend:
    return StubBackend()


def _server(stub: StubBackend, log: Logger, **options: Any) -> ApiServer:
    server = ApiServer(("127.0.0.1", 0), TOKEN, stub, log, **options)
    server.start()
    return server


def _error(reply: Reply, status: int, code: str) -> None:
    assert reply.status == status, reply.raw
    assert reply.headers["content-type"] == "application/json; charset=utf-8"
    assert body_issues("Error", reply.json) == []
    assert reply.code == code


def _reply_schema(method: str, path: str) -> str:
    content = openapi_document()["paths"][path][method.lower()]["responses"]["200"]["content"]["application/json"]
    name: str = content["schema"]["$ref"].rsplit("/", 1)[1]
    return name


def _status(raw: bytes) -> int:
    """The status of the first reply of a raw answer. Not its phrase: that changes between Python versions."""
    version, status, _ = raw.split(b"\r\n", 1)[0].split(b" ", 2)
    assert version == b"HTTP/1.1"
    return int(status)


def _read_reply(connection: socket.socket) -> bytes:
    """One whole reply from an open connection: its headers and the body its `Content-Length` announces."""
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = connection.recv(65536)
        assert chunk
        data += chunk
    head, _, body = data.partition(b"\r\n\r\n")
    length = re.search(rb"\r\nContent-Length: (\d+)", head)
    assert length is not None
    while len(body) < int(length.group(1)):
        chunk = connection.recv(65536)
        assert chunk
        body += chunk
    assert len(body) == int(length.group(1))
    return head + b"\r\n\r\n" + body


# ---------------------------------------------------------------- authentication


@pytest.mark.parametrize(("method", "path", "headers"), OPERATIONS)
def test_every_operation_needs_the_token(api: ApiSetup, method: str, path: str, headers: dict[str, str]) -> None:
    content = b"{}" if method != "GET" else None
    for token in (None, WRONG_TOKEN):
        reply = call(api.port, method, path, content=content, token=token, headers=headers)
        _error(reply, 401, "unauthorized")
        assert reply.headers["www-authenticate"] == "Bearer"
        assert reply.json == {"error": {"code": "unauthorized", "issues": []}}
    assert api.poll() == []


@pytest.mark.parametrize(
    "authorization",
    [
        TOKEN,  # no scheme
        f"Basic {TOKEN}",
        f"Token {TOKEN}",
        "Bearer",
        "Bearer ",
        f"Bearer  {TOKEN}",
        f"Bearer {TOKEN} ",
        f"Bearer {TOKEN}x",
        f"Bearer {TOKEN[:-1]}",
        f"Bearer {TOKEN.upper()}",
        f"Bearer {TOKEN}, Bearer {TOKEN}",
        "Bearer t\u00e9" + "t" * 38,
    ],
)
def test_a_wrong_authorization_header_is_refused(api: ApiSetup, authorization: str) -> None:
    raw = raw_call(
        api.port,
        b"GET /v1/status HTTP/1.1\r\nHost: x\r\nAuthorization: " + authorization.encode("latin-1") + b"\r\n\r\n",
        half_close=True,
    )
    assert _status(raw) == 401


def test_two_authorization_headers_are_refused(api: ApiSetup) -> None:
    for first, second in ((TOKEN, WRONG_TOKEN), (WRONG_TOKEN, TOKEN), (TOKEN, TOKEN)):
        request = b"GET /v1/status HTTP/1.1\r\nHost: x\r\n" + auth_line(first) + auth_line(second) + b"\r\n"
        raw = raw_call(api.port, request, half_close=True)
        assert _status(raw) == 401


def test_without_the_token_the_routes_are_not_shown(api: ApiSetup) -> None:
    # 401 for a path that does not exist, for a wrong method and for a body over the limit: no 404, 405 or 413.
    assert call(api.port, "GET", "/nope", token=None).status == 401
    assert call(api.port, "DELETE", "/v1/status", token=WRONG_TOKEN).status == 401
    assert call(api.port, "OPTIONS", "/v1/events", token=None, headers={"Origin": "http://example.test"}).status == 401
    raw = raw_call(api.port, b"POST /v1/events HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n"
                   b"Content-Length: 99999999999\r\n\r\n", half_close=True)  # fmt: skip
    assert _status(raw) == 401


def test_the_scheme_name_ignores_case(api: ApiSetup) -> None:
    assert call(api.port, "GET", "/v1/status", token=None, headers={"Authorization": f"bearer {TOKEN}"}).status == 200


def test_100_continue_is_not_sent_before_the_checks(api: ApiSetup) -> None:
    head = b"POST /v1/events HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n"
    head += b"Content-Length: 20\r\nExpect: 100-continue\r\n"
    raw = raw_call(api.port, head + auth_line(WRONG_TOKEN) + b"\r\n", half_close=True)
    assert _status(raw) == 401 and b"100 Continue" not in raw
    raw = raw_call(api.port, head.replace(b"Length: 20", b"Length: 999999") + auth_line() + b"\r\n", half_close=True)
    assert _status(raw) == 413 and b"100 Continue" not in raw
    body = json.dumps({"inferenceFps": 1, "edgeTempC": 1, "observedAt": api.iso()}).encode("ascii")
    head = head.replace(b"/v1/events", b"/v1/metrics").replace(b"Length: 20", b"Length: %d" % len(body))
    raw = raw_call(api.port, head + auth_line() + b"Connection: close\r\n\r\n" + body)
    assert raw.startswith(b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\n")


def test_a_401_closes_the_connection(api: ApiSetup) -> None:
    get = b"GET /v1/status HTTP/1.1\r\nHost: x\r\n"
    for headers in (b"", auth_line(WRONG_TOKEN)):
        started = time.monotonic()
        # The client keeps its side open: the answer ends only if the server closes.
        raw = raw_call(api.port, get + headers + b"\r\n")
        assert time.monotonic() - started < 1.5
        assert _status(raw) == 401 and b"\r\nConnection: close\r\n" in raw
    # No second try on the connection: a request with the token after a refused one is not served.
    raw = raw_call(api.port, get + auth_line(WRONG_TOKEN) + b"\r\n" + get + auth_line() + b"\r\n")
    assert raw.count(b"HTTP/1.1 ") == 1 and _status(raw) == 401
    # A request with the token keeps its connection.
    raw = raw_call(api.port, (get + auth_line() + b"\r\n") * 2, half_close=True)
    assert raw.count(b"HTTP/1.1 200 ") == 2 and b"Connection: close" not in raw


# ---------------------------------------------------------------- routing


@pytest.mark.parametrize(
    "path",
    [
        "/",
        "/v1",
        "/v1/",
        "/v1/status/",
        "/v1/Status",
        "//v1/status",
        "/v1/./status",
        "/v1/events/../status",
        "/v1/%73tatus",
        "/v2/status",
        "/v1/status?verbose=1",
        "/v1/status?",
        "/v1/events/evt-1",
        "/v1/events/evt-1/thumbnail/",
        "/v1/events/evt-1/thumbnail?x=1",
        "/v1/events/evt-1/photo",
        "/v1/events//thumbnail",
        "/v1/events/a%2Fb/thumbnail",
        "/v1/events/..%2F..%2Fetc/thumbnail",
        "/v1/events/evt.1/thumbnail",
        "/v1/events/" + "x" * 65 + "/thumbnail",
        "/openapi.json",
        "/v1/openapi.json",
        "/etc/passwd",
        "/index.html",
        "http://127.0.0.1/v1/status",
    ],
)
def test_an_unknown_path_is_not_found(api: ApiSetup, path: str) -> None:
    for method in ("GET", "PUT", "POST"):
        _error(call(api.port, method, path, content=b"" if method != "GET" else None), 404, "not_found")


@pytest.mark.parametrize(("method", "path", "headers"), OPERATIONS)
def test_a_wrong_method_is_refused(api: ApiSetup, method: str, path: str, headers: dict[str, str]) -> None:
    for other in ("GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "TRACE", "CONNECT", "PROPFIND", "HEAD"):
        if other == method:
            continue
        reply = call(api.port, other, path)
        assert (reply.status, reply.headers["allow"]) == (405, method), other
        if other != "HEAD":
            _error(reply, 405, "method_not_allowed")
    assert api.poll() == []


def test_a_request_the_server_cannot_parse_gets_a_json_error(api: ApiSetup) -> None:
    for request in (b"NOT HTTP\r\n\r\n", b"GET /v1/status HTTP/9.9\r\n\r\n", b"GET /v1/status\r\n\r\n",
                    b"GET /" + b"a" * 70000 + b" HTTP/1.1\r\n\r\n",
                    b"GET /v1/status HTTP/1.1\r\n" + b"X-Header: 1\r\n" * 200 + b"\r\n"):  # fmt: skip
        raw = raw_call(api.port, request, half_close=True)
        head, _, body = raw.partition(b"\r\n\r\n")
        assert head.split(b" ")[1] in (b"400", b"414", b"431", b"505"), head[:60]
        assert set(json.loads(body)["error"]) == {"code", "issues"}
        assert b"Traceback" not in raw and b"Python" not in raw


# ---------------------------------------------------------------- limits of a body


@pytest.mark.parametrize("path", JSON_OPERATIONS)
def test_a_json_body_needs_its_length(api: ApiSetup, path: str) -> None:
    head = b"POST " + path.encode("ascii") + b" HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n" + auth_line()
    raw = raw_call(api.port, head + b"\r\n", half_close=True)
    assert _status(raw) == 411 and b'"code":"length_required"' in raw
    chunked = head + b"Transfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n"
    raw = raw_call(api.port, chunked, half_close=True)
    assert _status(raw) == 411
    # A length and a transfer encoding together (request smuggling) are refused too.
    raw = raw_call(api.port, head + b"Content-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n{}", half_close=True)
    assert _status(raw) == 411
    assert raw.count(b"HTTP/1.1 ") == 1


@pytest.mark.parametrize("length", [b"-1", b"1e3", b"0x10", b"12 12", b"1" * 13, b"\xb2"])
def test_a_malformed_length_is_refused(api: ApiSetup, length: bytes) -> None:
    head = b"POST /v1/events HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n" + auth_line()
    raw = raw_call(api.port, head + b"Content-Length: " + length + b"\r\n\r\n{}", half_close=True)
    assert _status(raw) == 400 and b'"code":"bad_request"' in raw
    raw = raw_call(api.port, head + b"Content-Length: 2\r\nContent-Length: 2\r\n\r\n{}", half_close=True)
    assert _status(raw) == 400


@pytest.mark.parametrize("path", JSON_OPERATIONS)
def test_a_json_body_over_the_limit_is_refused(api: ApiSetup, path: str) -> None:
    body = b'{"events": "' + b"x" * MAX_JSON_BYTES + b'"}'
    reply = call(api.port, "POST", path, content=body, headers=JSON)
    _error(reply, 413, "payload_too_large")
    assert reply.headers["connection"] == "close"
    # The length is checked before any read: a huge announced length is refused with no body sent.
    head = b"POST " + path.encode("ascii") + b" HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n" + auth_line()
    started = time.monotonic()
    raw = raw_call(api.port, head + b"Content-Length: 99999999999\r\n\r\n", half_close=True)
    assert _status(raw) == 413
    assert time.monotonic() - started < 2.0


def test_a_json_body_at_the_limit_is_read(api: ApiSetup) -> None:
    body = b'{"events": "' + b"x" * (MAX_JSON_BYTES - 14) + b'"}'
    assert len(body) == MAX_JSON_BYTES
    reply = call(api.port, "POST", "/v1/events", content=body, headers=JSON)
    _error(reply, 422, "validation_failed")
    assert reply.json["error"]["issues"] == [{"path": "/events", "code": "type"}]


def test_a_get_with_a_body_is_refused(api: ApiSetup) -> None:
    _error(call(api.port, "GET", "/v1/status", content=b"{}", headers=JSON), 413, "payload_too_large")


def test_a_short_body_is_refused(api: ApiSetup) -> None:
    head = b"POST /v1/events HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n" + auth_line()
    raw = raw_call(api.port, head + b"Content-Length: 50\r\n\r\n{}", half_close=True)
    assert _status(raw) == 400 and b'"code":"incomplete_body"' in raw


@pytest.mark.parametrize(
    "content_type",
    [None, "text/plain", "application/x-www-form-urlencoded", "application/json; charset=latin-1", "application/jsonx",
     "multipart/form-data; boundary=x", "application/json; charset=utf-8; x=1"],
)  # fmt: skip
@pytest.mark.parametrize("path", JSON_OPERATIONS)
def test_a_json_operation_needs_its_content_type(api: ApiSetup, path: str, content_type: str | None) -> None:
    headers = {} if content_type is None else {"Content-Type": content_type}
    _error(call(api.port, "POST", path, content=b"{}", headers=headers), 415, "unsupported_media_type")


def test_the_json_content_type_may_name_utf8(api: ApiSetup) -> None:
    body = json.dumps({"inferenceFps": 1, "edgeTempC": None, "observedAt": api.iso()}).encode("ascii")
    for content_type in (
        "application/json; charset=utf-8",
        "Application/JSON;charset=UTF-8",
        'application/json; charset="utf-8"',
    ):
        assert call(api.port, "POST", "/v1/metrics", content=body, headers={"Content-Type": content_type}).status == 200


# ---------------------------------------------------------------- limits before the token is checked


def test_the_head_reader_stops_at_its_budget() -> None:
    line = b"GET /v1/status HTTP/1.1\r\n"
    raw = io.BufferedReader(io.BytesIO(line + b"X-Big: " + b"a" * 1_000_000 + b"\r\n\r\n"))
    reader = _HeadReader(raw, 1024)
    assert reader.readline(65537) == line
    with pytest.raises(_HeadTooLarge):
        reader.readline(65537)
    # The reader asked the stream for its budget plus 1 byte, not for the megabyte.
    assert raw.tell() == 1024 + 1
    # A head of exactly the budget passes, and the body after it is not touched.
    head = line + b"X-Pad: " + b"a" * (1024 - len(line) - 11) + b"\r\n\r\n"
    assert len(head) == 1024
    raw = io.BufferedReader(io.BytesIO(head + b"BODY"))
    reader = _HeadReader(raw, 1024)
    assert [reader.readline(), reader.readline(), reader.readline()] == [line, head[len(line) : -2], b"\r\n"]
    # What the server drops after a refusal is read through the reader too (`_linger`).
    assert reader.read1(2) == b"BO"
    assert raw.read() == b"DY"


def test_the_head_of_a_request_has_a_byte_limit(api: ApiSetup) -> None:
    get = b"GET /v1/status HTTP/1.1\r\nHost: x\r\n"
    filler = b"X-Filler: " + b"a" * 1000 + b"\r\n"
    assert MAX_HEAD_BYTES == 16 * 1024
    # Over the limit, with or without the token: 431, and the server closes (the client keeps its side open).
    for headers in (b"", auth_line()):
        raw = raw_call(api.port, get + headers + filler * 17 + b"\r\n")
        assert _status(raw) == 431, raw[:200]
        assert b'"code":"headers_too_large"' in raw and b"\r\nConnection: close\r\n" in raw
    # One header line of 1 MiB that never ends.
    started = time.monotonic()
    raw = raw_call(api.port, get + b"X-Big: " + b"a" * (1024 * 1024))
    assert _status(raw) == 431 and time.monotonic() - started < 3.0
    # A request line over the limit.
    raw = raw_call(api.port, b"GET /" + b"a" * 20_000 + b" HTTP/1.1\r\nHost: x\r\n\r\n")
    assert _status(raw) == 414 and b'"code":"uri_too_long"' in raw
    # A head under the limit passes.
    head = get + auth_line() + filler * 15 + b"\r\n"
    assert 15_000 < len(head) < MAX_HEAD_BYTES
    assert _status(raw_call(api.port, head, half_close=True)) == 200


@pytest.mark.parametrize("lines", [14, 100])
def test_big_heads_without_the_token_do_not_take_the_api_down(api: ApiSetup, lines: int) -> None:
    # Header lines of 64 KiB, which the standard library alone reads before any check (100 of them at most: 6.4 MB
    # for each connection). No token.
    request = b"GET /v1/status HTTP/1.1\r\n" + (b"X-Filler: " + b"a" * 64_000 + b"\r\n") * lines + b"\r\n"
    results: list[int] = []

    def send() -> None:
        try:
            results.append(_status(raw_call(api.port, request, timeout=10)))
        except OSError:
            results.append(0)  # the server closed while this client was still sending: it read no more

    threads = [threading.Thread(target=send) for _ in range(MAX_CONNECTIONS)]
    started = time.monotonic()
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=15)
    assert len(results) == MAX_CONNECTIONS and time.monotonic() - started < 8.0
    if lines == 14:
        # 0.9 MB: the server drops the rest of each request after its reply, so every client reads the 431.
        assert set(results) == {431}, results
    else:
        # No request was read to its end (that gives 401): each one got 431 or lost its connection.
        assert set(results) <= {431, 0}, results
    assert call(api.port, "GET", "/v1/status").status == 200


def test_a_connection_without_the_token_cannot_wait(stub: StubBackend, log: Logger) -> None:
    assert (HEAD_DEADLINE_SEC, IDLE_TIMEOUT_SEC) == (2.0, 15.0)
    server = _server(stub, log, max_connections=2, head_deadline_sec=0.3)
    try:
        # Every slot is taken by a connection that sends nothing.
        mute = [socket.create_connection(("127.0.0.1", server.port), timeout=5) for _ in range(2)]
        try:
            started = time.monotonic()
            for connection in mute:
                assert connection.recv(16) == b""  # the server closed it
            assert time.monotonic() - started < 2.0
        finally:
            for connection in mute:
                connection.close()
        assert call(server.port, "GET", "/v1/status").status == 200
        # A head that never ends, and a head that drips a byte at a time: closed at the deadline of the head.
        with socket.create_connection(("127.0.0.1", server.port), timeout=5) as connection:
            started = time.monotonic()
            connection.sendall(b"GET /v1/status HTTP/1.1\r\nHost")
            assert connection.recv(16) == b"" and time.monotonic() - started < 2.0
        with socket.create_connection(("127.0.0.1", server.port), timeout=5) as connection:
            started = time.monotonic()
            closed = False
            for byte in b"GET /v1/status HTTP/1.1\r\nX-Slow: " + b"a" * 40:
                try:
                    connection.sendall(bytes([byte]))
                except OSError:
                    closed = True
                    break
                time.sleep(0.05)
            assert closed and time.monotonic() - started < 2.0
        assert call(server.port, "GET", "/v1/status").status == 200
    finally:
        server.stop()


def test_a_new_connection_takes_the_place_of_one_without_the_token(
    stub: StubBackend, log: Logger, log_stream: io.StringIO
) -> None:
    server = _server(stub, log, max_connections=2)  # a connection without the token may wait 2 s here
    try:
        mute = [socket.create_connection(("127.0.0.1", server.port), timeout=5) for _ in range(2)]
        try:
            # Every place is taken, and the sender is served at once: no 503, no wait for the deadline.
            started = time.monotonic()
            for _ in range(5):
                assert call(server.port, "GET", "/v1/status").status == 200
            assert time.monotonic() - started < 1.5
            # The oldest connection without the token lost its place: the server closed it.
            assert mute[0].recv(16) == b""
        finally:
            for connection in mute:
                connection.close()
        # A connection that showed the token is never closed for another one.
        kept = _trusted_connection(server.port)
        try:
            more = [socket.create_connection(("127.0.0.1", server.port), timeout=5) for _ in range(4)]
            try:
                assert call(server.port, "GET", "/v1/status").status == 200
                kept.sendall(b"GET /v1/status HTTP/1.1\r\nHost: x\r\n" + auth_line() + b"\r\n")
                assert _read_reply(kept).startswith(b"HTTP/1.1 200 OK\r\n")
            finally:
                for connection in more:
                    connection.close()
        finally:
            kept.close()
    finally:
        server.stop()
    lines = [json.loads(line) for line in log_stream.getvalue().splitlines() if '"code":"replaced"' in line]
    # Counted, and logged at most once per period. Never a `busy` here.
    assert len(lines) == 1 and '"code":"busy"' not in log_stream.getvalue()


def test_connections_without_the_token_in_a_loop_do_not_keep_the_sender_out(api: ApiSetup) -> None:
    stop = threading.Event()

    def flood() -> None:
        # Opens connections that send nothing, as fast as the server takes them, and keeps the last ones open.
        held: list[socket.socket] = []
        while not stop.is_set():
            try:
                held.append(socket.create_connection(("127.0.0.1", api.port), timeout=2))
            except OSError:
                time.sleep(0.01)
            if len(held) > MAX_CONNECTIONS:
                held.pop(0).close()
            time.sleep(0.002)
        for connection in held:
            connection.close()

    threads = [threading.Thread(target=flood) for _ in range(4)]
    for thread in threads:
        thread.start()
    try:
        time.sleep(0.3)  # every place is taken by now
        served = 0
        for _ in range(30):
            # An `OSError` here: this request lost its place before it showed the token.
            with contextlib.suppress(OSError):
                served += call(api.port, "GET", "/v1/status").status == 200
            time.sleep(0.02)
    finally:
        stop.set()
        for thread in threads:
            thread.join(timeout=10)
    # Without the replacement every request gets 503 `busy`. With it, the sender wins most of the time.
    assert served >= 15, served


def test_only_a_connection_that_showed_the_token_may_stay_idle(stub: StubBackend, log: Logger) -> None:
    server = _server(stub, log, head_deadline_sec=0.3)
    try:
        request = b"GET /v1/status HTTP/1.1\r\nHost: x\r\n" + auth_line() + b"\r\n"
        with socket.create_connection(("127.0.0.1", server.port), timeout=5) as connection:
            for _ in range(2):
                connection.sendall(request)
                assert _read_reply(connection).startswith(b"HTTP/1.1 200 OK\r\n")
                time.sleep(0.8)  # idle for longer than a connection without the token may wait
        # A body may take the whole deadline of the request, longer than the deadline of the head.
        head = b"PUT /v1/events/evt-1/thumbnail HTTP/1.1\r\nHost: x\r\nContent-Type: image/jpeg\r\n" + auth_line()
        with socket.create_connection(("127.0.0.1", server.port), timeout=5) as connection:
            connection.sendall(head + b"Content-Length: 4\r\n\r\n\xff\xd8")
            time.sleep(0.8)
            connection.sendall(b"\xff\x01")
            assert _read_reply(connection).startswith(b"HTTP/1.1 200 OK\r\n")
        assert stub.photos == [b"\xff\xd8\xff\x01"]
    finally:
        server.stop()


# ---------------------------------------------------------------- validation


def test_an_unknown_field_is_refused_in_every_json_operation(api: ApiSetup) -> None:
    bodies: dict[str, tuple[dict[str, Any], str]] = {
        "/v1/events": ({"events": [{**api.event(), "extra": "SECRET"}]}, "/events/0"),
        "/v1/cameras": ({"cameras": [{**api.report(), "extra": "SECRET"}]}, "/cameras/0"),
        "/v1/frames": ({"frames": [api.frame([{**person(), "extra": "SECRET"}])]}, "/frames/0/people/0"),
        "/v1/metrics": ({"inferenceFps": 1, "edgeTempC": 1, "observedAt": api.iso(), "extra": "SECRET"}, ""),
    }
    assert set(bodies) == set(JSON_OPERATIONS)
    for path, (body, where) in bodies.items():
        reply = call(api.port, "POST", path, body)
        _error(reply, 422, "validation_failed")
        assert reply.json == {
            "error": {"code": "validation_failed", "issues": [{"path": where, "code": "additionalProperties"}]}
        }
        assert b"SECRET" not in reply.raw and b"extra" not in reply.raw
        # The same body with the field at the top level.
        reply = call(api.port, "POST", path, {**body, "SECRET_field": 1})
        _error(reply, 422, "validation_failed")
        assert b"SECRET" not in reply.raw
    assert api.poll() == []
    assert api.source.get_movement(None)["periods"] == []


@pytest.mark.parametrize(
    "body",
    [b"", b"{", b"[1,]", b"{'a': 1}", b'{"events": NaN}', b'{"events": [], "events": []}', b"\xff\xfe{}",
     b'{"a": ' + b"9" * 400 + b"}", b"[" * 50_000, b'{"events": [{"confidence": 1e999}]}'],
)  # fmt: skip
def test_a_body_that_is_not_strict_json_is_refused(api: ApiSetup, body: bytes) -> None:
    reply = call(api.port, "POST", "/v1/events", content=body, headers=JSON)
    _error(reply, 422, "invalid_json")
    assert reply.json["error"]["issues"] == []


def test_the_backend_errors_keep_their_status(api: ApiSetup) -> None:
    reply = call(api.port, "POST", "/v1/events", {"events": [api.event(cameraId="P-11-PTZ-1")]})
    _error(reply, 422, "unknown_camera")
    assert reply.json["error"]["issues"] == [{"path": "/events/0/cameraId", "code": "unknown_camera"}]
    reply = call(api.port, "POST", "/v1/events", {"events": [api.event(capturedAt=api.iso(-7200))]})
    _error(reply, 422, "time_out_of_range")
    frames = {"frames": [api.frame([]) for _ in range(10)]}
    assert call(api.port, "POST", "/v1/frames", frames).json == {"accepted": 10}
    assert call(api.port, "POST", "/v1/frames", frames).status == 200
    reply = call(api.port, "POST", "/v1/frames", frames)
    _error(reply, 429, "rate_limited")
    assert reply.headers["retry-after"] == "1"


# ---------------------------------------------------------------- the operations, end to end


def test_the_valid_flow_gives_messages_of_the_contract(api: ApiSetup) -> None:
    api.anonymized()  # the camera reports before the event: its photo needs that proof
    event = api.event(thumbnail=thumbnail_of(), ground={"x": 12.4, "y": 48.1})
    replies = {
        ("POST", "/v1/cameras"): call(api.port, "POST", "/v1/cameras", {"cameras": [api.report()]}),
        ("POST", "/v1/events"): call(api.port, "POST", "/v1/events", {"events": [event]}),
        ("PUT", "/v1/events/{eventId}/thumbnail"): call(
            api.port, "PUT", "/v1/events/evt-1/thumbnail", content=FAKE_JPEG, headers=JPEG),
        ("POST", "/v1/frames"): call(
            api.port, "POST", "/v1/frames", {"frames": [api.frame([person(track=3, ground={"x": 1.5, "y": 2.5})])]}),
        ("POST", "/v1/metrics"): call(
            api.port, "POST", "/v1/metrics", {"inferenceFps": 9.5, "edgeTempC": 61.5, "observedAt": api.iso()}),
        ("GET", "/v1/status"): call(api.port, "GET", "/v1/status"),
        ("GET", "/v1/point"): call(api.port, "GET", "/v1/point"),
        ("GET", "/v1/movement"): call(api.port, "GET", f"/v1/movement?cameraId={CAMERA}"),
    }  # fmt: skip
    for (method, path), reply in replies.items():
        assert reply.status == 200, (path, reply.raw)
        assert reply.headers["content-type"] == "application/json; charset=utf-8"
        assert body_issues(_reply_schema(method, path), reply.json) == [], path
    identifier = finding_id("P-11", "evt-1")
    assert replies["POST", "/v1/events"].json == {
        "results": [{"eventId": "evt-1", "result": "accepted", "findingId": identifier}]
    }
    assert replies["PUT", "/v1/events/{eventId}/thumbnail"].json == {
        "eventId": "evt-1", "result": "accepted", "findingId": identifier}  # fmt: skip
    assert replies["POST", "/v1/cameras"].json == {"accepted": 1}
    assert replies["GET", "/v1/status"].json["pending"] == {"events": 2, "uploads": 1}
    assert replies["GET", "/v1/status"].json["cameras"] == [
        {"cameraId": CAMERA, "online": True, "anonymization": "active"}
    ]
    assert replies["GET", "/v1/movement"].json["periods"][0]["cells"] == [
        {"x": 1.0, "y": 2.0, "presenceSec": 0.0, "entries": 1}
    ]
    assert call(api.port, "GET", "/v1/movement").json == replies["GET", "/v1/movement"].json
    messages = api.poll()
    assert [message.kind for message in messages] == ["finding", "evidence"]
    for message in messages:
        assert data_check(message.kind, message.data) == [], message.kind
    assert messages[0].data["findingId"] == messages[1].data["findingId"] == identifier
    assert api.sender.bodies == [] and api.uploader is not None
    api.uploader.run_due()
    assert api.sender.bodies == [FAKE_JPEG]
    # Repeats change nothing.
    assert call(api.port, "POST", "/v1/events", {"events": [event]}).json["results"][0]["result"] == "duplicate"
    reply = call(api.port, "PUT", "/v1/events/evt-1/thumbnail", content=FAKE_JPEG, headers=JPEG)
    assert (reply.status, reply.json["result"]) == (200, "duplicate")
    assert api.poll() == []


def test_the_photo_is_refused_without_the_anonymization_report(api: ApiSetup) -> None:
    def put(event_id: str) -> Reply:
        return call(api.port, "PUT", f"/v1/events/{event_id}/thumbnail", content=FAKE_JPEG, headers=JPEG)

    reply = call(api.port, "POST", "/v1/events", {"events": [api.event(thumbnail=thumbnail_of())]})
    assert reply.json["results"][0]["result"] == "accepted"
    reply = put("evt-1")
    _error(reply, 409, "anonymization_not_active")
    assert reply.headers["connection"] == "close"  # the photo was not read
    call(api.port, "POST", "/v1/cameras", {"cameras": [api.report(anonymization="inactive")]})
    _error(put("evt-1"), 409, "anonymization_not_active")
    # A report that says `active` after the event does not open the door for that event.
    assert call(api.port, "POST", "/v1/cameras", {"cameras": [api.report()]}).status == 200
    api.advance(5)
    _error(put("evt-1"), 409, "anonymization_not_active")
    assert api.uploader is not None and api.uploader.pending == 0
    messages = api.poll()
    assert "evidence" not in [message.kind for message in messages]
    assert [m.data["evidence"]["thumbnail"] for m in messages if m.kind == "finding"] == [None]
    # An event captured after that report gets its photo.
    call(api.port, "POST", "/v1/events", {"events": [api.event("evt-2", thumbnail=thumbnail_of())]})
    assert put("evt-2").status == 200


def test_the_photo_checks(api: ApiSetup) -> None:
    api.anonymized()
    not_jpeg = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
    events = [
        api.event(thumbnail=thumbnail_of()),
        api.event("evt-png", thumbnail=thumbnail_of(not_jpeg)),
        api.event("evt-none"),
    ]
    call(api.port, "POST", "/v1/events", {"events": events})

    def put(event_id: str, content: bytes, content_type: str | None = "image/jpeg") -> Reply:
        headers = {} if content_type is None else {"Content-Type": content_type}
        return call(api.port, "PUT", f"/v1/events/{event_id}/thumbnail", content=content, headers=headers)

    _error(put("evt-1", FAKE_JPEG, "image/png"), 415, "unsupported_media_type")
    _error(put("evt-1", FAKE_JPEG, None), 415, "unsupported_media_type")
    _error(put("evt-1", FAKE_JPEG, "image/jpeg; charset=utf-8"), 415, "unsupported_media_type")
    _error(put("evt-1", b""), 422, "empty_body")
    _error(put("evt-png", not_jpeg), 422, "not_jpeg")
    reply = put("evt-1", FAKE_JPEG[:-1] + b"\x00")
    _error(reply, 422, "hash_mismatch")
    assert reply.json["error"]["issues"] == [{"path": "/sha256", "code": "hash_mismatch"}]
    reply = put("evt-1", FAKE_JPEG + b"\x00")
    _error(reply, 422, "hash_mismatch")
    assert reply.json["error"]["issues"] == [{"path": "/bytes", "code": "hash_mismatch"}]
    _error(put("evt-unknown", FAKE_JPEG), 404, "event_not_found")
    _error(put("evt-none", FAKE_JPEG), 409, "thumbnail_not_declared")
    _error(put("evt-1", b"\xff\xd8\xff" + b"\x00" * MAX_PHOTO_BYTES), 413, "payload_too_large")
    head = b"PUT /v1/events/evt-1/thumbnail HTTP/1.1\r\nHost: x\r\nContent-Type: image/jpeg\r\n" + auth_line()
    assert _status(raw_call(api.port, head + b"\r\n", half_close=True)) == 411
    chunked = head + b"Transfer-Encoding: chunked\r\n\r\n3\r\n\xff\xd8\xff\r\n0\r\n\r\n"
    assert _status(raw_call(api.port, chunked, half_close=True)) == 411
    assert api.uploader is not None and api.uploader.pending == 0
    assert list((api.tmp / "uploads" / "files").iterdir()) == []
    assert put("evt-1", FAKE_JPEG).status == 200


def test_the_clip_is_not_implemented(api: ApiSetup) -> None:
    call(api.port, "POST", "/v1/events", {"events": [api.event()]})
    for event_id in ("evt-1", "evt-unknown"):
        reply = call(
            api.port, "PUT", f"/v1/events/{event_id}/clip", content=b"\x00" * 64, headers={"Content-Type": "video/mp4"}
        )
        _error(reply, 501, "not_implemented")
    # A clip over any limit is refused the same way, and its bytes are not read.
    head = b"PUT /v1/events/evt-1/clip HTTP/1.1\r\nHost: x\r\nContent-Type: video/mp4\r\n" + auth_line()
    raw = raw_call(api.port, head + b"Content-Length: 99999999999\r\n\r\n", half_close=True)
    assert _status(raw) == 501


def test_the_movement_query(api: ApiSetup) -> None:
    assert call(api.port, "GET", f"/v1/movement?cameraId={CAMERA}").status == 200
    reply = call(api.port, "GET", "/v1/movement?cameraId=P-11-PTZ-1")
    _error(reply, 422, "unknown_camera")
    queries = ["cameraId=", "cameraId=x", f"cameraId={CAMERA}&cameraId={CAMERA}", f"cameraId={CAMERA}&x=1"]
    for query in (*queries, "camera=1", "cameraId=P-11-PAN-1%00", ""):
        reply = call(api.port, "GET", f"/v1/movement?{query}")
        _error(reply, 422, "validation_failed")
        assert reply.json["error"]["issues"] == [{"path": "/cameraId", "code": "pattern"}]


# ---------------------------------------------------------------- headers of a reply


def test_the_replies_show_no_version_and_no_cors(api: ApiSetup) -> None:
    cross = {"Origin": "http://example.test", "Access-Control-Request-Method": "POST"}
    replies = [
        call(api.port, "GET", "/v1/status", headers=cross),
        call(api.port, "OPTIONS", "/v1/events", headers=cross),
        call(api.port, "GET", "/nope", headers=cross),
        call(api.port, "GET", "/v1/status", token=None, headers=cross),
        call(api.port, "POST", "/v1/events", {"events": []}, headers=cross),
    ]
    assert [reply.status for reply in replies] == [200, 405, 404, 401, 422]
    for reply in replies:
        assert reply.headers["server"] == "hss-edge"
        assert not [name for name in reply.headers if name.startswith("access-control")]
        assert reply.headers["cache-control"] == "no-store"
        assert reply.headers["x-content-type-options"] == "nosniff"
        assert "python" not in json.dumps(reply.headers).lower()
    raw = raw_call(api.port, b"\x00\x01\x02\r\n\r\n", half_close=True)
    assert b"Python" not in raw and b"BaseHTTP" not in raw


def test_a_connection_serves_several_requests(api: ApiSetup) -> None:
    body = json.dumps({"cameras": [api.report()]}).encode("ascii")
    post = (b"POST /v1/cameras HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n" + auth_line()
            + b"Content-Length: %d\r\n\r\n" % len(body) + body)  # fmt: skip
    get = b"GET /v1/status HTTP/1.1\r\nHost: x\r\n" + auth_line() + b"\r\n"
    raw = raw_call(api.port, post + get + post + get, half_close=True)
    assert raw.count(b"HTTP/1.1 200 OK") == 4
    assert raw.count(b'"online":true') == 2


# ---------------------------------------------------------------- limits of the server


def _trusted_connection(port: int) -> socket.socket:
    """An open connection that showed the token: one request, answered, and the connection kept."""
    connection = socket.create_connection(("127.0.0.1", port), timeout=5)
    connection.sendall(b"GET /v1/status HTTP/1.1\r\nHost: x\r\n" + auth_line() + b"\r\n")
    assert _read_reply(connection).startswith(b"HTTP/1.1 200 OK\r\n")
    return connection


def test_connections_over_the_limit_are_refused(stub: StubBackend, log: Logger, log_stream: io.StringIO) -> None:
    server = _server(stub, log, max_connections=2)
    try:
        idle = [_trusted_connection(server.port) for _ in range(2)]
        try:
            for _ in range(3):
                reply = call(server.port, "GET", "/v1/status")
                _error(reply, 503, "busy")
                assert (reply.headers["retry-after"], reply.headers["server"]) == ("1", "hss-edge")
            # The connections that showed the token kept their place.
            for connection in idle:
                connection.sendall(b"GET /v1/status HTTP/1.1\r\nHost: x\r\n" + auth_line() + b"\r\n")
                assert _read_reply(connection).startswith(b"HTTP/1.1 200 OK\r\n")
        finally:
            for connection in idle:
                connection.close()
        deadline = time.monotonic() + 5
        while call(server.port, "GET", "/v1/status").status != 200:
            assert time.monotonic() < deadline
            time.sleep(0.05)
    finally:
        server.stop()
    lines = [json.loads(line) for line in log_stream.getvalue().splitlines() if '"code":"busy"' in line]
    # The refusals are counted, and logged at most once per period.
    assert len(lines) == 1 and (lines[0]["operation"], lines[0]["status"]) == ("connection", 503)


def test_a_connection_whose_thread_does_not_start_gives_its_place_back(
    stub: StubBackend, log: Logger, monkeypatch: pytest.MonkeyPatch
) -> None:
    start = socketserver.ThreadingMixIn.process_request
    failures = [0]

    def no_thread(self: Any, request: Any, client_address: Any) -> None:
        if failures[0] < 4:
            failures[0] += 1
            raise RuntimeError("can't start new thread")
        start(self, request, client_address)

    monkeypatch.setattr(socketserver.ThreadingMixIn, "process_request", no_thread)
    server = _server(stub, log, max_connections=2)
    try:
        for _ in range(4):
            # The server closes the connection without a reply.
            assert raw_call(server.port, b"GET /v1/status HTTP/1.1\r\nHost: x\r\n" + auth_line() + b"\r\n") == b""
        assert failures[0] == 4
        # More failures than places: every place came back.
        idle = [_trusted_connection(server.port) for _ in range(2)]
        for connection in idle:
            connection.close()
    finally:
        server.stop()


def test_a_sender_that_stops_in_the_middle_of_a_body_gets_a_timeout(stub: StubBackend, log: Logger) -> None:
    server = _server(stub, log, request_deadline_sec=0.4)
    try:
        head = (
            b"POST /v1/events HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n"
            + auth_line()
        )
        started = time.monotonic()
        raw = raw_call(server.port, head + b'\r\n{"events"')
        assert time.monotonic() - started < 3.0
        assert _status(raw) == 408 and b'"code":"request_timeout"' in raw
        # The same in the middle of the headers: the connection closes.
        started = time.monotonic()
        assert raw_call(server.port, b"GET /v1/status HTTP/1.1\r\nHost") == b""
        assert time.monotonic() - started < 3.0
        assert call(server.port, "GET", "/v1/status").status == 200
    finally:
        server.stop()


def test_a_sender_that_drips_bytes_cannot_hold_a_connection(
    stub: StubBackend, log: Logger, log_stream: io.StringIO
) -> None:
    server = _server(stub, log, request_deadline_sec=0.5)
    try:
        head = b"PUT /v1/events/evt-1/thumbnail HTTP/1.1\r\nHost: x\r\nContent-Type: image/jpeg\r\n"
        head += b"Content-Length: 1000\r\n"
        started = time.monotonic()
        closed = False
        with socket.create_connection(("127.0.0.1", server.port), timeout=5) as connection:
            connection.sendall(head + auth_line() + b"\r\n\xff\xd8\xff")
            # A byte every 0.1 s: each read of the server is fast, and the whole photo would take 100 s.
            for _ in range(50):
                time.sleep(0.1)
                try:
                    connection.sendall(b"\x00")
                except OSError:
                    closed = True
                    break
        assert closed and time.monotonic() - started < 3.0
        assert stub.photos == []
        assert call(server.port, "GET", "/v1/status").status == 200
    finally:
        server.stop()
    assert '"operation":"connection","status":408,"code":"request_timeout","count":1' in log_stream.getvalue()


def test_an_idle_connection_does_not_start_the_deadline(stub: StubBackend, log: Logger) -> None:
    server = _server(stub, log, request_deadline_sec=0.3)
    try:
        with socket.create_connection(("127.0.0.1", server.port), timeout=5) as connection:
            for _ in range(2):
                time.sleep(0.8)  # idle for longer than the deadline of a request
                connection.sendall(b"GET /v1/status HTTP/1.1\r\nHost: x\r\n" + auth_line() + b"\r\n")
                assert _read_reply(connection).startswith(b"HTTP/1.1 200 OK\r\n")
    finally:
        server.stop()


def test_a_defect_of_the_backend_gives_500_without_details(
    stub: StubBackend, log: Logger, log_stream: io.StringIO
) -> None:
    server = _server(stub, log)
    try:
        stub.fail = True
        reply = call(server.port, "GET", "/v1/status")
        _error(reply, 500, "internal_error")
        assert b"SECRET" not in reply.raw and b"Traceback" not in reply.raw
        stub.fail = False
        assert call(server.port, "GET", "/v1/status").json == {"ok": True}
    finally:
        server.stop()
    log_text = log_stream.getvalue()
    assert '"msg":"api request failed","operation":"status","error":"RuntimeError"' in log_text
    assert "SECRET" not in log_text


def test_the_backend_gets_the_checked_values_only(stub: StubBackend, log: Logger) -> None:
    server = _server(stub, log)
    try:
        assert call(server.port, "GET", f"/v1/movement?cameraId={CAMERA}").json == {"cameraId": CAMERA}
        assert call(server.port, "GET", "/v1/movement").json == {"cameraId": None}
        reply = call(server.port, "PUT", "/v1/events/evt_A-1/thumbnail", content=FAKE_JPEG, headers=JPEG)
        assert reply.status == 200 and stub.photos == [FAKE_JPEG]
        # The photo is read to its announced length only: bytes after it are the next request.
        head = b"PUT /v1/events/evt-1/thumbnail HTTP/1.1\r\nHost: x\r\nContent-Type: image/jpeg\r\n" + auth_line()
        raw = raw_call(server.port, head + b"Content-Length: 4\r\n\r\n\xff\xd8\xff\x01EXTRA", half_close=True)
        assert stub.photos[-1] == b"\xff\xd8\xff\x01"
        assert raw.count(b"HTTP/1.1 ") == 2 and b"HTTP/1.1 400 Bad Request" in raw
    finally:
        server.stop()


def test_the_port_in_use_fails_at_creation(stub: StubBackend, log: Logger) -> None:
    server = _server(stub, log)
    try:
        with pytest.raises(OSError, match="in use"):
            ApiServer(("127.0.0.1", server.port), TOKEN, stub, log)
    finally:
        server.stop()


def test_stop_ends_the_threads_and_the_connections(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> None:
    before = {thread.name for thread in threading.enumerate()}
    setup = ApiSetup(tmp_path, inventory, log, http=True)
    port = setup.port
    assert call(port, "GET", "/v1/status").status == 200
    idle = socket.create_connection(("127.0.0.1", port), timeout=5)
    waiting = socket.create_connection(("127.0.0.1", port), timeout=5)
    waiting.sendall(b"POST /v1/events HTTP/1.1\r\nContent-Length: 10\r\n" + auth_line() + b"\r\n")
    server = setup.source._server
    assert server is not None
    deadline = time.monotonic() + 5
    while len(server._connections) < 2:  # the accept loop took both: a stop before that resets them instead
        assert time.monotonic() < deadline
        time.sleep(0.01)
    try:
        started = time.monotonic()
        setup.source.stop()
        assert time.monotonic() - started < 5.0
        assert idle.recv(10) == b""
        with pytest.raises(OSError):
            socket.create_connection(("127.0.0.1", port), timeout=2).close()
    finally:
        idle.close()
        waiting.close()
    deadline = time.monotonic() + 5
    while {thread.name for thread in threading.enumerate()} - before:
        assert time.monotonic() < deadline, {thread.name for thread in threading.enumerate()} - before
        time.sleep(0.05)
    setup.source.stop()  # a second stop is harmless


def test_after_stop_the_backend_refuses(tmp_path: Path, inventory: dict[str, Any], log: Logger) -> None:
    setup = ApiSetup(tmp_path, inventory, log)
    setup.source.stop()
    with pytest.raises(ApiError) as caught:
        setup.events(setup.event())
    assert (caught.value.status, caught.value.code) == (503, "stopping")


# ---------------------------------------------------------------- logs


def test_the_log_has_codes_and_counts_only(api: ApiSetup, log_stream: io.StringIO) -> None:
    api.anonymized()
    marked_id = "evt-SECRET-id"
    event = api.event(marked_id, thumbnail=thumbnail_of(), modelVersion="SECRET-model")
    call(api.port, "GET", "/v1/status", token=WRONG_TOKEN)
    call(
        api.port,
        "GET",
        "/v1/status",
        token=None,
        headers={"Authorization": "Basic U0VDUkVULWJhc2lj", "X-Note": "SECRET-header"},
    )
    call(api.port, "GET", "/SECRET-path")
    call(api.port, "GET", "/v1/movement?cameraId=SECRET-query")
    call(api.port, "POST", "/v1/events", {"events": [{**event, "SECRET-field": "SECRET-value"}]})
    call(api.port, "POST", "/v1/events", content=b'{"SECRET-json', headers=JSON)
    call(api.port, "POST", "/v1/cameras", {"cameras": [api.report()]})
    call(api.port, "POST", "/v1/events", {"events": [event]})
    call(api.port, "PUT", f"/v1/events/{marked_id}/thumbnail", content=FAKE_JPEG[:-1] + b"\x00", headers=JPEG)
    call(api.port, "PUT", f"/v1/events/{marked_id}/thumbnail", content=FAKE_JPEG, headers=JPEG)
    call(api.port, "POST", "/v1/frames", {"frames": [api.frame([person(track=424_242_424)])]})
    api.poll()
    log_text = log_stream.getvalue()
    lines = [json.loads(line) for line in log_text.splitlines()]
    refused = {(line["operation"], line["status"], line["code"], line["count"]) for line in lines
               if line["msg"] == "api request refused"}  # fmt: skip
    assert refused == {
        ("unknown", 401, "unauthorized", 1),  # the second 401 is counted, not logged again
        ("unknown", 404, "not_found", 1),
        ("movement", 422, "validation_failed", 1),
        ("events", 422, "validation_failed", 1),
        ("events", 422, "invalid_json", 1),
        ("thumbnail", 422, "hash_mismatch", 1),
    }
    assert {line["msg"] for line in lines} >= {"api listening", "api events", "api photo queued", "api camera state"}
    for secret in ("SECRET", TOKEN, WRONG_TOKEN, "U0VDUkVU", "424242424", thumbnail_of()["sha256"], "/v1/"):
        assert secret not in log_text, secret
    assert "track" not in log_text.lower()
