"""Entry point: `python -m hss_edge`. SIGTERM and SIGINT stop the edge cleanly."""

from __future__ import annotations

import signal
import ssl
import sys
import threading
from types import FrameType

from .agent import Agent
from .config import API_LOOPBACK, ConfigError, load_config
from .contract import build_topic, encode_event, make_will_event
from .link import MqttLink, Will
from .log import Logger
from .outbox import Outbox
from .sources import create_source

EXIT_CONFIG = 2


def main() -> int:
    log = Logger()
    try:
        config = load_config()
    except ConfigError as error:
        log.error("invalid configuration", error=str(error))
        return EXIT_CONFIG
    try:
        will = Will(build_topic(config.point_id, "state"), encode_event(make_will_event(config.point_id)))
        link = MqttLink(
            host=config.mqtt_host,
            port=config.mqtt_port,
            client_id=config.point_id,
            tls_dir=config.tls_dir,
            will=will,
            log=log,
        )
    except (OSError, ssl.SSLError) as error:
        # The message names the failing file or TLS step, never key material.
        log.error("TLS files cannot be loaded", error=type(error).__name__)
        return EXIT_CONFIG
    try:
        outbox = Outbox(config.outbox_dir, log)
    except OSError as error:
        log.error("outbox folder cannot be used", error=str(error))
        return EXIT_CONFIG
    if config.source == "fake":
        log.warn("source `fake`: test double without cameras, it never sends a finding. Development only")
    if config.source in ("camera-lab", "api") and config.upload is None:
        log.warn(f"source `{config.source}` without HSS_EDGE_UPLOAD_URL: findings go without evidence")
    if config.api is not None and config.api.host != API_LOOPBACK:
        log.warn("HSS_EDGE_API_LISTEN: the input API listens on every interface, without TLS. Development only")
    try:
        # The outbox never drops a finding: the source `api` refuses new events while too many findings wait.
        # Telemetry and the other classes do not count: the outbox drops them when it is full.
        source = create_source(config, log, backlog=lambda: outbox.count("finding"))
    except (OSError, ssl.SSLError) as error:
        # A data folder of another user, a CA file that does not load, or the port of the input API in use. Never
        # the file content.
        log.error("source cannot be created", error=type(error).__name__)
        return EXIT_CONFIG
    agent = Agent(
        point_id=config.point_id,
        inventory=config.inventory,
        heartbeat_sec=config.heartbeat_sec,
        link=link,
        source=source,
        outbox=outbox,
        log=log,
        storage_dir=config.data_dir,
    )
    stop = threading.Event()

    def request_stop(signum: int, frame: FrameType | None) -> None:
        log.info("stop requested", signal=signal.Signals(signum).name)
        stop.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    agent.run(stop)
    return 0


if __name__ == "__main__":
    sys.exit(main())
