"""A local fake of the camera-lab bench API: a standard library HTTP server on 127.0.0.1, port chosen by the system.

The default replies are trimmed copies of real bench replies, captured with the visionkit stand-in against the
simulator's virtual camera (simulated data only, `tests/fixtures/camera_lab/`), with the drawings of the bench off
(`overlays: false`, as infra/camera-lab/entrypoint.py leaves them). A test changes a reply with `set`.
A POST (the PTZ command, `/api/ptz/control`) is recorded in `posts` and answered from `post_replies`; like the real
bench (`protect_local_preview`), a POST whose Origin is not `http://<its Host>` gets 403.
`raw_server` serves fixed bytes with pauses, for replies that the standard library server cannot produce.
"""

from __future__ import annotations

import contextlib
import json
import socket
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "camera_lab"
# A tiny stand-in for an event photo: JPEG start and end markers around filler bytes. Not an image of anything.
FAKE_JPEG = b"\xff\xd8\xff\xe0" + b"simulated-photo" * 20 + b"\xff\xd9"


def fixture(name: str) -> Any:
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


@dataclass
class Post:
    path: str
    headers: dict[str, str]  # names in lower case
    body: Any


@dataclass
class Reply:
    status: int = 200
    body: bytes = b""
    content_type: str = "application/json"
    delay_sec: float = 0.0
    # Overrides the Content-Length header (to lie about the size).
    length: int | None = None
    # Seconds between 2 bytes of the body (a reply that drips).
    drip_sec: float = 0.0
    # Called before the reply is sent (for example, to move a fake clock while the bench answers).
    hook: Callable[[], None] | None = None


class FakeBench:
    def __init__(self) -> None:
        self.replies: dict[str, Reply] = {}
        self.requests: list[str] = []
        self.posts: list[Post] = []
        self.post_replies: dict[str, Reply] = {}
        self.set_json("/api/status", fixture("status"))
        self.set_json("/api/anonimizacion", fixture("anonimizacion"))
        self.set_json("/api/health", fixture("health"))
        self.set_json("/api/observations", fixture("observations"))
        self.set_json("/api/epp/eventos?limit=100", fixture("eventos"))
        for event in fixture("eventos"):
            self.replies[f"/api/epp/eventos/{event['id']}.jpg"] = Reply(body=FAKE_JPEG, content_type="image/jpeg")
        bench = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                bench.requests.append(self.path)
                reply = bench.replies.get(self.path, Reply(status=404, body=b'{"detail":"Not Found"}'))
                if reply.hook is not None:
                    reply.hook()
                if reply.delay_sec:
                    time.sleep(reply.delay_sec)
                self.send_response(reply.status)
                self.send_header("Content-Type", reply.content_type)
                self.send_header("Content-Length", str(len(reply.body) if reply.length is None else reply.length))
                self.end_headers()
                # The client may give up first (timeout or size bound).
                with contextlib.suppress(OSError):
                    if reply.drip_sec:
                        for index in range(len(reply.body)):
                            self.wfile.write(reply.body[index : index + 1])
                            self.wfile.flush()
                            time.sleep(reply.drip_sec)
                    else:
                        self.wfile.write(reply.body)

            def do_POST(self) -> None:
                size = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(size)
                headers = {name.lower(): value for name, value in self.headers.items()}
                try:
                    body = json.loads(raw)
                except ValueError:
                    body = None
                bench.posts.append(Post(self.path, headers, body))
                origin_ok = headers.get("origin") == f"http://{headers.get('host')}"
                reply = bench.post_replies.get(self.path, Reply(status=404, body=b'{"detail":"Not Found"}'))
                if not origin_ok:
                    reply = Reply(status=403)
                if reply.hook is not None:
                    reply.hook()
                if reply.delay_sec:
                    time.sleep(reply.delay_sec)
                self.send_response(reply.status)
                self.send_header("Content-Type", reply.content_type)
                self.send_header("Content-Length", str(len(reply.body) if reply.length is None else reply.length))
                self.end_headers()
                with contextlib.suppress(OSError):
                    self.wfile.write(reply.body)

            def log_message(self, format: str, *args: Any) -> None:
                return None

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        self._thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def enable_ptz(self) -> None:
        """The PTZ of the bench: its app is mounted at `/ptz`, with its own status (2592 x 1944, not rotated, drawings
        off), people and frame. `/ptz/api/anonimizacion` does not exist: the global `/api/health` has both cameras."""
        self.set_json("/ptz/api/status", {**fixture("status"), "resolution": [2592, 1944]})
        self.set_json("/ptz/api/observations", {"timestamp": 0, "rotated": False, "people": []})
        health = fixture("health")
        health["camaras"]["ptz"] = {**health["camaras"]["panorama"], "resolucion": [2592, 1944]}
        self.set_json("/api/health", health)
        self.replies["/ptz/api/frame.jpg"] = Reply(body=FAKE_JPEG, content_type="image/jpeg")

    def set_json(self, path: str, data: Any, status: int = 200) -> None:
        self.replies[path] = Reply(status=status, body=json.dumps(data).encode("utf-8"))

    def set(self, path: str, reply: Reply) -> None:
        self.replies[path] = reply

    def set_post(self, path: str, data: Any, status: int = 200) -> None:
        self.post_replies[path] = Reply(status=status, body=json.dumps(data).encode("utf-8"))

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@contextmanager
def running_bench() -> Iterator[FakeBench]:
    bench = FakeBench()
    bench.start()
    try:
        yield bench
    finally:
        bench.stop()


@contextmanager
def raw_server(chunks: Sequence[bytes], pause_sec: float) -> Iterator[int]:
    """A loopback server that answers every connection with `chunks`, one after the other, `pause_sec` apart."""
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", 0))
    listener.listen()
    listener.settimeout(0.2)
    stop = threading.Event()

    def answer(connection: socket.socket) -> None:
        with connection, contextlib.suppress(OSError):
            connection.recv(65536)
            for chunk in chunks:
                if stop.is_set():
                    return
                connection.sendall(chunk)
                time.sleep(pause_sec)

    def serve() -> None:
        while not stop.is_set():
            try:
                connection, _ = listener.accept()
            except (TimeoutError, OSError):
                continue
            threading.Thread(target=answer, args=(connection,), daemon=True).start()

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    port: int = listener.getsockname()[1]
    try:
        yield port
    finally:
        stop.set()
        thread.join(timeout=2)
        listener.close()


def free_port() -> int:
    """A loopback port with nothing listening on it (the bench is down)."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        port: int = probe.getsockname()[1]
    return port
