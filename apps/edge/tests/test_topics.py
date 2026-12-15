from __future__ import annotations

import pytest

from hss_edge.contract.topics import (
    SENDABLE_KINDS,
    TOPIC_SPECS,
    ParsedTopic,
    build_topic,
    edge_may_publish,
    edge_may_subscribe,
    edge_subscription_filters,
    expected_source,
    parse_topic,
)

from conftest import REPO_DIR


def test_build_topic_of_each_kind() -> None:
    assert build_topic("P-11", "state") == "gchub/v2/P-11/state"
    assert build_topic("P-11", "finding") == "gchub/v2/P-11/evt/finding"
    assert build_topic("P-11", "tel") == "gchub/v2/P-11/tel"
    assert build_topic("P-11", "cmd_res", "evidence.fetch") == "gchub/v2/P-11/cmd/evidence.fetch/res"


@pytest.mark.parametrize(
    ("point", "kind", "name"),
    [("P-1", "state", None), ("P-11", "cmd_req", None), ("P-11", "cmd_req", "reboot"), ("P-11", "state", "ptz")],
)
def test_build_topic_raises_on_programming_errors(point: str, kind: str, name: str | None) -> None:
    with pytest.raises(ValueError, match=r"point id|command|name"):
        build_topic(point, kind, name)


def test_parse_topic_round_trip() -> None:
    for kind in TOPIC_SPECS:
        name = "ptz" if kind.startswith("cmd_") else None
        parsed = parse_topic(build_topic("P-11", kind, name))
        assert parsed == ParsedTopic("P-11", kind, name)


@pytest.mark.parametrize(
    "topic",
    [
        "gchub/v1/P-11/state",
        "gchub/v2/+/state",
        "gchub/v2/P-11/#",
        "gchub/v2/P-1/state",
        "gchub/v2/P-\u0661\u0661/state",
        "gchub/v2/P-11/state/x",
        "gchub/v2/P-11/cmd/reboot/req",
        "gchub/v2/P-11/cmd/ptz/ack",
        "gchub/v2/P-11",
        "x" * 200,
        42,
    ],
)
def test_parse_topic_returns_none_for_anything_else(topic: object) -> None:
    assert parse_topic(topic) is None


def test_qos_and_retain_of_the_sendable_kinds() -> None:
    table = {kind: (TOPIC_SPECS[kind].qos, TOPIC_SPECS[kind].retain) for kind in SENDABLE_KINDS}
    assert table == {
        "state": (1, True),
        "inventory": (1, True),
        "obs": (1, False),
        "finding": (1, False),
        "evidence": (1, False),
        "health": (1, False),
        "tel": (0, False),
        "cmd_res": (1, False),
    }
    assert all(TOPIC_SPECS[kind].direction == "edge_to_cloud" for kind in SENDABLE_KINDS)


def test_expected_source() -> None:
    assert expected_source(ParsedTopic("P-11", "state")) == "gchub/edge/P-11"
    assert expected_source(ParsedTopic("P-11", "cfg_zones")) == "gchub/cloud"


def test_edge_publishes_only_on_its_point_edge_to_cloud() -> None:
    assert edge_may_publish("P-11", "gchub/v2/P-11/evt/finding")
    assert not edge_may_publish("P-11", "gchub/v2/P-12/evt/finding")
    assert not edge_may_publish("P-11", "gchub/v2/P-11/cfg/zones")
    assert not edge_may_publish("P-11", "gchub/v2/P-11/cmd/ptz/req")


def test_edge_subscribes_only_to_its_exact_filters() -> None:
    assert edge_subscription_filters("P-11") == [
        "gchub/v2/P-11/cmd/+/req",
        "gchub/v2/P-11/cfg/zones",
        "gchub/v2/P-11/cfg/rules",
        "gchub/v2/P-11/cfg/release",
    ]
    assert edge_may_subscribe("P-11", "gchub/v2/P-11/cfg/zones")
    assert not edge_may_subscribe("P-11", "gchub/v2/P-11/#")
    assert not edge_may_subscribe("P-1", "gchub/v2/P-1/cfg/zones")
    with pytest.raises(ValueError, match="point id"):
        edge_subscription_filters("P-1")


def test_broker_acl_lets_the_edge_publish_every_sendable_kind() -> None:
    acl = (REPO_DIR / "infra" / "sim" / "mosquitto.acl").read_text(encoding="utf-8")
    writes = {line.split()[-1] for line in acl.splitlines() if line.startswith("pattern write")}
    for kind in SENDABLE_KINDS:
        if kind == "cmd_res":
            topic = build_topic("P-11", kind, "live.start").replace("live.start", "+")
        else:
            topic = build_topic("P-11", kind)
        assert topic.replace("P-11", "%u") in writes
