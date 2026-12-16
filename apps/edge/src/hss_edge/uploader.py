"""Evidence upload to the cloud, port of `apps/simulator/src/edge/uploader.ts`. One persisted job per file.

HTTP contract (cloud side, `apps/web/layers/tower/server/api/edge/v1/evidence/[findingId]/[kind].put.ts`):

    PUT {upload URL}/api/edge/v1/evidence/{findingId}/thumbnail
    Authorization: Bearer <upload token>    Content-Type: image/jpeg
    Content-Length: <bytes>                 X-Content-SHA256: <hex>      X-Point-Id: P-11
    Body: the raw file.

The cloud stores the file only if its size and SHA-256 match the evidence manifest (`evt/evidence`) of the finding.
The manifest travels by MQTT and the file by HTTPS, so the file can arrive first: the cloud answers 404 and the job
retries. 200, 201 and 409 mean stored (409: already complete). 404, 408, 425, 429, 5xx and network errors are retried
with exponential backoff, at most `max_attempts` times. Any other status is final.

Disk bound: the queue holds at most `MAX_JOBS` jobs and `MAX_QUEUE_BYTES` bytes of files. The folder shares the
disk with the outbox, and a cloud that does not answer keeps each job for up to `max_attempts` tries. Over a bound,
`enqueue` refuses the file (returns `None`) and counts it in `refused`: the finding goes without thumbnail. At start,
a file of `files/` without its job (a crash between the 2 writes) and every `.tmp` file are removed.

Security (`AGENTS.md` 5.5 and 5.8): the URL comes from configuration, `https://` only, TLS verified with the
configured CA (or the system store). No redirect is followed: `http.client` never follows one. The token never
reaches a log. The SHA-256 is checked again before each send: the bytes that leave are the bytes of the manifest.
"""

from __future__ import annotations

import hashlib
import http.client
import json
import re
import ssl
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path

from .contract.envelope import UUID, decode_json
from .log import Logger
from .storage import private_dir, read_own, write_atomic

MAX_THUMBNAIL_BYTES = 1_048_576
MAX_JOB_BYTES = 4096
MAX_JOBS = 200
MAX_QUEUE_BYTES = 64 * 1024 * 1024
DONE_STATUSES = (200, 201, 409)
RETRY_STATUSES = (404, 408, 425, 429)
SHA256 = re.compile(r"[a-f0-9]{64}", re.ASCII)
JOB_FILE = re.compile(r"[0-9a-f-]{36}-thumbnail\.json", re.ASCII)

# Sends one PUT: (path, headers, body) -> HTTP status. Raises `OSError` on a network or TLS error.
Sender = Callable[[str, Mapping[str, str], bytes], int]


@dataclass(frozen=True)
class UploadTarget:
    host: str
    port: int
    token: str = field(repr=False)
    ca_file: Path | None = None
    # Folder with `client.crt` and `client.key` of the point (the MQTT identity). The upload gateway of AKS asks for it
    # (ADR 0035). A server that does not ask for a client certificate ignores it.
    client_dir: Path | None = None


def tls_context(ca_file: Path | None, client_dir: Path | None = None) -> ssl.SSLContext:
    """Verifies the certificate chain and the host name. TLS 1.2 at least. Presents the point certificate if given."""
    context = ssl.create_default_context(cafile=None if ca_file is None else str(ca_file))
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    if client_dir is not None:
        context.load_cert_chain(certfile=str(client_dir / "client.crt"), keyfile=str(client_dir / "client.key"))
    return context


def https_sender(target: UploadTarget, timeout_sec: float = 30.0) -> Sender:
    # Built on the first send and kept. The MQTT link loads the same point certificate at start, so a wrong file
    # already stops the agent there. A context that fails to load is built again on the next send.
    contexts: list[ssl.SSLContext] = []

    def send(path: str, headers: Mapping[str, str], body: bytes) -> int:
        if not contexts:
            contexts.append(tls_context(target.ca_file, target.client_dir))
        context = contexts[0]
        connection = http.client.HTTPSConnection(target.host, target.port, timeout=timeout_sec, context=context)
        try:
            connection.request("PUT", path, body=body, headers=dict(headers))
            # Only the status matters. The body is not read: a server that drips it cannot hold the upload thread.
            return connection.getresponse().status
        except http.client.HTTPException as error:
            raise OSError("bad HTTP response") from error
        finally:
            connection.close()

    return send


@dataclass(frozen=True)
class UploadJob:
    finding_id: str
    sha256: str
    size: int
    attempts: int = 0
    next_attempt: float = 0.0


def _job_from_json(raw: object) -> UploadJob:
    if not isinstance(raw, dict) or set(raw) != {"findingId", "sha256", "bytes", "attempts", "nextAttempt"}:
        raise ValueError("unexpected fields")
    finding, digest, size, attempts, nxt = (raw[k] for k in ("findingId", "sha256", "bytes", "attempts", "nextAttempt"))
    if not isinstance(finding, str) or UUID.search(finding) is None:
        raise ValueError("bad finding id")
    if not isinstance(digest, str) or SHA256.fullmatch(digest) is None:
        raise ValueError("bad sha256")
    for number in (size, attempts):
        if isinstance(number, bool) or not isinstance(number, int) or number < 0:
            raise ValueError("bad number")
    if isinstance(nxt, bool) or not isinstance(nxt, (int, float)):
        raise ValueError("bad time")
    if not 1 <= size <= MAX_THUMBNAIL_BYTES:
        raise ValueError("bad size")
    return UploadJob(finding, digest, size, attempts, float(nxt))


class Uploader:
    """Thumbnail jobs in `<folder>/jobs`, files in `<folder>/files`. The jobs survive a restart."""

    def __init__(
        self,
        folder: Path,
        point_id: str,
        token: str,
        sender: Sender,
        log: Logger,
        *,
        clock: Callable[[], float] = time.time,
        max_attempts: int = 10,
        base_delay_sec: float = 2.0,
        max_delay_sec: float = 60.0,
        max_jobs: int = MAX_JOBS,
        max_bytes: int = MAX_QUEUE_BYTES,
    ) -> None:
        self._jobs_dir = private_dir(folder / "jobs")
        self._files_dir = private_dir(folder / "files")
        self._point_id = point_id
        self._token = token
        self._send = sender
        self._log = log
        self._clock = clock
        self._max_attempts = max_attempts
        self._base_delay = base_delay_sec
        self._max_delay = max_delay_sec
        self._max_jobs = max_jobs
        self._max_bytes = max_bytes
        self._jobs: dict[str, UploadJob] = {}
        # Files refused because the queue was full. A count only.
        self.refused = 0
        self._lock = threading.Lock()
        self._run_lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._load()

    @property
    def pending(self) -> int:
        with self._lock:
            return len(self._jobs)

    @property
    def queued_bytes(self) -> int:
        with self._lock:
            return sum(job.size for job in self._jobs.values())

    def queued(self, finding_id: str) -> tuple[str, int] | None:
        """SHA-256 and size of the file of this finding that waits for its upload, or `None`."""
        with self._lock:
            job = self._jobs.get(finding_id)
        return None if job is None else (job.sha256, job.size)

    def enqueue(self, finding_id: str, content: bytes) -> tuple[str, int] | None:
        """Store the file and its job. Returns the SHA-256 and the size of the stored bytes, or `None` when the queue
        is full (the file is not stored)."""
        if UUID.search(finding_id) is None or not 1 <= len(content) <= MAX_THUMBNAIL_BYTES:
            raise ValueError("bad evidence file")
        refused = 0
        with self._lock:
            # A new job of a finding already queued replaces the old one: it takes no new place.
            others = [job for job in self._jobs.values() if job.finding_id != finding_id]
            full = len(others) >= self._max_jobs or sum(j.size for j in others) + len(content) > self._max_bytes
            if full:
                self.refused += 1
                refused = self.refused
        if full:
            self._log.warn("evidence queue full: file refused", findingId=finding_id, refused=refused)
            return None
        digest = hashlib.sha256(content).hexdigest()
        write_atomic(self._file(finding_id), content)
        job = UploadJob(finding_id, digest, len(content))
        self._persist(job)
        with self._lock:
            self._jobs[finding_id] = job
        return digest, len(content)

    def start(self, period_sec: float = 1.0) -> None:
        if self._thread is not None:
            return
        self._stop.clear()

        def loop() -> None:
            while not self._stop.wait(period_sec):
                self.run_due()

        self._thread = threading.Thread(target=loop, name="hss-edge-uploader", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=35)
            self._thread = None

    def run_due(self) -> None:
        """Run every due job, one after the other. Never raises."""
        if not self._run_lock.acquire(blocking=False):
            return
        try:
            with self._lock:
                due = [job for job in self._jobs.values() if job.next_attempt <= self._clock()]
            for job in due:
                if self._stop.is_set():
                    return
                try:
                    self._attempt(job)
                except Exception as error:  # one bad job must not stop the others
                    self._log.error("evidence upload error", findingId=job.finding_id, error=type(error).__name__)
        finally:
            self._run_lock.release()

    def _attempt(self, job: UploadJob) -> None:
        outcome, status = self._send_job(job)
        where = {"findingId": job.finding_id, "kind": "thumbnail"}
        if outcome == "done":
            self._finish(job)
            self._log.info("evidence uploaded", **where)
            return
        if outcome == "failed":
            self._finish(job)
            self._log.error("evidence upload failed for good", status=status, **where)
            return
        attempts = job.attempts + 1
        if attempts >= self._max_attempts:
            self._finish(job)
            self._log.error("evidence upload gave up", attempts=attempts, status=status, **where)
            return
        delay = min(self._max_delay, self._base_delay * 2 ** (attempts - 1))
        nxt = UploadJob(job.finding_id, job.sha256, job.size, attempts, self._clock() + delay)
        self._persist(nxt)
        with self._lock:
            self._jobs[job.finding_id] = nxt
        self._log.warn("evidence upload will retry", attempts=attempts, delaySec=delay, status=status, **where)

    def _send_job(self, job: UploadJob) -> tuple[str, int | None]:
        try:
            content = read_own(self._file(job.finding_id), MAX_THUMBNAIL_BYTES)
        except (OSError, ValueError):
            self._log.warn("evidence file is gone", findingId=job.finding_id)
            return "failed", None
        if len(content) != job.size or hashlib.sha256(content).hexdigest() != job.sha256:
            self._log.error("evidence file changed on disk", findingId=job.finding_id)
            return "failed", None
        headers = {
            "Authorization": f"Bearer {self._token}",
            "Content-Type": "image/jpeg",
            "Content-Length": str(job.size),
            "X-Content-SHA256": job.sha256,
            "X-Point-Id": self._point_id,
        }
        try:
            status = self._send(f"/api/edge/v1/evidence/{job.finding_id}/thumbnail", headers, content)
        except (OSError, ssl.SSLError) as error:
            self._log.warn("evidence upload network error", findingId=job.finding_id, error=type(error).__name__)
            return "retry", None
        if status in DONE_STATUSES:
            return "done", status
        if status in RETRY_STATUSES or status >= 500:
            return "retry", status
        return "failed", status

    def _file(self, finding_id: str) -> Path:
        return self._files_dir / f"{finding_id}.jpg"

    def _job_path(self, finding_id: str) -> Path:
        return self._jobs_dir / f"{finding_id}-thumbnail.json"

    def _persist(self, job: UploadJob) -> None:
        record = {
            "findingId": job.finding_id,
            "sha256": job.sha256,
            "bytes": job.size,
            "attempts": job.attempts,
            "nextAttempt": job.next_attempt,
        }
        write_atomic(self._job_path(job.finding_id), json.dumps(record).encode("utf-8"))

    def _finish(self, job: UploadJob) -> None:
        with self._lock:
            self._jobs.pop(job.finding_id, None)
        self._job_path(job.finding_id).unlink(missing_ok=True)
        self._file(job.finding_id).unlink(missing_ok=True)

    def _load(self) -> None:
        self._load_jobs()
        # A file without its job (a crash between the 2 writes of `enqueue`) and every temporary file go away.
        keep = {self._file(finding_id).name for finding_id in self._jobs}
        for path in self._files_dir.iterdir():
            if path.name not in keep and (path.is_symlink() or path.is_file()):
                path.unlink(missing_ok=True)
                self._log.warn("orphan evidence file removed", file=path.name)

    def _load_jobs(self) -> None:
        for path in self._jobs_dir.iterdir():
            if path.name.endswith(".tmp"):
                path.unlink(missing_ok=True)
                continue
            if JOB_FILE.fullmatch(path.name) is None:
                continue
            try:
                job = _job_from_json(decode_json(read_own(path, MAX_JOB_BYTES)))
                if self._job_path(job.finding_id) != path:
                    raise ValueError("finding id does not match the file name")
            except (OSError, ValueError, RecursionError):
                self._log.warn("corrupt upload job removed", file=path.name)
                path.unlink(missing_ok=True)
                continue
            self._jobs[job.finding_id] = job
