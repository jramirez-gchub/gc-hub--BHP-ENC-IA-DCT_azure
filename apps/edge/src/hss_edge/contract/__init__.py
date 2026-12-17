"""Python side of the I2 edge contract (`packages/edge-contract`, version 2, revision 2.1)."""

from .envelope import MAX_MESSAGE_BYTES, MESSAGE_TYPES, encode_event, iso_now, make_event, make_will_event
from .topics import TOPIC_SPECS, build_topic, edge_source, parse_topic
from .validate import ContractError, data_check, event_issues, require_valid

CONTRACT_REVISION = "2.2"

__all__ = [
    "CONTRACT_REVISION",
    "MAX_MESSAGE_BYTES",
    "MESSAGE_TYPES",
    "TOPIC_SPECS",
    "ContractError",
    "build_topic",
    "data_check",
    "edge_source",
    "encode_event",
    "event_issues",
    "iso_now",
    "make_event",
    "make_will_event",
    "parse_topic",
    "require_valid",
]
