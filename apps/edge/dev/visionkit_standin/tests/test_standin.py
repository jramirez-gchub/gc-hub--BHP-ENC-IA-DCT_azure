"""Tests of the visionkit stand-in: the guard, the frame code, the truth client and the result shapes camera-lab reads.

The pure-logic tests need only the standard library: `make edge-test` runs them. The image tests need numpy and
OpenCV: they skip when those are absent (`apps/edge/uv.lock` has neither) and run in the camera-lab development image
(`scripts/standin-test.sh`).
"""

from __future__ import annotations

import importlib
import importlib.util
import json
import sys
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import ModuleType
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest

STANDIN_DIR = Path(__file__).resolve().parents[1]
if str(STANDIN_DIR) not in sys.path:
    sys.path.insert(0, str(STANDIN_DIR))

VECTORS = json.loads((Path(__file__).with_name("frame_code_vectors.json")).read_text("utf-8"))
HAS_IMAGE_LIBS = all(importlib.util.find_spec(name) is not None for name in ("numpy", "cv2"))
needs_image_libs = pytest.mark.skipif(not HAS_IMAGE_LIBS, reason="numpy and OpenCV are not installed")
CAMERA = "p01-pan1"
TOKEN = "test-truth-token-0123456789abcdef"  # noqa: S105 - a fake value created by the test


# ---------------------------------------------------------------- fake simulator (truth route)


class FakeSimulator:
    """`GET /truth/<camera>?tick=` and `/truth/<camera>/zones` on 127.0.0.1, like apps/simulator raw-server.ts."""

    def __init__(self) -> None:
        self.truth: dict[int, dict[str, Any]] = {}
        self.zones: dict[str, Any] = {"cameraId": CAMERA, "frame": {"width": 1280, "height": 720}, "zones": []}
        self.delay = 0.0
        self.requests: list[str] = []
        self.override: tuple[int, bytes, str] | None = None
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_args: Any) -> None:
                return None

            def _send(self, status: int, body: bytes, content_type: str = "application/json") -> None:
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:
                fake.requests.append(self.path)
                if fake.delay:
                    time.sleep(fake.delay)
                if self.headers.get("Authorization") != f"Bearer {TOKEN}":
                    return self._send(401, b"unauthorized\n", "text/plain")
                if fake.override is not None:
                    return self._send(*fake.override)
                parts = urlsplit(self.path)
                if parts.path == f"/truth/{CAMERA}/zones":
                    return self._send(200, json.dumps(fake.zones).encode())
                if parts.path != f"/truth/{CAMERA}":
                    return self._send(404, b"not found\n", "text/plain")
                tick = int(parse_qs(parts.query)["tick"][0])
                if tick not in fake.truth:
                    return self._send(404, b"not found\n", "text/plain")
                return self._send(200, json.dumps(fake.truth[tick]).encode())

        class Server(ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, request: Any, client_address: Any) -> None:
                return None  # a client that timed out closed the socket: nothing to report

        self.server = Server(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


def truth_doc(tick: int, persons: list[dict[str, Any]]) -> dict[str, Any]:
    return {"cameraId": CAMERA, "tick": tick, "frame": {"width": 1280, "height": 720}, "persons": persons}


WORKER = {
    "track": 3,
    "box": [0.25, 0.4, 0.05, 0.3],
    "head": [0.26, 0.4, 0.03, 0.05],
    "helmet": False,
    "vest": True,
    "phone": True,
    "visiblePx": 900,
}
PARTNER = {
    "track": 4,
    "box": [0.6, 0.5, 0.04, 0.25],
    "head": [0.61, 0.5, 0.02, 0.04],
    "helmet": True,
    "vest": False,
    "phone": False,
    "visiblePx": 600,
}


@pytest.fixture
def simulator() -> Iterator[FakeSimulator]:
    fake = FakeSimulator()
    yield fake
    fake.close()


@pytest.fixture
def token_file(tmp_path: Path) -> Path:
    path = tmp_path / "truth-token"
    path.write_text(TOKEN + "\n", "ascii")
    path.chmod(0o600)
    return path


@pytest.fixture
def visionkit(monkeypatch: pytest.MonkeyPatch, simulator: FakeSimulator, token_file: Path) -> Iterator[ModuleType]:
    monkeypatch.setenv("VISIONKIT_STANDIN_SIMULATED_ONLY", "1")
    monkeypatch.setenv("VISIONKIT_STANDIN_TRUTH_URL", f"http://127.0.0.1:{simulator.port}")
    monkeypatch.setenv("VISIONKIT_STANDIN_CAMERA", CAMERA)
    monkeypatch.setenv("VISIONKIT_STANDIN_TRUTH_TOKEN_FILE", str(token_file))
    module = importlib.import_module("visionkit")
    from visionkit import _truth

    _truth.reset()
    yield module
    _truth.reset()


@pytest.fixture
def truth(visionkit: ModuleType) -> ModuleType:
    from visionkit import _truth

    return _truth


# ---------------------------------------------------------------- pure logic (standard library only)


def test_it_declares_that_it_is_a_stand_in(visionkit: ModuleType) -> None:
    assert visionkit.STANDIN is True
    assert visionkit.__version__ == "0.2.0+standin"


def test_the_package_imports_without_numpy(visionkit: ModuleType) -> None:
    # The classes load lazily: importing the package, the guard or the truth client never loads the image module.
    importlib.import_module("visionkit.licensing")
    importlib.import_module("visionkit._truth")
    assert "visionkit._standin" not in sys.modules
    with pytest.raises(AttributeError):
        _ = visionkit.NotAClass
    if not HAS_IMAGE_LIBS:
        with pytest.raises(ModuleNotFoundError):
            _ = visionkit.Anonymizer


def test_the_fixed_script_is_gone(visionkit: ModuleType) -> None:
    assert importlib.util.find_spec("visionkit._script") is None


@pytest.mark.parametrize("value", ["", "0", "true", "yes", " 1"])
def test_the_guard_accepts_only_the_exact_value(visionkit: ModuleType, monkeypatch: pytest.MonkeyPatch,
                                                value: str) -> None:  # fmt: skip
    from visionkit import _guard, licensing

    monkeypatch.setenv("VISIONKIT_STANDIN_SIMULATED_ONLY", value)
    assert _guard.acknowledged() is False
    assert licensing.is_entitled("anonymize") is False
    with pytest.raises(RuntimeError, match="VISIONKIT_STANDIN_SIMULATED_ONLY"):
        _guard.require()


def test_the_guard_fails_closed_without_the_variable(visionkit: ModuleType, monkeypatch: pytest.MonkeyPatch) -> None:
    from visionkit import _guard, licensing

    monkeypatch.delenv("VISIONKIT_STANDIN_SIMULATED_ONLY")
    assert _guard.acknowledged() is False
    assert not any(licensing.is_entitled(s) for s in ("anonymize", "ppe", "phone"))


def test_licensing_follows_the_guard(visionkit: ModuleType) -> None:
    from visionkit import licensing

    assert all(licensing.is_entitled(s) for s in ("anonymize", "ppe", "phone"))
    assert licensing.is_entitled("other") is False
    with pytest.raises(ValueError, match="no real licence"):
        licensing.verify_key("anything")


def test_models_and_sessions_are_absent(visionkit: ModuleType) -> None:
    from visionkit import errors, models, ort_session

    assert models.is_cached("yunet_face") and not models.is_cached("unknown")
    with pytest.raises(FileNotFoundError):
        models.model_path("yunet_face")
    with pytest.raises(RuntimeError):
        ort_session.open_session("x", None)
    assert issubclass(errors.EvaluationLimitReached, Exception)


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: str(c["tick"]))
def test_the_code_bits_match_the_vectors_of_the_simulator(truth: ModuleType, case: dict[str, Any]) -> None:
    bits = [int(b) for b in case["bits"]]
    assert truth.encode(case["tick"]) == bits
    assert truth.decode_bits(bits) == case["tick"] % 65536


def test_the_geometry_matches_the_reference_of_the_simulator(truth: ModuleType) -> None:
    ref = VECTORS["reference"]
    assert truth.geometry(ref["width"], ref["height"]) == (ref["cell"], ref["x0"], ref["y0"])
    assert list(truth.code_rect(ref["width"], ref["height"])) == ref["rect"]
    expected = (VECTORS["cells"], VECTORS["cellDivisor"], VECTORS["cellMin"], VECTORS["x0Fraction"],
                VECTORS["y0Fraction"])  # fmt: skip
    actual = (truth.CELLS, truth.CELL_DIVISOR, truth.CELL_MIN, truth.X0_FRACTION, truth.Y0_FRACTION)
    assert actual == expected


def test_a_damaged_code_is_refused(truth: ModuleType) -> None:
    bits = truth.encode(4500)
    for index in (0, 1, 7, 21, 27):  # sync, tick and CRC bits
        damaged = list(bits)
        damaged[index] ^= 1
        assert truth.decode_bits(damaged) is None, index
    assert truth.decode_bits(bits[:-1]) is None


@pytest.mark.parametrize(
    ("variable", "value"),
    [
        ("VISIONKIT_STANDIN_TRUTH_URL", ""),
        ("VISIONKIT_STANDIN_TRUTH_URL", "https://simulator:8710"),
        ("VISIONKIT_STANDIN_TRUTH_URL", "http://simulator"),
        ("VISIONKIT_STANDIN_TRUTH_URL", "http://user:pw@simulator:8710"),
        ("VISIONKIT_STANDIN_TRUTH_URL", "http://simulator:8710/truth"),
        ("VISIONKIT_STANDIN_TRUTH_URL", "http://simulator:8710?x=1"),
        ("VISIONKIT_STANDIN_TRUTH_URL", "http://simulator:99999"),
        ("VISIONKIT_STANDIN_TRUTH_URL", "http://bad_host:8710"),
        ("VISIONKIT_STANDIN_CAMERA", ""),
        ("VISIONKIT_STANDIN_CAMERA", "P01-PAN1"),
        ("VISIONKIT_STANDIN_CAMERA", "p01-pan1/../x"),
        ("VISIONKIT_STANDIN_TRUTH_TOKEN_FILE", "relative/token"),
        ("VISIONKIT_STANDIN_TRUTH_TOKEN_FILE", "/nonexistent/token"),
    ],
)
def test_a_bad_configuration_is_refused(truth: ModuleType, monkeypatch: pytest.MonkeyPatch, variable: str,
                                        value: str) -> None:  # fmt: skip
    monkeypatch.setenv(variable, value)
    with pytest.raises(truth.ConfigError) as caught:
        truth.load_config()
    assert variable in str(caught.value)
    assert TOKEN not in str(caught.value)


@pytest.mark.parametrize("problem", ["mode", "symlink", "content", "empty", "large"])
def test_a_bad_token_file_is_refused(truth: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
                                     token_file: Path, problem: str) -> None:  # fmt: skip
    target = token_file
    if problem == "mode":
        token_file.chmod(0o644)
    elif problem == "symlink":
        target = tmp_path / "link"
        target.symlink_to(token_file)
    elif problem == "content":
        token_file.write_text("bad token with spaces\r\n", "ascii")
    elif problem == "empty":
        token_file.write_text("", "ascii")
    else:
        token_file.write_text("a" * 2000, "ascii")
    monkeypatch.setenv("VISIONKIT_STANDIN_TRUTH_TOKEN_FILE", str(target))
    with pytest.raises(truth.ConfigError, match="VISIONKIT_STANDIN_TRUTH_TOKEN_FILE"):
        truth.load_config()


def test_a_good_configuration_keeps_the_token_out_of_repr(truth: ModuleType, simulator: FakeSimulator) -> None:
    config = truth.load_config()
    assert (config.host, config.port, config.camera, config.token) == ("127.0.0.1", simulator.port, CAMERA, TOKEN)
    assert TOKEN not in repr(config)
    assert TOKEN not in repr(truth.client())
    assert truth.client() is truth.client()  # read once


def test_the_client_returns_the_truth_of_a_tick(truth: ModuleType, simulator: FakeSimulator) -> None:
    simulator.truth[70000 % 65536] = truth_doc(70000, [WORKER, PARTNER])
    found = truth.client().frame(70000 % 65536)
    assert found is not None
    assert (found.tick, found.width, found.height) == (70000, 1280, 720)
    worker = found.persons[0]
    assert (worker.track, worker.box, worker.head) == (3, (0.25, 0.4, 0.05, 0.3), (0.26, 0.4, 0.03, 0.05))
    assert (worker.helmet, worker.vest, worker.phone) == (False, True, True)
    # The second read comes from the cache: no new request.
    count = len(simulator.requests)
    assert truth.client().frame(70000 % 65536) == found
    assert len(simulator.requests) == count


def test_a_missing_tick_is_none_and_cached_briefly(truth: ModuleType, simulator: FakeSimulator) -> None:
    client = truth.client()
    assert client.frame(12) is None
    assert client.frame(12) is None
    assert len(simulator.requests) == 1


def test_a_slow_simulator_gives_none_within_the_timeout(truth: ModuleType, simulator: FakeSimulator) -> None:
    simulator.truth[5] = truth_doc(5, [WORKER])
    simulator.delay = 1.0
    start = time.monotonic()
    assert truth.client().frame(5) is None
    assert time.monotonic() - start < 0.9
    # Back-off: no new request for a while.
    assert truth.client().frame(5) is None
    assert len(simulator.requests) == 1


def test_an_unreachable_simulator_gives_none(truth: ModuleType, monkeypatch: pytest.MonkeyPatch,
                                             simulator: FakeSimulator) -> None:  # fmt: skip
    port = simulator.port
    simulator.close()
    monkeypatch.setenv("VISIONKIT_STANDIN_TRUTH_URL", f"http://127.0.0.1:{port}")
    truth.reset()
    assert truth.client().frame(5) is None


@pytest.mark.parametrize(
    "change",
    [
        {"cameraId": "p02-pan1"},
        {"tick": 6},
        {"frame": {"width": 0, "height": 720}},
        {"persons": "nobody"},
        {"persons": [{**WORKER, "box": [0.9, 0.4, 0.2, 0.3]}]},
        {"persons": [{**WORKER, "box": [0.2, 0.4, "x", 0.3]}]},
        {"persons": [{**WORKER, "helmet": "no"}]},
        {"persons": [{**WORKER, "track": True}]},
        {"persons": [{**WORKER, "head": [0.1, 0.1, 0.1]}]},
        {"persons": [{**WORKER, "visiblePx": -1}]},
        {"persons": [WORKER] * 201},
    ],
)
def test_a_bad_answer_is_none(truth: ModuleType, simulator: FakeSimulator, change: dict[str, Any]) -> None:
    simulator.truth[5] = {**truth_doc(5, [WORKER]), **change}
    assert truth.client().frame(5) is None


@pytest.mark.parametrize(
    "override",
    [
        (200, b"{not json", "application/json"),
        (200, json.dumps(truth_doc(5, [WORKER])).encode(), "text/html"),
        (200, b" " * (300 * 1024), "application/json"),
        (500, b"error", "text/plain"),
    ],
)
def test_a_bad_response_is_none(truth: ModuleType, simulator: FakeSimulator,
                                override: tuple[int, bytes, str]) -> None:  # fmt: skip
    simulator.override = override
    assert truth.client().frame(5) is None


def test_a_wrong_token_is_none(truth: ModuleType, simulator: FakeSimulator, token_file: Path) -> None:
    token_file.write_text("another-token-0123456789abcdef", "ascii")
    simulator.truth[5] = truth_doc(5, [WORKER])
    assert truth.client().frame(5) is None


def test_the_client_reads_the_zones(truth: ModuleType, simulator: FakeSimulator) -> None:
    simulator.zones["zones"] = [
        {
            "id": "excavadora",
            "contractId": "Z-P01-EXE",
            "kind": "exclusion",
            "polygon": [[0.1, 0.5], [0.2, 0.6], [0.2, 0.5]],
        },
        {"id": "cruce-via", "contractId": None, "kind": "no_phone", "polygon": [[0.3, 0.5], [0.4, 0.5], [0.4, 0.7]]},
    ]
    zones = truth.client().zones()
    assert [(z.zone_id, z.contract_id, z.kind, len(z.polygon)) for z in zones] == [
        ("excavadora", "Z-P01-EXE", "exclusion", 3),
        ("cruce-via", None, "no_phone", 3),
    ]
    simulator.zones["zones"][0]["kind"] = "monitoring"
    with pytest.raises(truth.TruthUnavailable):
        truth.client().zones()


def test_the_client_is_thread_safe(truth: ModuleType, simulator: FakeSimulator) -> None:
    for tick in range(40):
        simulator.truth[tick] = truth_doc(tick, [WORKER])
    client = truth.client()
    errors: list[str] = []

    def worker(offset: int) -> None:
        for tick in range(40):
            found = client.frame((tick + offset) % 40)
            if found is None or found.tick != (tick + offset) % 40:
                errors.append(f"{offset}/{tick}")

    threads = [threading.Thread(target=worker, args=(k,)) for k in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert errors == []


# ---------------------------------------------------------------- image classes (numpy and OpenCV)


def draw_code(frame: Any, tick: int) -> None:
    """Draws the code like `drawFrameCode` of the simulator (BGR, white = 255)."""
    from visionkit import _truth

    height, width = frame.shape[:2]
    cell, x0, y0 = _truth.geometry(width, height)
    x, y, w, h = _truth.code_rect(width, height)
    frame[max(0, y) : y + h, max(0, x) : x + w] = 0
    for k, bit in enumerate(_truth.encode(tick)):
        if bit:
            frame[y0 : y0 + cell, x0 + k * cell : x0 + (k + 1) * cell] = 255


def scene(numpy: Any, width: int = 1280, height: int = 720) -> Any:
    """A textured frame (noise and gradients), like a rendered scene, with a dark strip at the top (the OSD)."""
    rng = numpy.random.default_rng(7)
    frame = rng.integers(40, 200, (height, width, 3), dtype=numpy.uint8)
    frame[: max(1, height // 24)] = 20
    return frame


@pytest.fixture
def numpy() -> Any:
    module = pytest.importorskip("numpy")
    pytest.importorskip("cv2")
    return module


@needs_image_libs
@pytest.mark.parametrize("size", [(1280, 720), (640, 360), (1920, 1080)])
@pytest.mark.parametrize("damage", ["none", "jpeg", "blur"])
def test_the_code_is_read_back_from_a_frame(truth: ModuleType, numpy: Any, size: tuple[int, int],
                                            damage: str) -> None:  # fmt: skip
    import cv2

    for case in VECTORS["cases"]:
        frame = scene(numpy, *size)
        draw_code(frame, case["tick"])
        if damage == "jpeg":
            ok, data = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
            assert ok
            frame = cv2.imdecode(data, cv2.IMREAD_COLOR)
        elif damage == "blur":
            frame = cv2.GaussianBlur(frame, (3, 3), 0)
        assert truth.read_tick(frame) == case["tick"] % 65536, (size, damage, case["tick"])


@needs_image_libs
def test_a_frame_without_code_or_with_a_bad_code_reads_none(truth: ModuleType, numpy: Any) -> None:
    assert truth.read_tick(scene(numpy)) is None
    assert truth.read_tick(numpy.zeros((720, 1280, 3), numpy.uint8)) is None
    assert truth.read_tick(numpy.full((720, 1280, 3), 255, numpy.uint8)) is None
    frame = scene(numpy)
    draw_code(frame, 4500)
    cell, x0, y0 = truth.geometry(1280, 720)
    frame[y0 : y0 + cell, x0 + 25 * cell : x0 + 26 * cell] ^= 255  # flip one CRC cell
    assert truth.read_tick(frame) is None
    assert truth.read_tick(numpy.zeros((10, 10, 3), numpy.uint8)) is None
    assert truth.read_tick("not a frame") is None


@needs_image_libs
@pytest.mark.parametrize("name", ["Anonymizer", "PPEDetector", "PhoneUsageDetector"])
def test_no_class_works_without_the_guard_variable(visionkit: ModuleType, monkeypatch: pytest.MonkeyPatch,
                                                   name: str) -> None:  # fmt: skip
    monkeypatch.delenv("VISIONKIT_STANDIN_SIMULATED_ONLY")
    with pytest.raises(RuntimeError, match="VISIONKIT_STANDIN_SIMULATED_ONLY"):
        getattr(visionkit, name)()


@needs_image_libs
@pytest.mark.parametrize("name", ["Anonymizer", "PPEDetector", "PhoneUsageDetector"])
def test_no_class_works_with_a_bad_configuration(visionkit: ModuleType, monkeypatch: pytest.MonkeyPatch,
                                                 name: str) -> None:  # fmt: skip
    from visionkit import _truth

    monkeypatch.setenv("VISIONKIT_STANDIN_TRUTH_URL", "https://simulator:8710")
    with pytest.raises(_truth.ConfigError):
        getattr(visionkit, name)()


@needs_image_libs
@pytest.mark.parametrize("problem", ["no code", "no truth", "slow"])
def test_without_truth_the_frame_is_black_and_nobody_is_detected(visionkit: ModuleType, simulator: FakeSimulator,
                                                                 numpy: Any, problem: str) -> None:  # fmt: skip
    frame = scene(numpy)
    if problem != "no code":
        draw_code(frame, 77)
    if problem == "slow":
        simulator.truth[77] = truth_doc(77, [WORKER])
        simulator.delay = 1.0
    source = frame.copy()
    out, hidden = visionkit.Anonymizer(method="pixelate", padding=0.25)(frame)
    assert out.shape == frame.shape and not out.any() and hidden == []
    assert (frame == source).all(), "the input frame must not change"
    assert visionkit.PPEDetector()(frame, timestamp=1.0).persons == []
    assert visionkit.PhoneUsageDetector()(frame, timestamp=1.0).persons == []
    classified = visionkit.PPEDetector().classify_persons(frame, [(10.0, 10.0, 50.0, 90.0)], track_ids=[9])
    assert [(p.track_id, p.helmet, p.vest) for p in classified.persons] == [(9, None, None)]


@pytest.fixture
def coded(simulator: FakeSimulator, numpy: Any) -> Any:
    simulator.truth[4500] = truth_doc(4500, [WORKER, PARTNER])
    frame = scene(numpy)
    draw_code(frame, 4500)
    return frame


@needs_image_libs
def test_detector_returns_the_truth_in_pixels(visionkit: ModuleType, coded: Any) -> None:
    result = visionkit.PPEDetector(require=("helmet", "vest"))(coded, timestamp=1.0)
    assert [p.track_id for p in result.persons] == [3, 4]
    worker = result.persons[0]
    assert (worker.box.x1, worker.box.y1, worker.box.x2, worker.box.y2) == pytest.approx((320, 288, 384, 504))
    assert [(p.helmet, p.vest) for p in result.persons] == [(False, True), (True, False)]


@needs_image_libs
def test_detector_scales_the_boxes_to_a_resized_frame(visionkit: ModuleType, coded: Any) -> None:
    import cv2

    small = cv2.resize(coded, (640, 360), interpolation=cv2.INTER_AREA)
    worker = visionkit.PPEDetector()(small, timestamp=1.0).persons[0]
    assert (worker.box.x1, worker.box.y1, worker.box.x2, worker.box.y2) == pytest.approx((160, 144, 192, 252))


@needs_image_libs
def test_detector_answers_only_what_is_required(visionkit: ModuleType, coded: Any) -> None:
    person = visionkit.PPEDetector(require=("helmet",))(coded, timestamp=0.0).persons[0]
    assert person.helmet is False and person.vest is None


@needs_image_libs
def test_classify_persons_keeps_order_and_track_ids(visionkit: ModuleType, coded: Any) -> None:
    detector = visionkit.PPEDetector()
    detector.warmup(person_detector=False)
    boxes = [(770.0, 360.0, 820.0, 540.0), (322.0, 290.0, 380.0, 500.0), (0.0, 0.0, 5.0, 5.0)]
    result = detector.classify_persons(coded, boxes, track_ids=[40, 30, 99], timestamp=0.0)
    assert [p.track_id for p in result.persons] == [40, 30, 99]
    assert [(p.helmet, p.vest) for p in result.persons] == [(True, False), (False, True), (None, None)]


@needs_image_libs
def test_phone_comes_from_the_truth(visionkit: ModuleType, coded: Any) -> None:
    result = visionkit.PhoneUsageDetector(sustain_seconds=2.0)(coded, timestamp=1.0)
    assert [(p.track_id, p.using_phone, p.kind) for p in result.persons] == [(3, True, "near_head"), (4, False, None)]


@needs_image_libs
def test_anonymizer_flattens_every_head_and_keeps_the_code(visionkit: ModuleType, coded: Any) -> None:
    import cv2

    from visionkit import _standin, _truth

    source = coded.copy()
    out, hidden = visionkit.Anonymizer(method="pixelate", padding=0.25)(coded)
    assert (coded == source).all(), "the input frame must not change"
    assert out.shape == coded.shape and len(hidden) == 2
    for person in (WORKER, PARTNER):
        x, y, w, h = person["head"]
        head = out[int(y * 720) : int((y + h) * 720), int(x * 1280) : int((x + w) * 1280)]
        assert head.reshape(-1, 3).std(axis=0).max() == 0, "the head box is one flat colour"
        x1, y1, x2, y2 = _standin.head_region(person["head"], 0.25, 1280, 720)
        assert x1 <= (x - w * 0.25) * 1280 and x2 >= (x + w * 1.25) * 1280, "the patch holds the padded head"
        assert (x1 % 8, y1 % 8, x2 % 8, y2 % 8) == (0, 0, 0, 0), "the patch follows the JPEG luma grid"
        assert x2 - x1 <= (w * 1.5) * 1280 + 16 and y2 - y1 <= (h * 1.5) * 720 + 16, "the patch stays small"
        assert out[y1:y2, x1:x2].reshape(-1, 3).std(axis=0).max() == 0
        assert (source[y1:y2, x1:x2] != out[y1:y2, x1:x2]).any()
    # After the JPEG of the event photo, the luma of each head stays flat (the check of `truth_check.py`).
    ok, data = cv2.imencode(".jpg", out, [cv2.IMWRITE_JPEG_QUALITY, 80])
    photo = cv2.cvtColor(cv2.imdecode(data, cv2.IMREAD_COLOR), cv2.COLOR_BGR2GRAY)
    ok, data = cv2.imencode(".jpg", source, [cv2.IMWRITE_JPEG_QUALITY, 80])
    plain = cv2.cvtColor(cv2.imdecode(data, cv2.IMREAD_COLOR), cv2.COLOR_BGR2GRAY)
    for person in (WORKER, PARTNER):
        x, y, w, h = person["head"]
        rows, columns = slice(int(y * 720), int((y + h) * 720)), slice(int(x * 1280), int((x + w) * 1280))
        assert photo[rows, columns].astype(float).std() < 2
        assert plain[rows, columns].astype(float).std() > 5, "without the anonymizer the head is not flat"
    # Outside the heads and the banner the frame is unchanged.
    assert (out[100:200, 1000:1100] == source[100:200, 1000:1100]).all()
    # The banner is at the bottom and never touches the code rectangle; the code stays readable, also after JPEG.
    rx, ry, rw, rh = _truth.code_rect(1280, 720)
    assert (out[ry : ry + rh, rx : rx + rw] == source[ry : ry + rh, rx : rx + rw]).all()
    assert ry + rh < 720 - _standin.banner_height(1280)
    assert out[720 - _standin.banner_height(1280) :].any() and not out[-2:, -2:].any()
    ok, data = cv2.imencode(".jpg", out, [cv2.IMWRITE_JPEG_QUALITY, 80])
    assert ok and _truth.read_tick(cv2.imdecode(data, cv2.IMREAD_COLOR)) == 4500


@needs_image_libs
def test_anonymizer_gives_one_colour_to_heads_side_by_side(visionkit: ModuleType, simulator: FakeSimulator,
                                                           numpy: Any) -> None:  # fmt: skip
    from visionkit import _standin

    # 2 persons side by side: their patches overlap. Each head box must still be one flat colour.
    left = {**WORKER, "track": 5, "head": [0.300, 0.4, 0.010, 0.02]}
    right = {**PARTNER, "track": 6, "head": [0.308, 0.4, 0.010, 0.02]}
    simulator.truth[4501] = truth_doc(4501, [left, right])
    frame = scene(numpy)
    draw_code(frame, 4501)
    out, hidden = visionkit.Anonymizer(padding=0.25)(frame)
    assert len(hidden) == 2
    a, b = (_standin.head_region(p["head"], 0.25, 1280, 720) for p in (left, right))
    assert a[2] > b[0], "the 2 patches overlap"
    union = out[min(a[1], b[1]) : max(a[3], b[3]), min(a[0], b[0]) : max(a[2], b[2])]
    assert union.reshape(-1, 3).std(axis=0).max() == 0, "the 2 patches are one flat colour"


@needs_image_libs
def test_a_person_without_a_visible_head_is_left_as_is(visionkit: ModuleType, simulator: FakeSimulator,
                                                       numpy: Any) -> None:  # fmt: skip
    simulator.truth[9] = truth_doc(9, [{**WORKER, "head": None}])
    frame = scene(numpy)
    draw_code(frame, 9)
    from visionkit import _standin

    out, hidden = visionkit.Anonymizer()(frame)
    assert hidden == []
    banner = 720 - _standin.banner_height(1280)
    assert (out[:banner] == frame[:banner]).all()
