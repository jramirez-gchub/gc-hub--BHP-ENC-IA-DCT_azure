"""Tests of the TLS endpoint of development (`dev/upload_tls_proxy.py`, infra/compose.camera-lab.yaml).

The forwarder is not part of the package: it runs only in the development stack. These tests check the properties the
stack depends on: the CA key is gone, the server key is private, `ca/` holds the CA certificate only, a client that
trusts that CA reaches the upstream through TLS, and a client that does not trust it is refused.
"""

from __future__ import annotations

import asyncio
import importlib.util
import os
import shutil
import ssl
import stat
from pathlib import Path
from types import ModuleType

import pytest

EDGE_DIR = Path(__file__).resolve().parents[1]
OPENSSL = shutil.which("openssl")


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("upload_tls_proxy", EDGE_DIR / "dev" / "upload_tls_proxy.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def proxy(monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    if OPENSSL is None:
        if os.environ.get("HSS_EDGE_REQUIRE_OPENSSL") == "1":
            pytest.fail("openssl is not installed and HSS_EDGE_REQUIRE_OPENSSL=1")
        pytest.skip("openssl is not installed")
    module = _load()
    monkeypatch.setattr(module, "OPENSSL", OPENSSL)
    return module


def test_certificate_layout(proxy: ModuleType, tmp_path: Path) -> None:
    cert, key = proxy.ensure_certificate(tmp_path, "web")
    assert sorted(p.name for p in (tmp_path / "ca").iterdir()) == ["ca.crt"]
    assert sorted(p.name for p in (tmp_path / "key").iterdir()) == ["server.crt", "server.key"]
    assert stat.S_IMODE(key.stat().st_mode) == 0o600
    assert stat.S_IMODE((tmp_path / "key").stat().st_mode) == 0o700
    # No CA key anywhere: no other certificate can be signed with this CA.
    assert not list(tmp_path.rglob("*ca.key"))
    before = cert.read_bytes()
    proxy.ensure_certificate(tmp_path, "web")
    assert cert.read_bytes() == before


def test_bad_certificate_name(proxy: ModuleType, tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="bad certificate name"):
        proxy.ensure_certificate(tmp_path, "web/../x")


async def _round_trip(proxy: ModuleType, tmp_path: Path, client_context: ssl.SSLContext) -> bytes:
    async def upstream(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        data = await reader.readexactly(5)
        writer.write(b"echo:" + data)
        await writer.drain()
        writer.close()

    upstream_server = await asyncio.start_server(upstream, "127.0.0.1", 0)
    upstream_port = upstream_server.sockets[0].getsockname()[1]
    cert, key = proxy.ensure_certificate(tmp_path, "web")
    forwarder = proxy.Forwarder("127.0.0.1", upstream_port)
    tls_server = await asyncio.start_server(forwarder.handle, "127.0.0.1", 0, ssl=proxy.server_context(cert, key))
    port = tls_server.sockets[0].getsockname()[1]
    try:
        reader, writer = await asyncio.open_connection("127.0.0.1", port, ssl=client_context, server_hostname="web")
        writer.write(b"hello")
        await writer.drain()
        reply = await asyncio.wait_for(reader.read(100), 5)
        writer.close()
        return reply
    finally:
        tls_server.close()
        upstream_server.close()


def test_forwards_bytes_to_the_upstream(proxy: ModuleType, tmp_path: Path) -> None:
    proxy.ensure_certificate(tmp_path, "web")
    context = ssl.create_default_context(cafile=str(tmp_path / "ca" / "ca.crt"))
    assert asyncio.run(_round_trip(proxy, tmp_path, context)) == b"echo:hello"


def test_client_without_the_ca_is_refused(proxy: ModuleType, tmp_path: Path) -> None:
    with pytest.raises(ssl.SSLCertVerificationError):
        asyncio.run(_round_trip(proxy, tmp_path, ssl.create_default_context()))
