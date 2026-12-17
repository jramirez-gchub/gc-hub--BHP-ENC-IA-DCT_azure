"""MQTT topics of the contract (`packages/edge-contract/src/topics.ts`), prefix `gchub/v2`."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from .ids import is_point_id

CONTRACT_VERSION = 2
TOPIC_PREFIX = f"gchub/v{CONTRACT_VERSION}"
MAX_TOPIC_LENGTH = 128

ALL_COMMAND_NAMES = ("ptz", "live.start", "live.stop", "snapshot", "config.apply", "evidence.fetch", "mlac")

Direction = Literal["edge_to_cloud", "cloud_to_edge"]


@dataclass(frozen=True)
class TopicSpec:
    suffix: str
    direction: Direction
    qos: Literal[0, 1]
    retain: bool


# QoS and retain flag per topic kind. Command topics use the suffix `cmd/{name}/req|res`.
TOPIC_SPECS: dict[str, TopicSpec] = {
    "state": TopicSpec("state", "edge_to_cloud", 1, True),
    "inventory": TopicSpec("inventory", "edge_to_cloud", 1, True),
    "obs": TopicSpec("obs", "edge_to_cloud", 1, False),
    "finding": TopicSpec("evt/finding", "edge_to_cloud", 1, False),
    "evidence": TopicSpec("evt/evidence", "edge_to_cloud", 1, False),
    "health": TopicSpec("evt/health", "edge_to_cloud", 1, False),
    "tel": TopicSpec("tel", "edge_to_cloud", 0, False),
    "cmd_req": TopicSpec("cmd/{name}/req", "cloud_to_edge", 1, False),
    "cmd_res": TopicSpec("cmd/{name}/res", "edge_to_cloud", 1, False),
    "cfg_zones": TopicSpec("cfg/zones", "cloud_to_edge", 1, True),
    "cfg_rules": TopicSpec("cfg/rules", "cloud_to_edge", 1, True),
    "cfg_ack": TopicSpec("cfg/ack", "edge_to_cloud", 1, False),
    "cfg_release": TopicSpec("cfg/release", "cloud_to_edge", 1, True),
    "update": TopicSpec("evt/update", "edge_to_cloud", 1, False),
}

_SUFFIX_KINDS = {spec.suffix: kind for kind, spec in TOPIC_SPECS.items() if "{name}" not in spec.suffix}

# Kinds this edge sends: stage 2 and 3 of ADR 0033 and the command responses (live video). Acks and updates come later.
SENDABLE_KINDS = ("state", "inventory", "obs", "finding", "evidence", "health", "tel", "cmd_res")


@dataclass(frozen=True)
class ParsedTopic:
    point_id: str
    kind: str
    command: str | None = None


def build_topic(point_id: str, kind: str, name: str | None = None) -> str:
    """Concrete topic of a kind. Raises `ValueError` on an invalid id or name (programming error)."""
    if not is_point_id(point_id):
        raise ValueError("invalid point id")
    spec = TOPIC_SPECS[kind]
    suffix = spec.suffix
    if "{name}" in suffix:
        if name not in ALL_COMMAND_NAMES:
            raise ValueError("command topics need a valid command name")
        suffix = suffix.replace("{name}", name)
    elif name is not None:
        raise ValueError("only command topics take a name")
    return f"{TOPIC_PREFIX}/{point_id}/{suffix}"


def parse_topic(topic: object) -> ParsedTopic | None:
    """Parse a concrete topic. Returns `None` for anything else, wildcards included. Never raises."""
    if not isinstance(topic, str) or len(topic) > MAX_TOPIC_LENGTH:
        return None
    parts = topic.split("/")
    if len(parts) < 4 or parts[0] != "gchub" or parts[1] != f"v{CONTRACT_VERSION}" or not is_point_id(parts[2]):
        return None
    point_id, rest = parts[2], parts[3:]
    if len(rest) == 3 and rest[0] == "cmd":
        if rest[1] not in ALL_COMMAND_NAMES or rest[2] not in ("req", "res"):
            return None
        return ParsedTopic(point_id, "cmd_req" if rest[2] == "req" else "cmd_res", rest[1])
    kind = _SUFFIX_KINDS.get("/".join(rest))
    return None if kind is None else ParsedTopic(point_id, kind)


def edge_source(point_id: str) -> str:
    return f"gchub/edge/{point_id}"


def expected_source(topic: ParsedTopic) -> str:
    """CloudEvents `source` a message on this topic must carry (anti-spoofing check)."""
    if TOPIC_SPECS[topic.kind].direction == "edge_to_cloud":
        return edge_source(topic.point_id)
    return "gchub/cloud"


def edge_subscription_filters(point_id: str) -> list[str]:
    if not is_point_id(point_id):
        raise ValueError("invalid point id")
    kinds = ("cmd_req", "cfg_zones", "cfg_rules", "cfg_release")
    return [f"{TOPIC_PREFIX}/{point_id}/{TOPIC_SPECS[kind].suffix.replace('{name}', '+')}" for kind in kinds]


def edge_may_publish(point_id: str, topic: str) -> bool:
    """ACL rule of the broker: an edge publishes only on its own point, edge to cloud."""
    parsed = parse_topic(topic)
    return parsed is not None and parsed.point_id == point_id and TOPIC_SPECS[parsed.kind].direction == "edge_to_cloud"


def edge_may_subscribe(point_id: str, topic_filter: str) -> bool:
    return is_point_id(point_id) and topic_filter in edge_subscription_filters(point_id)
