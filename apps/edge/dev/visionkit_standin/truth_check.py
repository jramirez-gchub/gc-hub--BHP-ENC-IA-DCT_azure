"""Concordance check of scripts/edge-e2e.sh: a finding thumbnail of P-11 against the truth of the simulated world.

Development only. It runs inside the camera-lab container (`docker compose exec -T camera-lab python
/opt/gchub-dev/truth_check.py ...`), where numpy, OpenCV, the stand-in (`visionkit._truth`) and the truth token file
are. It prints one JSON line and never prints the token.

Input: the JPEG of the thumbnail on stdin. Arguments: `<eventTypeId> <x,y,w,h>` (the box of the finding, pixels of the
frame of the finding) and `<width,height>` (that frame).

Steps:
1. Reads the frame code of the thumbnail: the tick of the photo.
2. Fetches the truth of that tick and the zones of the camera.
3. Match: the truth person with the largest IoU with the box of the finding. `matched` when the IoU is at least
   MIN_IOU or the centre of the finding box is inside the truth box (the photo can be some frames after the read that
   gave the box).
4. Breach: that person has the breach of the finding type (no helmet, no vest, foot point in an exclusion zone, phone
   and foot point in a no-phone zone).
5. Heads: for each truth person with a head box, the luma of the head box in the thumbnail (the part above the
   banner) has a standard deviation of at most MAX_FLAT_STD (JPEG noise only: the patch of the stand-in follows the
   8 px luma blocks of the JPEG). The area around the patch of the stand-in is measured too, as a control: it holds
   the scene.
"""

from __future__ import annotations

import json
import sys
import time

import cv2
import numpy as np

from visionkit import _standin, _truth

MIN_IOU = 0.3
MAX_FLAT_STD = 5.0
PADDING = 0.25
KINDS = ("exclusion", "no_phone")


def iou(a: tuple[float, ...], b: tuple[float, ...]) -> float:
    ax2, ay2, bx2, by2 = a[0] + a[2], a[1] + a[3], b[0] + b[2], b[1] + b[3]
    inter = max(0.0, min(ax2, bx2) - max(a[0], b[0])) * max(0.0, min(ay2, by2) - max(a[1], b[1]))
    union = a[2] * a[3] + b[2] * b[3] - inter
    return inter / union if union > 0 else 0.0


def inside(polygon: tuple[tuple[float, float], ...], x: float, y: float) -> bool:
    hit = False
    for index in range(len(polygon)):
        (x1, y1), (x2, y2) = polygon[index], polygon[(index + 1) % len(polygon)]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            hit = not hit
    return hit


def numbers(text: str, count: int) -> list[float]:
    values = [float(v) for v in text.split(",")]
    if len(values) != count:
        raise ValueError("bad numbers")
    return values


def retry(call, attempts: int = 5):
    for _ in range(attempts):
        result = call()
        if result is not None:
            return result
        time.sleep(1.2)  # past the back-off of the client
    return None


def main() -> int:
    event_type = sys.argv[1]
    bx, by, bw, bh = numbers(sys.argv[2], 4)
    fw, fh = numbers(sys.argv[3], 2)
    data = np.frombuffer(sys.stdin.buffer.read(16 * 1024 * 1024), np.uint8)
    image = cv2.imdecode(data, cv2.IMREAD_COLOR)
    out: dict = {"type": event_type}
    if image is None:
        out["error"] = "not a JPEG"
        print(json.dumps(out))
        return 1
    height, width = image.shape[:2]
    out["image"] = [width, height]
    tick = _truth.read_tick(image)
    out["tick16"] = tick
    if tick is None:
        out["error"] = "no frame code"
        print(json.dumps(out))
        return 1
    client = _truth.client()
    truth = retry(lambda: client.frame(tick))
    if truth is None:
        out["error"] = "no truth for the tick (older than 5 min, or a reset)"
        print(json.dumps(out))
        return 1
    zones = client.zones()
    out["tick"] = truth.tick
    out["persons"] = len(truth.persons)
    box = (bx / fw, by / fh, bw / fw, bh / fh)
    out["box"] = [round(v, 4) for v in box]
    found = match(box, event_type, truth, zones)
    if found is not None:
        out["match"] = found
    out["heads"] = heads(image, truth)
    out["allHeadsFlat"] = all(h["flat"] for h in out["heads"])
    print(json.dumps(out))
    return 0


def match(box: tuple[float, ...], event_type: str, truth: _truth.Truth, zones: list[_truth.TruthZone]) -> dict | None:
    """The truth person that best matches the box of the finding, and whether it has the breach of the type."""
    cx, cy = box[0] + box[2] / 2, box[1] + box[3] / 2

    def centre_in(person: _truth.TruthPerson) -> bool:
        x, y, w, h = person.box
        return x <= cx <= x + w and y <= cy <= y + h

    best, best_iou = None, -1.0
    for person in truth.persons:
        value = iou(box, person.box)
        if value > best_iou or (best is not None and value == best_iou and centre_in(person)):
            best, best_iou = person, value
    if best is None:
        return None
    x, y, w, h = best.box
    foot = (x + w / 2, y + h)
    in_kind = {kind: any(z.kind == kind and inside(z.polygon, *foot) for z in zones) for kind in KINDS}
    breach = {
        "no_helmet": not best.helmet,
        "no_vest": not best.vest,
        "restricted_zone_entry": in_kind["exclusion"],
        "phone_in_prohibited_zone": best.phone and in_kind["no_phone"],
    }.get(event_type, False)
    return {
        "track": best.track,
        "truthBox": [round(v, 4) for v in best.box],
        "iou": round(best_iou, 3),
        "centreInside": centre_in(best),
        "matched": best_iou >= MIN_IOU or centre_in(best),
        "helmet": best.helmet,
        "vest": best.vest,
        "phone": best.phone,
        "footInExclusion": in_kind["exclusion"],
        "footInNoPhone": in_kind["no_phone"],
        "breach": breach,
    }


def heads(image: np.ndarray, truth: _truth.Truth) -> list[dict]:
    """Flatness of the patch of each head in the thumbnail, and of a ring around it (control)."""
    height, width = image.shape[:2]
    banner_top = height - _standin.banner_height(width)
    luma = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32)
    out = []
    for person in truth.persons:
        if person.head is None:
            continue
        # The head box itself (the stand-in fills a larger patch around it, see `_standin.head_region`).
        hx, hy, hw, hh = person.head
        x1, y1 = int(np.floor(hx * width)), int(np.floor(hy * height))
        x2, y2 = int(np.ceil((hx + hw) * width)), min(int(np.ceil((hy + hh) * height)), banner_top)
        if y2 <= y1 or x2 <= x1:
            out.append({"track": person.track, "underBanner": True, "flat": True})
            continue
        std = float(luma[y1:y2, x1:x2].std())
        # Control: the area around the patch of the stand-in holds the scene.
        px1, py1, px2, py2 = _standin.head_region(person.head, PADDING, width, height)
        margin = max(4, (px2 - px1) // 2)
        ring = luma[max(0, py1 - margin) : min(banner_top, py2 + margin), max(0, px1 - margin) : px2 + margin]
        out.append(
            {
                "track": person.track,
                "px": [x1, y1, x2 - x1, y2 - y1],
                "std": round(std, 2),
                "ringStd": round(float(ring.std()), 2),
                "flat": std <= MAX_FLAT_STD,
            }
        )
    return out


if __name__ == "__main__":
    sys.exit(main())
