"""Agent with a fake link, a fake clock and the fake source. No broker."""

from __future__ import annotations

import io
import json
import threading
from typing import Any

import pytest

from hss_edge.agent import SOFTWARE_VERSION
from hss_edge.contract import event_issues
from hss_edge.sources.base import SourceMetrics

from conftest import Harness


def _connect(h: Harness) -> None:
    h.agent.start()
    h.link.connect()
    h.agent.tick()


def _data(h: Harness, kind: str) -> list[dict[str, Any]]:
    return [event["data"] for topic, event, *_ in h.link.published if topic.endswith(f"/{kind}")]


def test_every_published_event_is_valid(harness: Harness) -> None:
    _connect(harness)
    harness.source.set_online(False)
    harness.clock.advance(61)
    harness.agent.tick()
    harness.agent.shutdown()
    assert harness.link.published
    for topic, event, *_ in harness.link.published:
        assert event_issues(topic, event) == [], topic


def test_connect_publishes_state_then_inventory_retained(harness: Harness) -> None:
    _connect(harness)
    assert harness.link.started
    assert harness.link.kinds() == ["state", "inventory"]
    (state_topic, state, qos, retain) = harness.link.published[0]
    assert (state_topic, qos, retain) == ("gchub/v2/P-11/state", 1, True)
    assert state["data"]["online"] is True
    assert state["data"]["cameras"] == [{"cameraId": "P-11-PAN-1", "online": True}]
    assert state["data"]["softwareVersion"] == SOFTWARE_VERSION
    assert state["source"] == "gchub/edge/P-11"
    assert state["seq"] >= 1
    inventory = harness.link.published[1]
    assert inventory[2:] == (1, True)
    assert inventory[1]["data"]["softwareVersion"] == SOFTWARE_VERSION
    assert len(harness.outbox) == 0


def test_reconnect_publishes_state_and_inventory_again(harness: Harness) -> None:
    _connect(harness)
    harness.link.connected = False
    harness.link.connect()
    harness.agent.tick()
    assert harness.link.kinds() == ["state", "inventory", "state", "inventory"]


def test_heartbeat_every_period_while_connected(harness: Harness) -> None:
    _connect(harness)
    harness.clock.advance(59)
    harness.agent.tick()
    assert len(_data(harness, "state")) == 1
    harness.clock.advance(1)
    harness.agent.tick()
    assert len(_data(harness, "state")) == 2


def test_no_heartbeat_while_disconnected(harness: Harness) -> None:
    harness.agent.start()
    harness.clock.advance(61)
    harness.agent.tick()
    assert [item.cls for item in harness.outbox.items()] == ["telemetry"]


def test_telemetry_every_10_s_with_null_where_there_is_no_source(harness: Harness) -> None:
    _connect(harness)
    harness.clock.advance(10)
    harness.agent.tick()
    (topic, event, qos, retain) = harness.link.published[-1]
    assert (topic, qos, retain) == ("gchub/v2/P-11/tel", 0, False)
    tel = event["data"]
    for key in (
        "batteryPct",
        "solarW",
        "loadW",
        "edgeTempC",
        "inferenceFps",
        "clockOffsetMs",
        "cpuPct",
        "gpuPct",
        "framesVideo",
        "framesAnalyzed",
        "inferenceMs",
    ):
        assert tel[key] is None, key
    assert tel["link"] == {"type": "other", "latencyMs": 12.5}
    assert tel["camerasOnline"] == 1
    assert tel["uptimeSec"] == 10
    assert tel["linkTxKb"] > 0
    assert 0 <= tel["storageUsedPct"] <= 100
    harness.clock.advance(10)
    harness.agent.tick()
    assert len(_data(harness, "tel")) == 2


def test_telemetry_carries_the_load_of_the_source(harness: Harness, monkeypatch: pytest.MonkeyPatch) -> None:
    metrics = SourceMetrics(
        cpu_pct=37.5, gpu_pct=62.0, frames_video=150, frames_analyzed=48, inference_ms=83.4, inference_fps=4.8
    )
    monkeypatch.setattr(harness.source, "metrics", lambda: metrics)
    _connect(harness)
    harness.clock.advance(10)
    harness.agent.tick()
    (topic, event, *_) = harness.link.published[-1]
    tel = event["data"]
    assert (tel["cpuPct"], tel["gpuPct"], tel["framesVideo"], tel["framesAnalyzed"], tel["inferenceMs"]) == (
        37.5,
        62.0,
        150,
        48,
        83.4,
    )
    assert event_issues(topic, event) == []


def test_camera_change_sends_health_and_state(harness: Harness) -> None:
    _connect(harness)
    harness.source.set_online(False)
    harness.agent.tick()
    assert harness.link.kinds()[2:] == ["evt/health", "state"]
    health = _data(harness, "evt/health")[0]
    assert health == {
        "component": "camera",
        "cameraId": "P-11-PAN-1",
        "status": "down",
        "reason": "video_loss",
        "observedAt": "2026-12-11T13:00:00.000Z",
    }
    assert _data(harness, "state")[-1]["cameras"] == [{"cameraId": "P-11-PAN-1", "online": False}]
    harness.source.set_online(True)
    harness.agent.tick()
    assert _data(harness, "evt/health")[-1]["status"] == "ok"


def test_events_wait_in_the_outbox_while_offline_and_keep_their_order(harness: Harness) -> None:
    harness.agent.start()
    harness.source.set_online(False)
    harness.agent.tick()
    harness.clock.advance(10)
    harness.agent.tick()
    assert [item.cls for item in harness.outbox.items()] == ["health", "state", "telemetry"]
    harness.link.connect()
    harness.agent.tick()
    assert harness.link.kinds() == ["evt/health", "tel", "state", "inventory"]
    seqs = [event["seq"] for _, event, *_ in harness.link.published]
    assert seqs == sorted(seqs)


def test_a_newer_state_replaces_a_pending_one(harness: Harness) -> None:
    harness.agent.start()
    harness.agent.publish_state(online=True)
    harness.agent.publish_state(online=True)
    harness.agent.publish_inventory()
    harness.agent.publish_inventory()
    assert [item.cls for item in harness.outbox.items()] == ["state", "inventory"]


def test_a_failed_publish_keeps_the_event_with_the_same_id(harness: Harness) -> None:
    harness.agent.start()
    harness.link.connected = True
    harness.link.fail = True
    harness.agent.publish_state(online=True)
    harness.agent.drain()
    pending = harness.outbox.items()
    assert len(pending) == 1
    harness.link.fail = False
    harness.agent.drain()
    assert harness.link.published[0][1]["id"] == pending[0].id
    assert harness.link.published[0][1]["seq"] == pending[0].seq


def test_an_invalid_event_is_refused_and_never_queued(harness: Harness, log_stream: io.StringIO) -> None:
    harness.agent.start()
    bad = {"component": "camera", "cameraId": "P-12-PAN-1", "status": "down", "reason": None, "observedAt": "x"}
    assert harness.agent.emit("health", bad, "2026-12-11T13:00:00.000Z") is False
    assert len(harness.outbox) == 0
    record = json.loads(log_stream.getvalue().splitlines()[-1])
    assert record["level"] == "error"
    assert record["msg"] == "event refused by the contract"
    assert "P-12" not in record["issues"]


def test_an_invalid_inventory_is_refused(harness: Harness) -> None:
    harness.agent._inventory["cameras"][0]["cameraId"] = "P-12-PAN-1"
    harness.agent.start()
    harness.agent.publish_inventory()
    assert len(harness.outbox) == 0


def test_shutdown_sends_offline_state_drains_and_disconnects(harness: Harness) -> None:
    _connect(harness)
    harness.agent.shutdown()
    last = harness.link.published[-1]
    assert last[0] == "gchub/v2/P-11/state"
    assert last[1]["data"]["online"] is False
    assert harness.link.stopped
    assert len(harness.outbox) == 0
    harness.agent.shutdown()
    assert harness.agent.emit("state", {}, "x") is False


def test_shutdown_offline_keeps_the_events_on_disk(harness: Harness) -> None:
    harness.agent.start()
    harness.agent.shutdown(timeout_sec=0)
    assert [item.cls for item in harness.outbox.items()] == ["state"]
    assert harness.outbox.items()[0].data["online"] is False


def test_run_stops_when_the_event_is_set(harness: Harness) -> None:
    stop = threading.Event()
    stop.set()
    harness.agent.run(stop)
    assert harness.link.started
    assert harness.link.stopped
