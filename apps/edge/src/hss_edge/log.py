"""Structured logs: one JSON object per line on stderr.

Never log a payload, a certificate, a key or a token. Fields are short values: ids, counts, codes, paths of issues.
"""

from __future__ import annotations

import json
import sys
import threading
from typing import TextIO

from .contract.envelope import iso_now

Field = str | int | float | bool | None
MAX_FIELD_CHARS = 300


class Logger:
    def __init__(self, stream: TextIO | None = None, service: str = "hss-edge") -> None:
        self._stream = stream if stream is not None else sys.stderr
        self._service = service
        self._lock = threading.Lock()

    def _write(self, level: str, message: str, fields: dict[str, Field]) -> None:
        record: dict[str, Field] = {"time": iso_now(), "level": level, "service": self._service, "msg": message}
        for key, value in fields.items():
            record[key] = value[:MAX_FIELD_CHARS] if isinstance(value, str) else value
        line = json.dumps(record, ensure_ascii=False, separators=(",", ":"), default=str)
        with self._lock:
            self._stream.write(line + "\n")
            self._stream.flush()

    def debug(self, message: str, **fields: Field) -> None:
        self._write("debug", message, fields)

    def info(self, message: str, **fields: Field) -> None:
        self._write("info", message, fields)

    def warn(self, message: str, **fields: Field) -> None:
        self._write("warn", message, fields)

    def error(self, message: str, **fields: Field) -> None:
        self._write("error", message, fields)
