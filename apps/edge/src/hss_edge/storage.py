"""Private files of the edge in its data folder: atomic writes and reads that never follow a link.

Same rules as the outbox (`outbox.py`): the folder belongs to the process user and has mode 0700, a file is written
under a temporary name, flushed and renamed, and a read takes only a regular file of the process user.
"""

from __future__ import annotations

import os
import stat
from pathlib import Path


def private_dir(folder: Path) -> Path:
    """Create the folder (mode 0700) if needed. Raises `PermissionError` if another user owns it."""
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    if folder.stat().st_uid != os.getuid():
        raise PermissionError("data folder belongs to another user")
    # nosemgrep: python.lang.security.audit.insecure-file-permissions.insecure-file-permissions
    os.chmod(folder, 0o700)
    return folder


def write_atomic(path: Path, content: bytes) -> None:
    temp = path.with_name(f"{path.name}.tmp")
    temp.unlink(missing_ok=True)
    descriptor = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "wb") as handle:
        handle.write(content)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temp, path)


def read_own(path: Path, limit: int) -> bytes:
    """Read a regular file of this user, at most `limit` bytes. Never follows a link, never blocks."""
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as handle:
        status = os.fstat(handle.fileno())
        if not stat.S_ISREG(status.st_mode) or status.st_uid != os.getuid():
            raise ValueError("not a regular file of this user")
        raw = handle.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("file too large")
    return raw
