"""TLS endpoint of development in front of the app, for the evidence upload of `hss-edge` (ADR 0033). Never production.

`hss-edge` uploads evidence over `https://` only and verifies the certificate. The development app listens on plain
HTTP (`web:3100`). This forwarder closes the gap without an insecure switch in the product:

    hss-edge --TLS--> this forwarder (site network) --TCP--> web:3100 on `site` = the `link` container --> app

So the upload of P-11 crosses the `link` container like the upload of the simulated edge, and the link faults apply.

Certificate: at the first start the forwarder makes a private CA and a server certificate for `CERT_NAME` with the
`openssl` binary of the image (fixed arguments, no shell). The CA key is deleted at once. Layout of `TLS_DIR` (a
volume that only this container mounts read-write):

    key/server.key, key/server.crt   mode 0600 and 0644. Only this container mounts `key/`.
    ca/ca.crt                        the only file that `hss-edge` mounts (read-only, `HSS_EDGE_UPLOAD_CA_FILE`).

The forwarder does not read or log the traffic: it copies bytes. Limits: 32 connections at a time, 60 s without a byte
in a direction closes the connection, 10 s for the TLS handshake.

Variables: UPLOAD_PROXY_LISTEN_PORT (8443), UPLOAD_PROXY_UPSTREAM_HOST (web), UPLOAD_PROXY_UPSTREAM_PORT (3100),
UPLOAD_PROXY_TLS_DIR (/var/lib/hss-edge), UPLOAD_PROXY_CERT_NAME (web).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
import signal
import ssl
import subprocess
import sys
import tempfile
from pathlib import Path

OPENSSL = "/usr/bin/openssl"
VALIDITY_DAYS = "365"
MAX_CONNECTIONS = 32
IDLE_TIMEOUT_SEC = 60.0
HANDSHAKE_TIMEOUT_SEC = 10.0
CHUNK_BYTES = 65536
NAME = re.compile(r"[a-z0-9][a-z0-9.-]{0,62}", re.ASCII)


def log(level: str, msg: str, **fields: object) -> None:
    print(json.dumps({"level": level, "msg": msg, **fields}), flush=True)


def _openssl(*args: str) -> None:
    # Fixed program and arguments: no shell, no value from a request. The output may name files, never key bytes.
    subprocess.run([OPENSSL, *args], check=True, capture_output=True, timeout=60)  # noqa: S603


def ensure_certificate(tls_dir: Path, name: str) -> tuple[Path, Path]:
    """Make the CA and the server certificate once. Returns the paths of the server certificate and key."""
    if NAME.fullmatch(name) is None:
        raise ValueError("bad certificate name")
    key_dir, ca_dir = tls_dir / "key", tls_dir / "ca"
    cert, key, ca = key_dir / "server.crt", key_dir / "server.key", ca_dir / "ca.crt"
    if cert.is_file() and key.is_file() and ca.is_file():
        return cert, key
    key_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    ca_dir.mkdir(mode=0o755, parents=True, exist_ok=True)
    # Inside TLS_DIR: os.replace below cannot cross file systems (/tmp is a tmpfs).
    with tempfile.TemporaryDirectory(dir=tls_dir, prefix=".new-") as work_name:
        work = Path(work_name)
        ca_key, csr, ext = work / "ca.key", work / "server.csr", work / "server.ext"
        _openssl(
            "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
            "-keyout", str(ca_key), "-out", str(work / "ca.crt"), "-days", VALIDITY_DAYS,
            "-subj", "/CN=gchub-dev-upload-ca",
            "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0",
            "-addext", "keyUsage=critical,keyCertSign,cRLSign",
        )  # fmt: skip
        _openssl(
            "req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
            "-keyout", str(work / "server.key"), "-out", str(csr), "-subj", f"/CN={name}",
        )  # fmt: skip
        ext.write_text(
            f"subjectAltName=DNS:{name}\nbasicConstraints=critical,CA:FALSE\n"
            "keyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n"
            "subjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n",
            encoding="ascii",
        )
        _openssl(
            "x509", "-req", "-in", str(csr), "-CA", str(work / "ca.crt"), "-CAkey", str(ca_key),
            "-set_serial", "0x" + os.urandom(16).hex(), "-days", VALIDITY_DAYS, "-extfile", str(ext),
            "-out", str(work / "server.crt"),
        )  # fmt: skip
        # The CA key leaves with the temporary folder: no other certificate can be signed with this CA.
        os.replace(work / "server.key", key)
        key.chmod(0o600)
        os.replace(work / "server.crt", cert)
        cert.chmod(0o644)
        os.replace(work / "ca.crt", ca)
        ca.chmod(0o644)
    log("info", "development upload certificate created", name=name)
    return cert, key


def server_context(cert: Path, key: Path) -> ssl.SSLContext:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(str(cert), str(key))
    return context


async def _pipe(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    try:
        while True:
            chunk = await asyncio.wait_for(reader.read(CHUNK_BYTES), IDLE_TIMEOUT_SEC)
            if not chunk:
                break
            writer.write(chunk)
            await writer.drain()
    finally:
        with contextlib.suppress(OSError, RuntimeError):
            if writer.can_write_eof():
                writer.write_eof()


class Forwarder:
    def __init__(self, upstream_host: str, upstream_port: int) -> None:
        self._host = upstream_host
        self._port = upstream_port
        self._slots = asyncio.Semaphore(MAX_CONNECTIONS)

    async def handle(self, client_reader: asyncio.StreamReader, client_writer: asyncio.StreamWriter) -> None:
        if self._slots.locked():
            client_writer.close()
            return
        async with self._slots:
            upstream_writer = None
            try:
                upstream_reader, upstream_writer = await asyncio.wait_for(
                    asyncio.open_connection(self._host, self._port), HANDSHAKE_TIMEOUT_SEC
                )
                await asyncio.gather(
                    _pipe(client_reader, upstream_writer), _pipe(upstream_reader, client_writer)
                )  # fmt: skip
            except (OSError, asyncio.TimeoutError, ssl.SSLError) as error:
                log("warn", "upload connection closed", error=type(error).__name__)
            finally:
                for writer in (client_writer, upstream_writer):
                    if writer is not None:
                        writer.close()
                        with contextlib.suppress(OSError, ssl.SSLError, asyncio.TimeoutError):
                            await asyncio.wait_for(writer.wait_closed(), 5)


async def serve(port: int, context: ssl.SSLContext, forwarder: Forwarder) -> None:
    server = await asyncio.start_server(
        forwarder.handle, host="0.0.0.0", port=port, ssl=context,  # noqa: S104 - the site network of development
        ssl_handshake_timeout=HANDSHAKE_TIMEOUT_SEC,
    )  # fmt: skip
    log("info", "upload TLS forwarder listening", port=port)
    async with server:
        await server.serve_forever()


def _port(name: str, default: int) -> int:
    value = os.environ.get(name, str(default))
    if not value.isascii() or not value.isdigit() or not 1 <= int(value) <= 65535:
        raise ValueError(f"{name} must be a port number")
    return int(value)


def _stop(signum: int, frame: object) -> None:
    raise KeyboardInterrupt


def main() -> int:
    try:
        port = _port("UPLOAD_PROXY_LISTEN_PORT", 8443)
        upstream_port = _port("UPLOAD_PROXY_UPSTREAM_PORT", 3100)
        upstream_host = os.environ.get("UPLOAD_PROXY_UPSTREAM_HOST", "web")
        if NAME.fullmatch(upstream_host) is None:
            raise ValueError("UPLOAD_PROXY_UPSTREAM_HOST must be a host name")
        tls_dir = Path(os.environ.get("UPLOAD_PROXY_TLS_DIR", "/var/lib/hss-edge"))
        cert, key = ensure_certificate(tls_dir, os.environ.get("UPLOAD_PROXY_CERT_NAME", "web"))
        context = server_context(cert, key)
    except (ValueError, OSError, ssl.SSLError, subprocess.SubprocessError) as error:
        code = getattr(error, "errno", None)
        log("error", "upload TLS forwarder cannot start", error=type(error).__name__, errno=code)
        return 2
    # PID 1 of the container: without a handler the kernel ignores SIGTERM and `docker stop` waits for its timeout.
    signal.signal(signal.SIGTERM, _stop)
    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(serve(port, context, Forwarder(upstream_host, upstream_port)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
