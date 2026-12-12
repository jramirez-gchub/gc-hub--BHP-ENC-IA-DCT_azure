"""Entrypoint of the camera-lab bench in the development stack (infra/compose.camera-lab.yaml, ADR 0033).

It runs inside the gchub-camera-lab:dev image, mounted read-only. It writes the kit configuration of camera-lab into
a private tmpfs, starts `camera-lab kit serve` as its child process and turns the drawings of the bench off:

- `kit.json`: the RTSP camera (no credential in it), the data folder, the port, the modules and the initial values of
  the data folder: the zone `Z-P11-MON` (full frame; its name equals the zone id of the P-11 inventory) and the
  source selection (visionkit, here the stand-in, for persons, helmet, vest and phone). `hss-edge` only reads the
  bench (GET), so the zone and the sources must be files before the bench starts.
- `credenciales.dat` (mode 0600): the read credential of the simulated cameras, in the Linux format of camera-lab
  (`{role: [user, password]}`).

The credential comes from CAMERA_LAB_RTSP_USER and CAMERA_LAB_RTSP_PASS. It never goes into a process argument, it is
never printed, and the bench process gets an environment without both variables.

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
import os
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
ZONE = {
    "id": "z0p11mon0001",
    "name": "Z-P11-MON",
    "polygon": [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
    "people": True,
    "vehicles": False,
    "critical": False,
    "phone": True,
}
SOURCES = {"panorama": {"personas": "visionkit", "casco": "visionkit", "chaleco": "visionkit", "celular": "visionkit"}}
SECRET_VARIABLES = ("CAMERA_LAB_RTSP_USER", "CAMERA_LAB_RTSP_PASS")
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
    RUN_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    credentials = RUN_DIR / "credenciales.dat"
    write_private(credentials, json.dumps({"panorama": [user, password]}).encode("utf-8"))
    kit = {
        "_comment": "Written by infra/camera-lab/entrypoint.py at each start. Development only.",
        "camaras": {"panorama": {"marca": "rtsp", "url": url}},
        "datos": DATA_DIR,
        "puerto": PORT,
        "modulos": ["anonimizacion", "epp_zonas"],
        "abrir_navegador": False,
        "archivo_credenciales": str(credentials),
        "inicial": {"fuentes": SOURCES, "zonas": [ZONE]},
    }
    config = RUN_DIR / "kit.json"
    write_private(config, json.dumps(kit, indent=2).encode("utf-8"))
    environment = {key: value for key, value in os.environ.items() if key not in SECRET_VARIABLES}
    # Start again without the 2 variables: the initial environment of this process (/proc/1/environ) and of the bench
    # never holds the credential.
    os.execve(sys.executable, [sys.executable, str(Path(__file__).resolve()), SUPERVISE], environment)


def supervise() -> None:
    """Second stage, with an environment without the credential: run the bench and turn its drawings off."""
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
    # No proxy: the bench is on the loopback interface.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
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
