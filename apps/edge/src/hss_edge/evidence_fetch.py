"""Evidence on demand, command `evidence.fetch` (contract v0.2, ADR 0020). Cloud side: `evidence-fetch.ts`.

A finding of the history has no file in the cloud. When a user opens its image, the cloud sends the signed command with
the `findingId` and the `kind`. The edge answers with the SHA-256, the size and the frame of the file (the response is
the manifest of the upload), and then uploads the file with the same endpoint as the live evidence:

    PUT {upload URL}/api/edge/v1/evidence/{findingId}/thumbnail     (`Uploader.enqueue`)

Privacy: a photo leaves the edge only if it was proven anonymized (drawings off) when its finding was sent. The
source keeps the SHA-256 and the size of each of those photos (`CameraLabSource.cleared_photo`). The bench is read
again and the photo is used only if it is byte for byte the cleared one. A finding whose photo was withheld has no
entry: `not_found`.

- `clip`: this edge has no clips: `rejected` / `unsupported`.
- Not cleared, photo gone or changed, or not a JPEG with a readable frame: `rejected` / `not_found`.
- Bench unreachable, timeout or error reply: `failed` / `camera_offline` (the cloud may ask again).
- `ok`: `{kind, sha256, bytes, frame}`. No `boxes`: the finding already carries them. The upload is queued in `after`,
  which the agent runs once the response is published (the cloud refuses a file it has no manifest for).

Never log the file: a log line names the finding and the outcome only.
"""

from __future__ import annotations

import hashlib
from collections.abc import Mapping
from typing import Any, Protocol

from .commands import Outcome
from .log import Logger
from .sources.camera_lab import MAX_FRAME_SIDE, BenchError

# Segments read before the frame header. A real header has a dozen (APPn, DQT, DHT, ...): more is not a camera JPEG.
MAX_JPEG_SEGMENTS = 256
# SOF0 baseline, SOF1 extended sequential, SOF2 progressive: Huffman coded, the 3 kinds a bench or a browser produces.
SOF_MARKERS = (0xC0, 0xC1, 0xC2)
SOF_PRECISIONS = (8, 12)
SOF_COMPONENTS = (1, 3, 4)
# Markers without a length: TEM (0x01), RST0..RST7 (0xD0..0xD7) and SOI (0xD8).
BARE_MARKERS = (0x01, *range(0xD0, 0xD9))
EOI = 0xD9
SOS = 0xDA


def jpeg_frame(data: bytes) -> tuple[int, int] | None:  # noqa: PLR0911 - one return per malformed case
    """`(width, height)` from the first SOF0, SOF1 or SOF2 marker of a JPEG, or `None` when the bytes are not a JPEG
    with a valid frame header before its first scan. Reads only the segment headers, at most `MAX_JPEG_SEGMENTS`, and
    never beyond `data`. A side is 1..`MAX_FRAME_SIDE` (the limit of the contract)."""
    end = len(data)
    if not data.startswith(b"\xff\xd8"):
        return None
    pos = 2
    for _ in range(MAX_JPEG_SEGMENTS):
        if pos >= end or data[pos] != 0xFF:
            return None
        while pos < end and data[pos] == 0xFF:  # fill bytes before a marker
            pos += 1
        if pos >= end:
            return None
        marker = data[pos]
        pos += 1
        if marker in BARE_MARKERS:
            continue
        if marker in (0x00, EOI, SOS) or pos + 2 > end:
            return None  # no frame header before the scan, or a stuffed zero where a marker must be
        length = int.from_bytes(data[pos : pos + 2], "big")
        if length < 2 or pos + length > end:
            return None
        if marker in SOF_MARKERS:
            return _frame_header(data[pos + 2 : pos + length])
        pos += length
    return None


def _frame_header(body: bytes) -> tuple[int, int] | None:
    """The body of a SOF segment: precision, height, width, component count and 3 bytes per component."""
    if len(body) < 6:
        return None
    precision, height, width, components = (
        body[0],
        int.from_bytes(body[1:3], "big"),
        int.from_bytes(body[3:5], "big"),
        body[5],
    )
    if (
        precision not in SOF_PRECISIONS
        or components not in SOF_COMPONENTS
        or len(body) != 6 + 3 * components
        or not 1 <= width <= MAX_FRAME_SIDE
        or not 1 <= height <= MAX_FRAME_SIDE  # height 0 means "set by a DNL marker later": not supported
    ):
        return None
    return width, height


class ClearedPhotos(Protocol):
    def cleared_photo(self, fid: str) -> bytes | None: ...


class EvidenceQueue(Protocol):
    def enqueue(self, finding_id: str, content: bytes) -> tuple[str, int] | None: ...


class EvidenceFetch:
    def __init__(self, *, photos: ClearedPhotos, queue: EvidenceQueue, log: Logger) -> None:
        self._photos = photos
        self._queue = queue
        self._log = log

    def fetch(self, request: Mapping[str, Any], request_id: str) -> Outcome:
        finding_id: str = request["findingId"]
        if request["kind"] != "thumbnail":
            return Outcome.rejected("unsupported")
        try:
            photo = self._photos.cleared_photo(finding_id)
        except BenchError as error:
            self._log.warn("evidence not read from the bench", findingId=finding_id, reason=error.reason)
            return Outcome.failed("camera_offline")
        if photo is None:
            return Outcome.rejected("not_found")
        frame = jpeg_frame(photo)
        if frame is None:
            self._log.warn("evidence is not a readable JPEG", findingId=finding_id)
            return Outcome.rejected("not_found")
        result = {
            "kind": "thumbnail",
            "sha256": hashlib.sha256(photo).hexdigest(),
            "bytes": len(photo),
            "frame": {"width": frame[0], "height": frame[1]},
        }
        return Outcome("ok", None, result, after=lambda: self._upload(finding_id, photo))

    def _upload(self, finding_id: str, photo: bytes) -> None:
        if self._queue.enqueue(finding_id, photo) is None:
            self._log.warn("evidence not queued: upload queue full", findingId=finding_id)
