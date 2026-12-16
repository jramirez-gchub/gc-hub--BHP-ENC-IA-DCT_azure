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


def test_main_gives_the_source_the_backlog_of_the_outbox(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    import hss_edge.__main__ as entry
    from hss_edge.outbox import Outbox

    from conftest import EXAMPLE_INVENTORY

    tls = tmp_path / "tls"
    tls.mkdir()
    for name in ("ca.crt", "client.crt", "client.key"):
        (tls / name).write_text("placeholder", encoding="utf-8")
    (tls / "client.key").chmod(0o600)
    env = {
        "HSS_EDGE_POINT_ID": "P-11",
        "HSS_EDGE_MQTT_URL": "mqtts://mqtt:8883",
        "HSS_EDGE_TLS_DIR": str(tls),
        "HSS_EDGE_DATA_DIR": str(tmp_path / "data"),
        "HSS_EDGE_INVENTORY_FILE": str(EXAMPLE_INVENTORY),
        "HSS_EDGE_SOURCE": "fake",
        "HSS_EDGE_ALLOW_FAKE_SOURCE": "1",
    }
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    # 2 findings and 3 telemetry messages wait in the outbox from an earlier run. Only the findings count: the
    # outbox drops telemetry when it is full, and telemetry must not stop new events during a long link outage.
    waiting = Outbox(tmp_path / "data" / "outbox", Logger(io.StringIO()))
    for cls in ("finding", "telemetry", "telemetry", "finding", "telemetry"):
        waiting.enqueue(cls=cls, topic="t", qos=0, retain=False, type="x", time="2026-01-01T00:00:00Z", data={})
    seen: list[int] = []

    def create_source(config: object, log: object, backlog: object = None) -> None:
        assert callable(backlog)
        seen.append(backlog())
        raise OSError("stop the entry point here")

    # No broker and no real certificate: the link is not built, and the entry point stops when it makes the source.
    monkeypatch.setattr(entry, "MqttLink", lambda **options: object())
    monkeypatch.setattr(entry, "create_source", create_source)
    assert entry.main() == EXIT_CONFIG
    assert seen == [2]
    assert "source cannot be created" in capsys.readouterr().err
