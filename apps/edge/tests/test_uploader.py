"""Evidence upload (uploader.py): protocol of the simulated edge, retries, restart, and HTTPS with a verified CA."""

from __future__ import annotations

import hashlib
import io
import os
import shutil
import ssl
import subprocess
import threading
from collections.abc import Iterator, Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from hss_edge.log import Logger
from hss_edge.uploader import Uploader, UploadTarget, https_sender, tls_context

from fake_bench import FAKE_JPEG

FINDING = "6f1c2b9e-3d4a-5b6c-8d7e-9f0a1b2c3d4e"
# Obviously fake token, created for the tests only.
TOKEN = "test-token-" + "x" * 32
OPENSSL = shutil.which("openssl")


class FakeSender:
    def __init__(self, statuses: list[int | Exception]) -> None:
        self.statuses = statuses
        self.calls: list[tuple[str, dict[str, str], bytes]] = []

    def __call__(self, path: str, headers: Mapping[str, str], body: bytes) -> int:
        self.calls.append((path, dict(headers), body))
        status = self.statuses.pop(0) if self.statuses else 201
        if isinstance(status, Exception):
            raise status
        return status


class Clock:
    def __init__(self) -> None:
        self.now = 1_797_022_300.0

    def __call__(self) -> float:
        return self.now


def _uploader(tmp_path: Path, sender: FakeSender, log: Logger, clock: Clock, **options: Any) -> Uploader:
    return Uploader(tmp_path / "uploads", "P-11", TOKEN, sender, log, clock=clock, **options)


def test_put_follows_the_protocol_of_the_simulated_edge(tmp_path: Path, log: Logger, log_stream: io.StringIO) -> None:
    sender = FakeSender([201])
    uploader = _uploader(tmp_path, sender, log, Clock())
    stored = uploader.enqueue(FINDING, FAKE_JPEG)
    assert stored is not None
    digest, size = stored
    assert (digest, size) == (hashlib.sha256(FAKE_JPEG).hexdigest(), len(FAKE_JPEG))
    assert uploader.pending == 1
    uploader.run_due()
    ((path, headers, body),) = sender.calls
    assert path == f"/api/edge/v1/evidence/{FINDING}/thumbnail"
    assert headers == {
        "Authorization": f"Bearer {TOKEN}",
        "Content-Type": "image/jpeg",
        "Content-Length": str(len(FAKE_JPEG)),
        "X-Content-SHA256": hashlib.sha256(body).hexdigest(),
        "X-Point-Id": "P-11",
    }
    assert body == FAKE_JPEG and headers["X-Content-SHA256"] == digest
    assert uploader.pending == 0
    assert list((tmp_path / "uploads" / "jobs").iterdir()) == []
    assert list((tmp_path / "uploads" / "files").iterdir()) == []
    assert TOKEN not in log_stream.getvalue()


@pytest.mark.parametrize("status", [200, 409])
def test_200_and_409_mean_stored(tmp_path: Path, log: Logger, status: int) -> None:
    uploader = _uploader(tmp_path, FakeSender([status]), log, Clock())
    uploader.enqueue(FINDING, FAKE_JPEG)
    uploader.run_due()
    assert uploader.pending == 0


def test_404_retries_with_backoff_and_survives_a_restart(tmp_path: Path, log: Logger) -> None:
    clock = Clock()
    sender = FakeSender([404, 503])
    uploader = _uploader(tmp_path, sender, log, clock)
    uploader.enqueue(FINDING, FAKE_JPEG)
    uploader.run_due()
    uploader.run_due()  # not due yet: 2 s of backoff
    assert len(sender.calls) == 1
    clock.now += 2
    uploader.run_due()
    assert len(sender.calls) == 2
    # A restart reads the job back, with its attempts and its next time (4 s later).
    again = _uploader(tmp_path, sender, log, clock)
    assert again.pending == 1
    again.run_due()
    assert len(sender.calls) == 2
    clock.now += 4
    again.run_due()
    assert len(sender.calls) == 3 and again.pending == 0


def test_rejected_upload_is_final_and_never_logs_the_token(
    tmp_path: Path, log: Logger, log_stream: io.StringIO
) -> None:
    uploader = _uploader(tmp_path, FakeSender([400]), log, Clock())
    uploader.enqueue(FINDING, FAKE_JPEG)
    uploader.run_due()
    assert uploader.pending == 0
    assert '"status":400' in log_stream.getvalue()
    assert "failed for good" in log_stream.getvalue()
    assert TOKEN not in log_stream.getvalue() and "Bearer" not in log_stream.getvalue()


def test_network_errors_retry_until_the_last_attempt(tmp_path: Path, log: Logger, log_stream: io.StringIO) -> None:
    clock = Clock()
    sender = FakeSender([OSError("refused")] * 3)
    uploader = _uploader(tmp_path, sender, log, clock, max_attempts=3)
    uploader.enqueue(FINDING, FAKE_JPEG)
    for _ in range(3):
        uploader.run_due()
        clock.now += 60
    assert len(sender.calls) == 3
    assert uploader.pending == 0
    assert "gave up" in log_stream.getvalue()


def test_a_file_changed_on_disk_is_never_sent(tmp_path: Path, log: Logger) -> None:
    sender = FakeSender([])
    uploader = _uploader(tmp_path, sender, log, Clock())
    uploader.enqueue(FINDING, FAKE_JPEG)
    (tmp_path / "uploads" / "files" / f"{FINDING}.jpg").write_bytes(FAKE_JPEG + b"x")
    uploader.run_due()
    assert sender.calls == [] and uploader.pending == 0


def test_bad_input_and_corrupt_jobs(tmp_path: Path, log: Logger, log_stream: io.StringIO) -> None:
    uploader = _uploader(tmp_path, FakeSender([]), log, Clock())
    for finding, content in (("../x", FAKE_JPEG), (FINDING, b""), (FINDING, b"x" * (1_048_576 + 1))):
        with pytest.raises(ValueError, match="bad evidence file"):
            uploader.enqueue(finding, content)
    (tmp_path / "uploads" / "jobs" / f"{FINDING}-thumbnail.json").write_text('{"findingId": 1}', encoding="utf-8")
    assert _uploader(tmp_path, FakeSender([]), log, Clock()).pending == 0
    assert "corrupt upload job removed" in log_stream.getvalue()


def _finding(index: int) -> str:
    return f"6f1c2b9e-3d4a-5b6c-8d7e-{index:012x}"


def test_the_queue_has_a_bound_of_jobs(tmp_path: Path, log: Logger, log_stream: io.StringIO) -> None:
    # The cloud does not answer: every job stays. Over the bound, a new file is refused and never written.
    uploader = _uploader(tmp_path, FakeSender([OSError("down")] * 10), log, Clock(), max_jobs=3)
    assert all(uploader.enqueue(_finding(i), FAKE_JPEG) is not None for i in range(3))
    uploader.run_due()
    assert uploader.enqueue(_finding(3), FAKE_JPEG) is None
    assert uploader.enqueue(_finding(4), FAKE_JPEG) is None
    assert uploader.pending == 3 and uploader.refused == 2
    files = sorted(p.name for p in (tmp_path / "uploads" / "files").iterdir())
    assert files == [f"{_finding(i)}.jpg" for i in range(3)]
    assert '"msg":"evidence queue full: file refused"' in log_stream.getvalue()
    assert '"refused":2' in log_stream.getvalue()
    # A new file of a finding already queued replaces its job: it takes no new place.
    assert uploader.enqueue(_finding(1), FAKE_JPEG + b"x") is not None
    assert uploader.pending == 3


def test_the_queue_has_a_bound_of_bytes(tmp_path: Path, log: Logger) -> None:
    uploader = _uploader(tmp_path, FakeSender([]), log, Clock(), max_bytes=2 * len(FAKE_JPEG))
    assert uploader.enqueue(_finding(0), FAKE_JPEG) is not None
    assert uploader.enqueue(_finding(1), FAKE_JPEG) is not None
    assert uploader.enqueue(_finding(2), b"\xff") is None  # 1 byte over the bound
    assert uploader.queued_bytes == 2 * len(FAKE_JPEG)
    # A sent job frees its place.
    uploader.run_due()
    assert uploader.queued_bytes == 0
    assert uploader.enqueue(_finding(2), FAKE_JPEG) is not None


def test_the_default_bounds() -> None:
    from hss_edge.uploader import MAX_JOBS, MAX_QUEUE_BYTES

    assert (MAX_JOBS, MAX_QUEUE_BYTES) == (200, 64 * 1024 * 1024)


def test_orphan_and_temporary_files_are_removed_at_start(tmp_path: Path, log: Logger, log_stream: io.StringIO) -> None:
    uploader = _uploader(tmp_path, FakeSender([]), log, Clock())
    assert uploader.enqueue(FINDING, FAKE_JPEG) is not None
    files = tmp_path / "uploads" / "files"
    jobs = tmp_path / "uploads" / "jobs"
    # A crash between the 2 writes of enqueue: a file without its job. And leftovers of interrupted writes.
    (files / f"{_finding(9)}.jpg").write_bytes(FAKE_JPEG)
    (files / f"{_finding(8)}.jpg.tmp").write_bytes(b"half")
    (jobs / f"{_finding(7)}-thumbnail.json.tmp").write_bytes(b"half")
    again = _uploader(tmp_path, FakeSender([]), log, Clock())
    assert again.pending == 1
    assert [p.name for p in files.iterdir()] == [f"{FINDING}.jpg"]
    assert [p.name for p in jobs.iterdir()] == [f"{FINDING}-thumbnail.json"]
    assert '"msg":"orphan evidence file removed"' in log_stream.getvalue()


def test_tls_context_verifies_the_server() -> None:
    context = tls_context(None)
    assert context.verify_mode == ssl.CERT_REQUIRED
    assert context.check_hostname is True
    assert context.minimum_version >= ssl.TLSVersion.TLSv1_2


# ---------------------------------------------------------------- real HTTPS on 127.0.0.1


@pytest.fixture
def https_server(tmp_path: Path) -> Iterator[tuple[int, Path, list[dict[str, Any]]]]:
    if OPENSSL is None:
        if os.environ.get("HSS_EDGE_REQUIRE_OPENSSL") == "1":
            pytest.fail("openssl is not installed and HSS_EDGE_REQUIRE_OPENSSL=1")
        pytest.skip("openssl is not installed")
    subprocess.run(  # noqa: S603 - fixed arguments
        [OPENSSL, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "1",
         "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", "server.key",
         "-out", "server.crt"],
        cwd=tmp_path, check=True, capture_output=True,
    )  # fmt: skip
    received: list[dict[str, Any]] = []

    class Handler(BaseHTTPRequestHandler):
        def do_PUT(self) -> None:
            length = int(self.headers["Content-Length"])
            received.append({"path": self.path, "headers": dict(self.headers), "body": self.rfile.read(length)})
            self.send_response(201)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, format: str, *args: Any) -> None:
            return None

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(tmp_path / "server.crt", tmp_path / "server.key")
    server.socket = context.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_address[1], tmp_path / "server.crt", received
    finally:
        server.shutdown()
        server.server_close()


def test_https_upload_with_the_configured_ca(
    tmp_path: Path, log: Logger, https_server: tuple[int, Path, list[dict[str, Any]]]
) -> None:
    port, ca_file, received = https_server
    sender = https_sender(UploadTarget("localhost", port, TOKEN, ca_file), timeout_sec=5)
    uploader = Uploader(tmp_path / "uploads", "P-11", TOKEN, sender, log)
    stored = uploader.enqueue(FINDING, FAKE_JPEG)
    assert stored is not None
    digest = stored[0]
    uploader.run_due()
    (request,) = received
    assert request["path"] == f"/api/edge/v1/evidence/{FINDING}/thumbnail"
    assert request["body"] == FAKE_JPEG
    assert request["headers"]["X-Content-SHA256"] == digest == hashlib.sha256(request["body"]).hexdigest()
    assert uploader.pending == 0


@pytest.fixture
def mtls_server(tmp_path: Path) -> Iterator[tuple[int, Path, Path, list[str]]]:
    """A server that asks for a client certificate, like the upload gateway of AKS (ADR 0035)."""
    if OPENSSL is None:
        if os.environ.get("HSS_EDGE_REQUIRE_OPENSSL") == "1":
            pytest.fail("openssl is not installed and HSS_EDGE_REQUIRE_OPENSSL=1")
        pytest.skip("openssl is not installed")
    client = tmp_path / "client"
    client.mkdir()
    for subject, san, folder, name in [
        ("/CN=localhost", "DNS:localhost", tmp_path, "server"),
        ("/CN=P-11", None, client, "client"),
    ]:
        args = [OPENSSL, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "1",
                "-subj", subject, "-keyout", f"{name}.key", "-out", f"{name}.crt"]  # fmt: skip
        if san is not None:
            args += ["-addext", f"subjectAltName={san}"]
        subprocess.run(args, cwd=folder, check=True, capture_output=True)  # noqa: S603 - fixed arguments
    peers: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def do_PUT(self) -> None:
            self.rfile.read(int(self.headers["Content-Length"]))
            cert = self.connection.getpeercert()  # type: ignore[attr-defined]
            peers.append(dict(item[0] for item in cert["subject"])["commonName"])
            self.send_response(201)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, format: str, *args: Any) -> None:
            return None

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(tmp_path / "server.crt", tmp_path / "server.key")
    context.verify_mode = ssl.CERT_REQUIRED
    context.load_verify_locations(client / "client.crt")
    server.socket = context.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_address[1], tmp_path / "server.crt", client, peers
    finally:
        server.shutdown()
        server.server_close()


def test_https_upload_presents_the_point_certificate(mtls_server: tuple[int, Path, Path, list[str]]) -> None:
    port, ca_file, client_dir, peers = mtls_server
    sender = https_sender(UploadTarget("localhost", port, TOKEN, ca_file, client_dir), timeout_sec=5)
    assert sender(f"/api/edge/v1/evidence/{FINDING}/thumbnail", {"Content-Length": "1"}, b"x") == 201
    assert peers == ["P-11"]


def test_https_upload_without_the_point_certificate_is_refused_by_a_mtls_server(
    mtls_server: tuple[int, Path, Path, list[str]],
) -> None:
    port, ca_file, _, peers = mtls_server
    sender = https_sender(UploadTarget("localhost", port, TOKEN, ca_file), timeout_sec=5)
    # TLS 1.3: the server refuses the missing certificate after the handshake, on the first read or write.
    with pytest.raises((ssl.SSLError, OSError)):
        sender(f"/api/edge/v1/evidence/{FINDING}/thumbnail", {"Content-Length": "1"}, b"x")
    assert peers == []


def test_tls_context_refuses_a_missing_point_certificate(tmp_path: Path) -> None:
    # A folder without the point certificate fails when the context is built (the first upload). The MQTT link loads
    # the same files at start.
    with pytest.raises(FileNotFoundError):
        tls_context(None, tmp_path)


def test_https_refuses_a_server_the_ca_does_not_sign(
    tmp_path: Path, log: Logger, https_server: tuple[int, Path, list[dict[str, Any]]]
) -> None:
    port, _, received = https_server
    # The system store does not know the test certificate: the TLS handshake fails, nothing is sent.
    sender = https_sender(UploadTarget("localhost", port, TOKEN, None), timeout_sec=5)
    with pytest.raises(ssl.SSLCertVerificationError):
        sender("/api/edge/v1/evidence/x/thumbnail", {}, b"x")
    uploader = Uploader(tmp_path / "uploads", "P-11", TOKEN, sender, log)
    uploader.enqueue(FINDING, FAKE_JPEG)
    uploader.run_due()
    assert received == [] and uploader.pending == 1
