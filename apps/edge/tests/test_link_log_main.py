"""TLS context, link without a broker, JSON logs and the entry point."""

from __future__ import annotations

import io
import json
import os
import shutil
import ssl
import subprocess
from pathlib import Path

import pytest

from hss_edge.__main__ import EXIT_CONFIG, main
from hss_edge.link import LinkError, MqttLink, Will, tls_context
from hss_edge.log import MAX_FIELD_CHARS, Logger

OPENSSL = shutil.which("openssl")


def _openssl(*args: str, cwd: Path) -> None:
    assert OPENSSL is not None
    subprocess.run([OPENSSL, *args], cwd=cwd, check=True, capture_output=True)  # noqa: S603 - fixed arguments


@pytest.fixture
def tls_dir(tmp_path: Path) -> Path:
    if OPENSSL is None:
        # `make edge-test` sets the variable: there, a missing openssl must not hide the TLS tests.
        if os.environ.get("HSS_EDGE_REQUIRE_OPENSSL") == "1":
            pytest.fail("openssl is not installed and HSS_EDGE_REQUIRE_OPENSSL=1")
        pytest.skip("openssl is not installed")
    _openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "1",
             "-subj", "/CN=test-ca", "-keyout", "ca.key", "-out", "ca.crt", cwd=tmp_path)  # fmt: skip
    _openssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
             "-subj", "/CN=P-11", "-keyout", "client.key", "-out", "client.csr", cwd=tmp_path)  # fmt: skip
    _openssl("x509", "-req", "-in", "client.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-days", "1",
             "-out", "client.crt", cwd=tmp_path)  # fmt: skip
    return tmp_path


def test_tls_context_is_strict(tls_dir: Path) -> None:
    context = tls_context(tls_dir)
    assert context.minimum_version == ssl.TLSVersion.TLSv1_3
    assert context.check_hostname is True
    assert context.verify_mode == ssl.CERT_REQUIRED


def test_tls_context_fails_on_a_missing_file(tmp_path: Path) -> None:
    with pytest.raises(OSError, match="No such file"):
        tls_context(tmp_path)


def test_link_refuses_to_publish_when_not_connected(tls_dir: Path, log: Logger) -> None:
    link = MqttLink(
        host="localhost", port=8883, client_id="P-11", tls_dir=tls_dir, will=Will("gchub/v2/P-11/state", b"{}"), log=log
    )
    assert link.connected is False
    assert link.latency_ms() is None
    with pytest.raises(LinkError, match="not connected"):
        link.publish("gchub/v2/P-11/state", b"{}", 1, True)


def test_logger_writes_json_lines_and_truncates_fields() -> None:
    stream = io.StringIO()
    Logger(stream).warn("message", value="x" * 1000, count=3, flag=None)
    record = json.loads(stream.getvalue())
    assert record["level"] == "warn"
    assert record["service"] == "hss-edge"
    assert record["msg"] == "message"
    assert len(record["value"]) == MAX_FIELD_CHARS
    assert (record["count"], record["flag"]) == (3, None)


def test_main_without_configuration_exits_with_a_clear_error(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    for name in ("HSS_EDGE_POINT_ID", "HSS_EDGE_MQTT_URL", "HSS_EDGE_TLS_DIR", "HSS_EDGE_DATA_DIR"):
        monkeypatch.delenv(name, raising=False)
    assert main() == EXIT_CONFIG
    record = json.loads(capsys.readouterr().err.strip())
    assert record["msg"] == "invalid configuration"
    assert record["error"] == "HSS_EDGE_POINT_ID is required"
