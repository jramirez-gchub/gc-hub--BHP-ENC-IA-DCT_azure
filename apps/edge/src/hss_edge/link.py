"""MQTT connection of the edge, port of `apps/simulator/src/edge/link.ts`.

MQTT 5, mutual TLS with TLS 1.3 minimum and hostname verification, persistent session (`clean_start` false,
session expiry 3600 s), keepalive 10 s, retained Will with QoS 1, reconnect backoff from 1 s to 30 s.
The edge opens the connection. The cloud never connects to the edge.

`Link` is the small surface the agent uses, so the tests inject a fake and need no broker.
"""

from __future__ import annotations

import ssl
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import paho.mqtt.client as mqtt
from paho.mqtt.enums import CallbackAPIVersion
from paho.mqtt.packettypes import PacketTypes
from paho.mqtt.properties import Properties

from .log import Logger

KEEPALIVE_SEC = 10
SESSION_EXPIRY_SEC = 3600
MIN_BACKOFF_SEC = 1
MAX_BACKOFF_SEC = 30
PUBLISH_TIMEOUT_SEC = 10.0
LATENCY_MAX_AGE_SEC = 60.0


class LinkError(RuntimeError):
    """A publish failed: not connected, refused or not confirmed in time."""


class Link(Protocol):
    @property
    def connected(self) -> bool: ...

    def on_connect(self, handler: Callable[[], None]) -> None:
        """`handler` runs after every (re)connect, on the network thread. Keep it short."""

    def publish(self, topic: str, payload: bytes, qos: int, retain: bool) -> None:
        """Return when the broker confirmed the message (PUBACK for QoS 1). Raise `LinkError` otherwise."""

    def latency_ms(self) -> float | None:
        """Last PUBACK round trip in ms, or `None` when it is older than 60 s."""

    def start(self) -> None: ...

    def stop(self) -> None:
        """Clean disconnect: the broker does not publish the Will."""


@dataclass(frozen=True)
class Will:
    topic: str
    payload: bytes


def tls_context(tls_dir: Path) -> ssl.SSLContext:
    """Client context: verifies the broker with `ca.crt`, presents `client.crt` and `client.key`, TLS 1.3 only."""
    context = ssl.create_default_context(ssl.Purpose.SERVER_AUTH, cafile=str(tls_dir / "ca.crt"))
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    context.check_hostname = True
    context.verify_mode = ssl.CERT_REQUIRED
    context.load_cert_chain(certfile=str(tls_dir / "client.crt"), keyfile=str(tls_dir / "client.key"))
    return context


class MqttLink:
    def __init__(
        self,
        *,
        host: str,
        port: int,
        client_id: str,
        tls_dir: Path,
        will: Will,
        log: Logger,
        now: Callable[[], float] = time.monotonic,
    ) -> None:
        self._host = host
        self._port = port
        self._log = log
        self._now = now
        self._handlers: list[Callable[[], None]] = []
        self._latency: tuple[float, float] | None = None
        self._lock = threading.Lock()
        self._client = mqtt.Client(
            callback_api_version=CallbackAPIVersion.VERSION2,
            client_id=client_id,
            protocol=mqtt.MQTTv5,
        )
        # A file error names the path, never the content of the key.
        self._client.tls_set_context(tls_context(tls_dir))
        self._client.will_set(will.topic, will.payload, qos=1, retain=True)
        self._client.reconnect_delay_set(min_delay=MIN_BACKOFF_SEC, max_delay=MAX_BACKOFF_SEC)
        self._client.on_connect = self._handle_connect
        self._client.on_disconnect = self._handle_disconnect
        self._client.on_connect_fail = self._handle_connect_fail
        self._command_filter: str | None = None
        self._command_handler: Callable[[str, bytes, object], None] | None = None

    @property
    def connected(self) -> bool:
        return bool(self._client.is_connected())

    def on_connect(self, handler: Callable[[], None]) -> None:
        self._handlers.append(handler)

    def subscribe_commands(self, topic_filter: str, handler: Callable[[str, bytes, object], None]) -> None:
        """Subscribe to the command requests of the point on every connect. `handler(topic, payload, jws)` runs on
        the network thread: it must only queue the message. `jws` is the user property `jws`, or `None`."""
        self._command_filter = topic_filter
        self._command_handler = handler
        self._client.message_callback_add(topic_filter, self._handle_command)

    def start(self) -> None:
        properties = Properties(PacketTypes.CONNECT)  # type: ignore[no-untyped-call]
        properties.SessionExpiryInterval = SESSION_EXPIRY_SEC
        self._client.connect_async(
            self._host, self._port, keepalive=KEEPALIVE_SEC, clean_start=False, properties=properties
        )
        self._client.loop_start()

    def stop(self) -> None:
        self._client.disconnect()
        self._client.loop_stop()

    def publish(self, topic: str, payload: bytes, qos: int, retain: bool) -> None:
        if not self.connected:
            raise LinkError("not connected")
        started = self._now()
        info = self._client.publish(topic, payload, qos=qos, retain=retain)
        try:
            info.wait_for_publish(PUBLISH_TIMEOUT_SEC)
        except (ValueError, RuntimeError) as error:
            raise LinkError("publish refused") from error
        if not info.is_published():
            raise LinkError("publish not confirmed in time")
        if qos == 1:
            with self._lock:
                self._latency = ((self._now() - started) * 1000, self._now())

    def latency_ms(self) -> float | None:
        with self._lock:
            if self._latency is None or self._now() - self._latency[1] > LATENCY_MAX_AGE_SEC:
                return None
            return self._latency[0]

    def _handle_connect(self, client: Any, userdata: Any, flags: Any, reason: Any, properties: Any) -> None:
        if reason.is_failure:
            self._log.warn("mqtt connect refused", reason=str(reason))
            return
        self._log.info("mqtt connected", host=self._host, port=self._port)
        if self._command_filter is not None:
            self._client.subscribe(self._command_filter, qos=1)
        for handler in self._handlers:
            handler()

    def _handle_disconnect(self, client: Any, userdata: Any, flags: Any, reason: Any, properties: Any) -> None:
        self._log.warn("mqtt disconnected", reason=str(reason))

    def _handle_connect_fail(self, client: Any, userdata: Any) -> None:
        # The TLS or network error names no secret. Paho retries with the backoff.
        self._log.warn("mqtt connect failed", host=self._host, port=self._port)

    def _handle_command(self, client: Any, userdata: Any, message: Any) -> None:
        handler = self._command_handler
        if handler is None:
            return
        jws: object = None
        properties = getattr(message, "properties", None)
        for key, value in getattr(properties, "UserProperty", None) or []:
            if key == "jws":
                jws = value
                break
        handler(str(message.topic), bytes(message.payload), jws)
