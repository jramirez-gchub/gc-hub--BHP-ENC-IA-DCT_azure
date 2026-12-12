"""Entrypoint of the camera-lab bench in the development stack (infra/compose.camera-lab.yaml, ADR 0033).

It runs inside the gchub-camera-lab:dev image, mounted read-only. It writes the kit configuration of camera-lab into
a private tmpfs, starts `camera-lab kit serve` as its child process and turns the drawings of the bench off:

- `kit.json`: the RTSP camera (no credential in it), the data folder, the port, the modules and the initial values of
  the data folder: the zones and the source selection (visionkit, here the stand-in, for persons, helmet, vest and
  phone). `hss-edge` only reads the bench (GET), so the zones and the sources must be files before the bench starts.
- `credenciales.dat` (mode 0600): the read credential of the simulated cameras, in the Linux format of camera-lab
  (`{role: [user, password]}`).
- `truth-token` (mode 0600): the truth token of the simulator, for the stand-in (`visionkit/_truth.py`).

Zones: the entrypoint asks the simulator for the ground zones of the camera in the image (`GET /truth/<camera>/zones`
on VISIONKIT_STANDIN_TRUTH_URL, the truth token in the header) and writes them as bench zones. Their names are zone
ids of the P-11 inventory (apps/edge/config/inventory.P-11.json): hss-edge maps a bench zone to the contract by name.
- `exclusion` -> `Z-P11-EXC`, flag `people` only (event `zona`, restricted_zone_entry).
- `no_phone` -> `Z-P11-CEL`, flag `phone` only (event `celular`, phone_in_prohibited_zone).
- `Z-P11-MON`: full frame, every flag off. It creates no event; its name keeps the monitoring zone of the inventory
  (the PPE observations of hss-edge) in the bench.
The simulator may still be starting: the entrypoint retries for ZONES_WAIT_SEC. Without zones it exits with code 2 and
says what to do (`make up`, then `make edge CAMERA_LAB_DIR=<path>` again).

The 2 secrets come from CAMERA_LAB_RTSP_USER, CAMERA_LAB_RTSP_PASS and CAMERA_LAB_TRUTH_TOKEN. They never go into a
process argument, they are never printed, and the bench process gets an environment without the 3 variables.

Drawings: the bench draws boxes, PPE states and the tracking number of each person (`#4 C- V-`) on its video, and the
photo of an event is that video. camera-lab has no setting in kit.json for them and does not save them: they are on at
every start. The entrypoint calls `POST /api/overlays {"enabled": false}` as soon as the bench answers (the bench
checks the `Origin` header of a write), so the event photos carry no tracking number. hss-edge uploads a photo only if
`/api/status` reports `overlays: false` since before the event (ADR 0033): the events of the first seconds go without
photo. CAMERA_LAB_OVERLAYS=1 leaves the drawings on: only scripts/edge-e2e.sh uses it, to prove that hss-edge then
withholds every photo. The entrypoint stays as the parent of the bench: it forwards SIGTERM and SIGINT and exits with
the exit code of the bench.
"""

from __future__ import annotations

import json
import math
import os
import re
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from types import FrameType
from urllib.parse import urlsplit

# Fixed paths, the 2 tmpfs of infra/compose.camera-lab.yaml. Not configurable: no value of the environment reaches the
# command line of the bench.
RUN_DIR = Path("/run/camera-lab")
DATA_DIR = "/var/lib/camera-lab"
PORT = 8765
TRUTH_TOKEN_FILE = RUN_DIR / "truth-token"
NO_FLAGS = {"people": False, "vehicles": False, "critical": False, "phone": False}
MONITORING_ZONE = {
    "id": "z0p11mon0001",
    "name": "Z-P11-MON",
    "polygon": [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
    **NO_FLAGS,
}
# Zone kind of the simulator -> (name = zone id of the P-11 inventory, id prefix of the bench, the one flag set).
ZONE_OF_KIND = {"exclusion": ("Z-P11-EXC", "z0p11exc", "people"), "no_phone": ("Z-P11-CEL", "z0p11cel", "phone")}
SOURCES = {"panorama": {"personas": "visionkit", "casco": "visionkit", "chaleco": "visionkit", "celular": "visionkit"}}
SECRET_VARIABLES = ("CAMERA_LAB_RTSP_USER", "CAMERA_LAB_RTSP_PASS", "CAMERA_LAB_TRUTH_TOKEN")
CAMERA = re.compile(r"p[0-9]{2}-[a-z0-9]{1,32}", re.ASCII)
HOST = re.compile(r"[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?", re.ASCII)
TOKEN = re.compile(r"[A-Za-z0-9._~+/=-]{16,512}", re.ASCII)
ZONES_WAIT_SEC = 120
MAX_ZONES_BYTES = 256 * 1024
MAX_ZONES = 32
MAX_ZONE_POINTS = 512
BENCH = f"http://127.0.0.1:{PORT}"
SUPERVISE = "--supervise"
OVERLAYS_WAIT_SEC = 120


def fail(message: str) -> None:
    print(json.dumps({"level": "error", "msg": message}), file=sys.stderr, flush=True)
    sys.exit(2)


def camera_url() -> str:
    url = os.environ.get("CAMERA_LAB_CAMERA_URL", "")
    try:
        parts = urlsplit(url)
    except ValueError:
        parts = None
    # The credential travels in credenciales.dat only: a URL with a login is refused.
    if parts is None or parts.scheme != "rtsp" or not parts.hostname or "@" in parts.netloc:
        fail("CAMERA_LAB_CAMERA_URL must be rtsp://host:port/path without credentials")
    return url


def truth_source() -> tuple[str, str]:
    """(base URL, camera id) of the truth of the simulator: http://host:port, without credentials, path or query."""
    url = os.environ.get("VISIONKIT_STANDIN_TRUTH_URL", "")
    camera = os.environ.get("VISIONKIT_STANDIN_CAMERA", "")
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        parts, port = None, None
    if (
        parts is None
        or parts.scheme != "http"
        or "@" in parts.netloc
        or parts.path not in ("", "/")
        or parts.query
        or parts.fragment
        or port is None
        or not HOST.fullmatch(parts.hostname or "")
    ):
        fail("VISIONKIT_STANDIN_TRUTH_URL must be http://host:port without credentials, path or query")
    if not CAMERA.fullmatch(camera):
        fail("VISIONKIT_STANDIN_CAMERA must match p[0-9]{2}-[a-z0-9]+")
    return f"http://{parts.hostname}:{port}", camera


def unit(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("bad number")
    if not 0.0 <= value <= 1.0:
        raise ValueError("number out of 0..1")
    return float(value)


def bench_zones(document: object, camera: str) -> list[dict]:
    """Bench zones of a `/truth/<camera>/zones` answer, every field checked, plus the monitoring zone at the end."""
    if not isinstance(document, dict) or document.get("cameraId") != camera:
        raise ValueError("bad document")
    raw = document.get("zones")
    if not isinstance(raw, list) or len(raw) > MAX_ZONES:
        raise ValueError("bad zones")
    zones: list[dict] = []
    count = dict.fromkeys(ZONE_OF_KIND, 0)
    for item in raw:
        if not isinstance(item, dict) or item.get("kind") not in ZONE_OF_KIND:
            raise ValueError("bad zone")
        polygon = item.get("polygon")
        if not isinstance(polygon, list) or not 3 <= len(polygon) <= MAX_ZONE_POINTS:
            raise ValueError("bad polygon")
        points = []
        for point in polygon:
            if not isinstance(point, list) or len(point) != 2:
                raise ValueError("bad point")
            points.append([unit(point[0]), unit(point[1])])
        name, prefix, flag = ZONE_OF_KIND[item["kind"]]
        count[item["kind"]] += 1
        zone_id = f"{prefix}{count[item['kind']]:04d}"
        zones.append({"id": zone_id, "name": name, "polygon": points, **NO_FLAGS, flag: True})
    return [*zones, MONITORING_ZONE]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuses every redirect: urllib would copy the Authorization header (the truth token) to the new host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, "redirect refused", headers, fp)


def fetch_zones(base: str, camera: str, token: str) -> list[dict]:
    """The zones of the camera, with retries while the simulator starts. Exits with code 2 if they never come."""
    request = urllib.request.Request(
        f"{base}/truth/{camera}/zones", headers={"Authorization": f"Bearer {token}", "Accept": "application/json"}
    )
    # No proxy: the simulator is on the Compose network `site`.
    # No redirect: the token goes to the simulator only.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    end = time.monotonic() + ZONES_WAIT_SEC
    last = "no answer"
    while time.monotonic() < end:
        try:
            with opener.open(request, timeout=3) as response:
                body = response.read(MAX_ZONES_BYTES + 1)
            if len(body) > MAX_ZONES_BYTES:
                fail("the zones of the simulator are too large")
            return bench_zones(json.loads(body), camera)
        except urllib.error.HTTPError as error:
            if error.code == 401:
                fail("the simulator refused the truth token (SIM_TRUTH_TOKEN changed): run make up, then make edge")
            last = f"HTTP {error.code}"
        except (urllib.error.URLError, OSError):
            last = "no answer"
        except ValueError:
            fail("the zones of the simulator are not valid")
        time.sleep(2)
    fail(
        f"the simulator did not give the zones of {camera} in {ZONES_WAIT_SEC} s ({last}). The stack runs without the"
        " truth of the coded streams (SIM_TRUTH_TOKEN): run make up, then make edge CAMERA_LAB_DIR=<path> again"
    )
    return []


def write_private(path: Path, content: bytes) -> None:
    handle = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(handle, "wb") as out:
        out.write(content)


def main() -> None:
    url = camera_url()
    user = os.environ.get("CAMERA_LAB_RTSP_USER", "")
    password = os.environ.get("CAMERA_LAB_RTSP_PASS", "")
    if user == "" or password == "":
        fail("CAMERA_LAB_RTSP_USER and CAMERA_LAB_RTSP_PASS are required")
    token = os.environ.get("CAMERA_LAB_TRUTH_TOKEN", "")
    if not TOKEN.fullmatch(token):
        fail("CAMERA_LAB_TRUTH_TOKEN is missing or not valid: run make up (it creates SIM_TRUTH_TOKEN), then make edge")
    base, camera = truth_source()
    zones = fetch_zones(base, camera, token)
    info("zones from the simulator", zones=[z["name"] for z in zones])
    RUN_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    credentials = RUN_DIR / "credenciales.dat"
    write_private(credentials, json.dumps({"panorama": [user, password]}).encode("utf-8"))
    write_private(TRUTH_TOKEN_FILE, token.encode("ascii"))
    kit = {
        "_comment": "Written by infra/camera-lab/entrypoint.py at each start. Development only.",
        "camaras": {"panorama": {"marca": "rtsp", "url": url}},
        "datos": DATA_DIR,
        "puerto": PORT,
        "modulos": ["anonimizacion", "epp_zonas"],
        "abrir_navegador": False,
        "archivo_credenciales": str(credentials),
        "inicial": {"fuentes": SOURCES, "zonas": zones},
    }
    config = RUN_DIR / "kit.json"
    write_private(config, json.dumps(kit, indent=2).encode("utf-8"))
    environment = {key: value for key, value in os.environ.items() if key not in SECRET_VARIABLES}
    # The stand-in reads the token from the file (fixed path, never from the environment).
    environment["VISIONKIT_STANDIN_TRUTH_TOKEN_FILE"] = str(TRUTH_TOKEN_FILE)
    # Start again without the 3 variables: the initial environment of this process (/proc/1/environ) and of the bench
    # never holds a secret.
    os.execve(sys.executable, [sys.executable, str(Path(__file__).resolve()), SUPERVISE], environment)


def supervise() -> None:
    """Second stage, with an environment without the secrets: run the bench and turn its drawings off."""
    config = RUN_DIR / "kit.json"
    command = [sys.executable, "-m", "camera_lab_core.cli", "kit", "serve", "--config", str(config)]
    info("camera-lab bench starting", port=PORT)
    bench = subprocess.Popen(command)

    def forward(signum: int, _frame: FrameType | None) -> None:
        bench.send_signal(signum)

    signal.signal(signal.SIGTERM, forward)
    signal.signal(signal.SIGINT, forward)
    if os.environ.get("CAMERA_LAB_OVERLAYS", "0") == "1":
        info("camera-lab drawings left on (CAMERA_LAB_OVERLAYS=1): hss-edge withholds every photo")
    else:
        drawings_off(bench)
    sys.exit(bench.wait())


def info(message: str, **fields: object) -> None:
    print(json.dumps({"level": "info", "msg": message, **fields}), flush=True)


def drawings_off(bench: subprocess.Popen[bytes]) -> None:
    """POST /api/overlays {"enabled": false} until the bench accepts it (204), the bench exits or the wait ends."""
    request = urllib.request.Request(
        f"{BENCH}/api/overlays",
        data=b'{"enabled": false}',
        method="POST",
        headers={"Content-Type": "application/json", "Origin": BENCH},
    )
    # No proxy: the bench is on the loopback interface. No redirect: the request stays on the loopback interface.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    end = time.monotonic() + OVERLAYS_WAIT_SEC
    while time.monotonic() < end and bench.poll() is None:
        try:
            with opener.open(request, timeout=3) as response:
                if response.status == 204:
                    info("camera-lab drawings off")
                    return
        except (urllib.error.URLError, OSError):
            pass
        time.sleep(1)
    # Fail closed: hss-edge sees `overlays: true` and withholds every photo. The bench keeps running.
    print(json.dumps({"level": "error", "msg": "camera-lab drawings not turned off"}), file=sys.stderr, flush=True)


if __name__ == "__main__":
    supervise() if sys.argv[1:] == [SUPERVISE] else main()
