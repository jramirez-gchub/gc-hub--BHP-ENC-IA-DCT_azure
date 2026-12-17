"""Commands from the cloud, port of `apps/simulator/src/edge/commands.ts` and `packages/edge-contract/src/sign.ts`.

The edge checks every request before it acts: topic of its own point, strict envelope with source `gchub/cloud`,
`data` schema, detached JWS (EdDSA / Ed25519) over the canonical JSON of the event, freshness and replay.

- A request with an invalid topic, envelope or schema is ignored: without a valid envelope there is no request id
  to answer (same rule as the simulated edge).
- Every request with a valid envelope gets exactly one response, `ok`, `rejected` or `failed`.
- This edge implements `live.start`, `live.stop` (live video, ADR 0019), `snapshot` (DIF-02), `evidence.fetch`
  (evidence on demand, ADR 0020), `ptz` (manual control of the PTZ camera, `ptz.py`) and `mlac` (calibration,
  `mlac.py`). Every other command gets `rejected` / `unsupported`.

The MQTT thread only queues the raw message. The agent handles the queue in its own loop, so a slow command never
blocks the network thread. Never log the payload: `live.start` carries the one-time publish token.
"""

from __future__ import annotations

import base64
import json
import math
import queue
import re
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from pathlib import Path
from typing import Any, Protocol

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

from .contract.envelope import MAX_MESSAGE_BYTES, command_type, decode_json, envelope_issues, iso_to_epoch_ms
from .contract.schema import command_issues
from .contract.topics import parse_topic
from .log import Logger

JWS_USER_PROPERTY = "jws"
JWS_HEADER = {"alg": "EdDSA", "typ": "gchub-cmd+jws"}
MAX_COMMAND_TTL_SEC = 300
DEFAULT_MAX_SKEW_SEC = 30
MAX_JWS_LENGTH = 512
MAX_QUEUED_COMMANDS = 32
# Time `process` spends on commands in one tick of the agent. The rest waits for the next tick: a queue full of slow
# commands never holds the heartbeat or the events.
PROCESS_BUDGET_SEC = 2.0
DEFAULT_REPLAY_ENTRIES = 10_000
LIVE_PATH = re.compile(r"live/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.ASCII)


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    if re.fullmatch(r"[A-Za-z0-9_-]*", text, re.ASCII) is None:
        raise ValueError("not base64url")
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


HEADER_B64 = _b64url(json.dumps(JWS_HEADER, separators=(",", ":")).encode("ascii"))


def _number(value: float) -> str:
    """A number as JavaScript `JSON.stringify` writes it."""
    if isinstance(value, bool):
        raise TypeError("bool is not a number")
    if isinstance(value, int):
        return str(value)
    if not math.isfinite(value):
        raise TypeError("non-finite number")
    if value.is_integer() and abs(value) < 1e21:
        return str(int(value))
    text = repr(value)
    # JavaScript writes 0.00001, Python writes 1e-05: from 1e-6 up, JavaScript uses no exponent (`x` of `ptz aim`).
    if "e-" in text and abs(value) >= 1e-6:
        return format(Decimal(text), "f")
    # Python writes 1e-07 and 1e+21. JavaScript writes 1e-7 and 1e+21.
    if "e" in text:
        mantissa, exponent = text.split("e")
        sign = "-" if exponent.startswith("-") else "+"
        text = f"{mantissa}e{sign}{exponent.lstrip('+-').lstrip('0') or '0'}"
    return text


def canonical_json(value: object) -> str:
    """JSON with sorted keys and no spaces (`canonicalJson` of the contract). Same value, same bytes."""
    if value is None or isinstance(value, (bool, str)):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, (int, float)):
        return _number(value)
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(item) for item in value) + "]"
    if isinstance(value, dict):
        # JavaScript sorts by UTF-16 code units. Contract keys are ASCII, where both orders agree.
        keys = sorted(value, key=lambda key: key.encode("utf-16-be"))
        return (
            "{" + ",".join(f"{json.dumps(key, ensure_ascii=False)}:{canonical_json(value[key])}" for key in keys) + "}"
        )
    raise TypeError("unsupported value in canonical JSON")


def signing_input(event: object) -> bytes:
    payload = _b64url(canonical_json(event).encode("utf-8"))
    return f"{HEADER_B64}.{payload}".encode("ascii")


class ReplayGuard:
    """Remembers each `jti` until its expiry. Bounded: when full it fails closed (`full`)."""

    def __init__(self, max_entries: int = DEFAULT_REPLAY_ENTRIES) -> None:
        self._entries: dict[str, int] = {}
        self._max = max_entries

    def check(self, jti: str, remember_until_ms: int, now_ms: int) -> str:
        for key in [key for key, until in self._entries.items() if until < now_ms]:
            del self._entries[key]
        if jti in self._entries:
            return "replayed"
        if len(self._entries) >= self._max:
            return "full"
        self._entries[jti] = remember_until_ms
        return "new"


class CommandVerifier:
    """Signature, freshness and replay of a command request (`verifyCommand` of the contract)."""

    def __init__(self, public_key: Ed25519PublicKey, *, max_skew_sec: int = DEFAULT_MAX_SKEW_SEC) -> None:
        self._key = public_key
        self._skew_ms = max_skew_sec * 1000
        self._replay = ReplayGuard()

    @classmethod
    def from_pem_file(cls, path: Path) -> CommandVerifier:
        key = load_pem_public_key(path.read_bytes())
        if not isinstance(key, Ed25519PublicKey):
            raise ValueError("the command signing key is not Ed25519")
        return cls(key)

    def verify(self, event: Mapping[str, Any], jws: object, now_ms: int) -> str | None:  # noqa: PLR0911
        """`None` when the command is valid, else the reason (`malformed`, `bad_signature`, `expired`, ...)."""
        try:
            if not isinstance(jws, str) or len(jws) > MAX_JWS_LENGTH:
                return "malformed"
            parts = jws.split(".")
            if len(parts) != 3 or parts[0] != HEADER_B64 or parts[1] != "":
                return "malformed"
            signature = _b64url_decode(parts[2])
            if len(signature) != 64:
                return "malformed"
            try:
                self._key.verify(signature, signing_input(event))
            except InvalidSignature:
                return "bad_signature"
            issued_ms = iso_to_epoch_ms(event["time"])
            expires_ms = iso_to_epoch_ms(event["data"]["expiresAt"])
        except (ValueError, TypeError, KeyError):
            return "malformed"
        if issued_ms > now_ms + self._skew_ms:
            return "future_dated"
        if expires_ms - issued_ms > MAX_COMMAND_TTL_SEC * 1000:
            return "ttl_too_long"
        if expires_ms < now_ms:
            return "expired"
        outcome = self._replay.check(event["data"]["jti"], expires_ms + self._skew_ms, now_ms)
        if outcome != "new":
            return "replay_guard_full" if outcome == "full" else "replayed"
        return None


def error_code_for(reason: str) -> str:
    """`commandErrorFor` of the contract."""
    return {"expired": "expired", "replayed": "replayed", "replay_guard_full": "busy"}.get(reason, "bad_signature")


@dataclass(frozen=True)
class Outcome:
    status: str  # ok, rejected or failed
    error_code: str | None = None
    result: Mapping[str, Any] | None = None
    # Work that must start only after the response is published (the snapshot upload: the cloud learns the hash and
    # the size from the response and refuses an earlier PUT). It runs once, also when the publish failed.
    after: Callable[[], None] | None = field(default=None, compare=False)

    @staticmethod
    def ok(result: Mapping[str, Any]) -> Outcome:
        return Outcome("ok", None, result)

    @staticmethod
    def rejected(code: str) -> Outcome:
        return Outcome("rejected", code, None)

    @staticmethod
    def failed(code: str) -> Outcome:
        return Outcome("failed", code, None)


class SnapshotHandler(Protocol):
    def take(self, request: Mapping[str, Any], request_id: str) -> Outcome: ...


class EvidenceHandler(Protocol):
    def fetch(self, request: Mapping[str, Any], request_id: str) -> Outcome: ...


class PtzHandler(Protocol):
    def control(self, request: Mapping[str, Any]) -> Outcome: ...


class MlacHandler(Protocol):
    def control(self, request: Mapping[str, Any]) -> Outcome: ...


class LiveHandler(Protocol):
    def start(self, request: Mapping[str, Any]) -> Outcome: ...

    def stop(self, request: Mapping[str, Any]) -> Outcome: ...


@dataclass(frozen=True)
class RawCommand:
    topic: str
    payload: bytes
    jws: object


@dataclass(frozen=True)
class Response:
    """One response to publish: command name and the `data` of the response event."""

    name: str
    data: Mapping[str, Any]
    after: Callable[[], None] | None = None


class Commands:
    """Queue of raw requests from the MQTT thread, checked and handled on the agent thread."""

    def __init__(
        self,
        *,
        point_id: str,
        verifier: CommandVerifier,
        live: LiveHandler | None,
        log: Logger,
        snapshots: SnapshotHandler | None = None,
        evidence: EvidenceHandler | None = None,
        ptz: PtzHandler | None = None,
        mlac: MlacHandler | None = None,
        now_ms: Callable[[], int],
        now_iso: Callable[[], str],
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._point_id = point_id
        self._verifier = verifier
        self._live = live
        self._snapshots = snapshots
        self._evidence = evidence
        self._ptz = ptz
        self._mlac = mlac
        self._log = log
        self._now_ms = now_ms
        self._now_iso = now_iso
        self._monotonic = monotonic
        self._queue: queue.Queue[RawCommand] = queue.Queue(MAX_QUEUED_COMMANDS)

    def offer(self, topic: str, payload: bytes, jws: object) -> None:
        """Called on the MQTT thread. Never blocks: a full queue drops the request (the cloud times out)."""
        try:
            self._queue.put_nowait(RawCommand(topic, bytes(payload[: MAX_MESSAGE_BYTES + 1]), jws))
        except queue.Full:
            self._log.warn("command queue full: request dropped")

    def process(self) -> list[Response]:
        """Handles queued requests until the queue is empty or the budget of this tick is spent (at least one)."""
        responses: list[Response] = []
        end = self._monotonic() + PROCESS_BUDGET_SEC
        while True:
            try:
                raw = self._queue.get_nowait()
            except queue.Empty:
                return responses
            response = self._handle(raw)
            if response is not None:
                responses.append(response)
            if self._monotonic() >= end:
                return responses

    def _handle(self, raw: RawCommand) -> Response | None:  # noqa: PLR0911 - one return per check, in order
        parsed = parse_topic(raw.topic)
        if parsed is None or parsed.kind != "cmd_req" or parsed.point_id != self._point_id or parsed.command is None:
            self._log.warn("command ignored: topic")
            return None
        name = parsed.command
        if len(raw.payload) > MAX_MESSAGE_BYTES:
            self._log.warn("command ignored: too large", command=name)
            return None
        try:
            event = decode_json(raw.payload)
        except ValueError:
            self._log.warn("command ignored: invalid JSON", command=name)
            return None
        issues = envelope_issues(event, command_type(name, "req"))
        if issues or not isinstance(event, dict) or event["source"] != "gchub/cloud":
            self._log.warn("command ignored: envelope", command=name)
            return None
        if command_issues("commands", name, event["data"]):
            self._log.warn("command ignored: schema", command=name)
            return None
        request_id: str = event["id"]
        reason = self._verifier.verify(event, raw.jws, self._now_ms())
        if reason is not None:
            self._log.warn("command refused", command=name, requestId=request_id, reason=reason)
            return self._respond(name, request_id, Outcome.rejected(error_code_for(reason)))
        data: Mapping[str, Any] = event["data"]
        outcome = self._dispatch(name, data, request_id)
        self._log.info(
            "command handled",
            command=name,
            requestId=request_id,
            status=outcome.status,
            errorCode=outcome.error_code,
            sub=data["issuedBy"]["sub"],
        )
        return self._respond(name, request_id, outcome)

    def _dispatch(self, name: str, data: Mapping[str, Any], request_id: str) -> Outcome:  # noqa: PLR0911 - per command
        try:
            if name == "snapshot":
                return (
                    Outcome.rejected("unsupported")
                    if self._snapshots is None
                    else self._snapshots.take(data, request_id)
                )
            if name == "evidence.fetch":
                return (
                    Outcome.rejected("unsupported")
                    if self._evidence is None
                    else self._evidence.fetch(data, request_id)
                )
            if name == "ptz":
                return Outcome.rejected("unsupported") if self._ptz is None else self._ptz.control(data)
            if name == "mlac":
                return Outcome.rejected("unsupported") if self._mlac is None else self._mlac.control(data)
            if self._live is None or name not in ("live.start", "live.stop"):
                return Outcome.rejected("unsupported")
            if name == "live.start":
                # The schema has no cross-field rule: the path must be live/<sessionId> (`superRefine`).
                if (
                    data["publishPath"] != f"live/{data['sessionId']}"
                    or LIVE_PATH.fullmatch(data["publishPath"]) is None
                ):
                    return Outcome.rejected("bad_signature")
                return self._live.start(data)
            return self._live.stop(data)
        except Exception as error:  # a broken handler answers `failed`, it never stops the agent
            self._log.error("command handler failed", command=name, error=type(error).__name__)
            return Outcome.failed("internal")

    def _respond(self, name: str, request_id: str, outcome: Outcome) -> Response:
        return Response(
            name,
            {
                "requestId": request_id,
                "status": outcome.status,
                "errorCode": outcome.error_code,
                "completedAt": self._now_iso(),
                "result": None if outcome.status != "ok" else dict(outcome.result or {}),
            },
            outcome.after if outcome.status == "ok" else None,
        )
