"""Disk outbox of the edge (store and forward), port of `apps/simulator/src/edge/outbox.ts`.

Every outgoing event gets its CloudEvents `id` and its per-source `seq` once, at enqueue time, and is written to
disk before any send attempt. A send removes the file after the broker confirmed it. A restart reads the files back
and continues the sequence.

Folder layout: `seq` (last sequence assigned) and `<12-digit seq>.json` (one pending event each). Files are written
under a temporary name, flushed and renamed, so a crash never leaves a half file.
Bound: when the outbox is full, telemetry goes first, then any other class except findings. A finding is never
dropped: the outbox grows past the bound instead and logs a warning.
"""

from __future__ import annotations

import json
import os
import re
import stat
import uuid
from collections import Counter
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from .contract.envelope import UUID
from .log import Logger

OUTBOX_CLASSES = ("finding", "evidence", "health", "telemetry", "state", "inventory", "observations", "response")
SEQ_FILE = "seq"
ITEM_FILE = re.compile(r"\d{12}\.json", re.ASCII)
DEFAULT_MAX_ITEMS = 5000
MAX_ITEM_BYTES = 128 * 1024
MAX_SEQ_BYTES = 32


@dataclass(frozen=True)
class OutboxItem:
    seq: int
    id: str
    cls: str
    topic: str
    qos: int
    retain: bool
    type: str
    # Time the event happened. It never changes, however often the event is sent.
    time: str
    data: Any


def _item_from_json(raw: object) -> OutboxItem:
    if not isinstance(raw, dict) or set(raw) != set(OutboxItem.__dataclass_fields__):
        raise ValueError("unexpected fields")
    seq = raw["seq"]
    if isinstance(seq, bool) or not isinstance(seq, int) or seq < 1:
        raise ValueError("bad seq")
    if not isinstance(raw["id"], str) or UUID.search(raw["id"]) is None:
        raise ValueError("bad id")
    if raw["cls"] not in OUTBOX_CLASSES or raw["qos"] not in (0, 1) or not isinstance(raw["retain"], bool):
        raise ValueError("bad class, qos or retain")
    for key in ("topic", "type", "time"):
        if not isinstance(raw[key], str) or not 1 <= len(raw[key]) <= 128:
            raise ValueError(f"bad {key}")
    return OutboxItem(**raw)


class Outbox:
    def __init__(self, folder: Path, log: Logger, max_items: int = DEFAULT_MAX_ITEMS) -> None:
        self._dir = folder
        self._max = max_items
        self._log = log
        self._items: dict[int, OutboxItem] = {}
        # Class -> pending items. Kept next to `_items`, so `count` needs no walk over a dict that changes.
        self._counts: Counter[str] = Counter()
        self._last_seq = 0
        self.dropped = 0
        self._dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        # Another user must not plant events: the folder must be ours, and only ours.
        status = self._dir.stat()
        if status.st_uid != os.getuid():
            raise PermissionError("outbox folder belongs to another user")
        if stat.S_IMODE(status.st_mode) & 0o077:
            # Other users could write here before this start. `_load` takes only regular files of this user.
            self._log.warn("outbox folder was open to other users: now restricted to the owner")
        # Semgrep false positive: 0o700 on a folder is owner-only (the rule assumes a file and advises 0o644).
        # nosemgrep: python.lang.security.audit.insecure-file-permissions.insecure-file-permissions
        os.chmod(self._dir, 0o700)
        self._load()

    def __len__(self) -> int:
        return len(self._items)

    def count(self, cls: str) -> int:
        """Pending items of one class. One read of a number: safe from a thread other than the one of the agent."""
        return self._counts[cls] if cls in OUTBOX_CLASSES else 0

    @property
    def last_seq(self) -> int:
        return self._last_seq

    def enqueue(
        self, *, cls: str, topic: str, qos: int, retain: bool, type: str, time: str, data: Any
    ) -> tuple[OutboxItem, list[OutboxItem]]:
        """Persist the event and return it with its `id` and `seq`, and the items the bound dropped."""
        if cls not in OUTBOX_CLASSES:
            raise ValueError("unknown outbox class")
        dropped: list[OutboxItem] = []
        while len(self._items) >= self._max:
            victim = self._victim()
            if victim is None:
                self._log.warn("outbox over its bound: only findings are pending", length=len(self._items))
                break
            self._remove(victim.seq)
            self.dropped += 1
            dropped.append(victim)
        seq = self._last_seq + 1
        # The counter reaches the disk first: a crash after this write only leaves a gap, never a repeated seq.
        self._write_atomic(SEQ_FILE, str(seq))
        self._last_seq = seq
        item = OutboxItem(seq, str(uuid.uuid4()), cls, topic, qos, retain, type, time, data)
        self._write_atomic(self._name(seq), json.dumps(asdict(item), ensure_ascii=False, allow_nan=False))
        self._items[seq] = item
        self._counts[cls] += 1
        return item, dropped

    def peek(self) -> OutboxItem | None:
        return self._items[min(self._items)] if self._items else None

    def ack(self, seq: int) -> None:
        self._remove(seq)

    def items(self) -> list[OutboxItem]:
        return [self._items[seq] for seq in sorted(self._items)]

    def _victim(self) -> OutboxItem | None:
        pending = self.items()
        for item in pending:
            if item.cls == "telemetry":
                return item
        for item in pending:
            if item.cls != "finding":
                return item
        return None

    @staticmethod
    def _name(seq: int) -> str:
        return f"{seq:012d}.json"

    def _remove(self, seq: int) -> None:
        item = self._items.pop(seq, None)
        if item is not None:
            self._counts[item.cls] -= 1
            (self._dir / self._name(seq)).unlink(missing_ok=True)

    def _write_atomic(self, name: str, content: str) -> None:
        target = self._dir / name
        temp = self._dir / f"{name}.tmp"
        temp.unlink(missing_ok=True)
        descriptor = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, target)

    def _read_own(self, name: str, limit: int) -> str:
        """Read a file of the folder only if it is a regular file of this user. Never follows a link, never blocks."""
        descriptor = os.open(self._dir / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor, "rb") as handle:
            status = os.fstat(handle.fileno())
            if not stat.S_ISREG(status.st_mode) or status.st_uid != os.getuid():
                raise ValueError("not a regular file of this user")
            raw = handle.read(limit + 1)
        if len(raw) > limit:
            raise ValueError("file too large")
        return raw.decode("utf-8")

    def _load(self) -> None:
        last = 0
        try:
            stored = self._read_own(SEQ_FILE, MAX_SEQ_BYTES).strip()
            if stored.isascii() and stored.isdigit():
                last = int(stored)
        except (OSError, ValueError):
            pass  # First start: no counter yet.
        for path in self._dir.iterdir():
            if path.name.endswith(".tmp"):
                path.unlink(missing_ok=True)
                continue
            if ITEM_FILE.fullmatch(path.name) is None:
                continue
            try:
                item = _item_from_json(json.loads(self._read_own(path.name, MAX_ITEM_BYTES)))
                if self._name(item.seq) != path.name:
                    raise ValueError("seq does not match the file name")
            except (OSError, ValueError, TypeError, RecursionError):
                self._log.warn("corrupt outbox file moved aside", file=path.name)
                path.rename(path.with_name(f"{path.name}.corrupt"))
                continue
            self._items[item.seq] = item
            self._counts[item.cls] += 1
            last = max(last, item.seq)
        self._last_seq = last
