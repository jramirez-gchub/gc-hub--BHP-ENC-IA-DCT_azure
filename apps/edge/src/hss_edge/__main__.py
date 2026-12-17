"""Entry point: `python -m hss_edge`. SIGTERM and SIGINT stop the edge cleanly."""

from __future__ import annotations

import signal
import ssl
import sys
import threading
import time
from types import FrameType

from .agent import Agent
from .commands import Commands, CommandVerifier, EvidenceHandler
from .config import API_LOOPBACK, Config, ConfigError, load_config
from .contract import build_topic, encode_event, make_will_event
from .contract.envelope import iso_now
from .contract.topics import TOPIC_PREFIX
from .evidence_fetch import EvidenceFetch
from .link import MqttLink, Will
from .live import LiveConfig, LiveSessions
from .log import Logger
from .mlac import MlacCommands
from .outbox import Outbox
from .ptz import PtzCommands
from .snapshots import Snapshots
from .sources import Source, create_source
from .sources.camera_lab import BenchClient, CameraLabSource
from .uploader import UploadTarget, https_sender

EXIT_CONFIG = 2


def build_commands(
    config: Config, link: MqttLink, source: Source, log: Logger
) -> tuple[Commands | None, LiveSessions | None]:
    """Commands from the cloud: live video, snapshots, evidence, PTZ (camera-lab). Raises on a bad signing key."""
    commands = None
    live = None
    snapshots = None
    mlac = None
    ptz: PtzCommands | None = None
    evidence: EvidenceHandler | None = None
    verifier: CommandVerifier | None = None
    signing_key = config.live.signing_key if config.live is not None else config.tls_dir / "cmd-signing.pub"
    wants_commands = config.camera_lab is not None and (config.live is not None or config.upload is not None)
    if wants_commands and config.camera_lab is not None and signing_key.is_file():
        try:
            verifier = CommandVerifier.from_pem_file(signing_key)
        except (OSError, ValueError) as error:
            log.error("command signing key cannot be loaded", error=type(error).__name__)
            raise
        if config.upload is not None:
            target = UploadTarget(
                config.upload.host, config.upload.port, config.upload.token, config.upload.ca_file, config.tls_dir
            )
            snapshots = Snapshots(
                point_id=config.point_id,
                inventory=config.inventory,
                bench=BenchClient(config.camera_lab.port),
                sender=https_sender(target),
                token=config.upload.token,
                log=log,
                now_iso=iso_now,
            )
            log.info("snapshots enabled")
            # The same upload queue as the live evidence: one queue, one bound (AGENTS.md 4.19).
            if isinstance(source, CameraLabSource) and source.uploader is not None:
                evidence = EvidenceFetch(photos=source, queue=source.uploader, log=log)
                log.info("evidence on demand enabled")
    if verifier is not None and config.camera_lab is not None:
        ptz = PtzCommands(inventory=config.inventory, bench=BenchClient(config.camera_lab.port), log=log)
        mlac = MlacCommands(inventory=config.inventory, bench=BenchClient(config.camera_lab.port), log=log)
        log.info("ptz control enabled")
    if verifier is not None and config.camera_lab is not None and config.live is not None:
        live = LiveSessions(
            point_id=config.point_id,
            config=LiveConfig(config.live.host, config.live.port, config.live.ffmpeg, config.camera_lab.port),
            inventory=config.inventory,
            source=source,
            log=log,
            now_ms=lambda: int(time.time() * 1000),
        )
        log.info("live video enabled", relayHost=config.live.host, relayPort=config.live.port)
    if verifier is not None and (snapshots is not None or live is not None or evidence is not None or ptz is not None):
        commands = Commands(
            point_id=config.point_id,
            verifier=verifier,
            live=live,
            snapshots=snapshots,
            evidence=evidence,
            ptz=ptz,
            mlac=mlac,
            log=log,
            now_ms=lambda: int(time.time() * 1000),
            now_iso=iso_now,
        )
        link.subscribe_commands(f"{TOPIC_PREFIX}/{config.point_id}/cmd/+/req", commands.offer)
    return commands, live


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
    try:
        commands, live = build_commands(config, link, source, log)
    except (OSError, ValueError):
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
        commands=commands,
        live=live,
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
