"""Read-only MQTT observer of one point, for `scripts/edge-e2e.sh` (development only, ADR 0033).

It connects to the development broker with the cloud identity (`/pki/cloud`, mounted read-only), subscribes to
`gchub/v2/<point>/#` and writes one JSON line per message to stdout: `{"topic": ..., "payload": <JSON or null>}`.
It never publishes. It stops after OBSERVE_SECONDS, or earlier on SIGTERM. Messages of the contract carry no secret.

Variables: OBSERVE_POINT (P-11), OBSERVE_SECONDS (30 to 3600), OBSERVE_BROKER_HOST (cloud-mqtt), OBSERVE_TLS_DIR
(/pki/cloud).
"""

from __future__ import annotations

import json
import os
import re
import secrets
import signal
import ssl
import sys
import threading
from pathlib import Path

import paho.mqtt.client as mqtt
from paho.mqtt.enums import CallbackAPIVersion

POINT = re.compile(r"P-[0-9]{2}", re.ASCII)
HOST = re.compile(r"[a-z0-9][a-z0-9.-]{0,62}", re.ASCII)


def main() -> int:
    point = os.environ.get("OBSERVE_POINT", "P-11")
    seconds = os.environ.get("OBSERVE_SECONDS", "300")
    host = os.environ.get("OBSERVE_BROKER_HOST", "cloud-mqtt")
    tls_dir = Path(os.environ.get("OBSERVE_TLS_DIR", "/pki/cloud"))
    if POINT.fullmatch(point) is None or HOST.fullmatch(host) is None:
        print("OBSERVE_POINT or OBSERVE_BROKER_HOST is invalid", file=sys.stderr)
        return 2
    if not seconds.isascii() or not seconds.isdigit() or not 30 <= int(seconds) <= 3600:
        print("OBSERVE_SECONDS must be 30 to 3600", file=sys.stderr)
        return 2
    context = ssl.create_default_context(cafile=str(tls_dir / "ca.crt"))
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    context.load_cert_chain(str(tls_dir / "client.crt"), str(tls_dir / "client.key"))
    done = threading.Event()
    lock = threading.Lock()
    # A client id of its own: the app keeps its session with the same identity.
    client = mqtt.Client(
        CallbackAPIVersion.VERSION2, client_id=f"e2e-observer-{secrets.token_hex(4)}", protocol=mqtt.MQTTv5
    )
    client.tls_set_context(context)

    def on_connect(c: mqtt.Client, userdata: object, flags: object, reason: object, props: object) -> None:
        c.subscribe(f"gchub/v2/{point}/#", qos=1)
        print(json.dumps({"observer": "connected"}), file=sys.stderr, flush=True)

    def on_message(c: mqtt.Client, userdata: object, message: mqtt.MQTTMessage) -> None:
        try:
            payload = json.loads(message.payload)
        except ValueError:
            payload = None
        with lock:
            print(json.dumps({"topic": message.topic, "retain": message.retain, "payload": payload}), flush=True)

    client.on_connect = on_connect
    client.on_message = on_message
    signal.signal(signal.SIGTERM, lambda signum, frame: done.set())
    client.connect(host, 8883, keepalive=30)
    client.loop_start()
    done.wait(int(seconds))
    client.disconnect()
    client.loop_stop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
