"""Edge temperature (`thermal.py`) and the metrics the camera-lab source gives the telemetry."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest

from hss_edge.log import Logger
from hss_edge.sources.camera_lab import BenchClient, CameraLabSource, _inference_fps
from hss_edge.thermal import edge_temp_c

from fake_bench import FakeBench, fixture, running_bench


@pytest.fixture
def bench() -> Iterator[FakeBench]:
    with running_bench() as fake:
        yield fake


def zone(root: Path, index: int, kind: str, milli: str) -> None:
    folder = root / f"thermal_zone{index}"
    folder.mkdir(parents=True)
    (folder / "type").write_text(kind + "\n", encoding="ascii")
    (folder / "temp").write_text(milli + "\n", encoding="ascii")


def test_junction_zone_wins(tmp_path: Path) -> None:
    zone(tmp_path, 0, "cpu-thermal", "52500")
    zone(tmp_path, 1, "tj-thermal", "43468")
    assert edge_temp_c(tmp_path) == 43.5


def test_without_junction_the_hottest_zone(tmp_path: Path) -> None:
    zone(tmp_path, 0, "cpu-thermal", "41000")
    zone(tmp_path, 1, "gpu-thermal", "47500")
    assert edge_temp_c(tmp_path) == 47.5


@pytest.mark.parametrize("milli", ["-40000", "999000", "hot", ""])
def test_broken_sensors_are_ignored(tmp_path: Path, milli: str) -> None:
    zone(tmp_path, 0, "tj-thermal", milli)
    zone(tmp_path, 1, "cpu-thermal", "40000")
    assert edge_temp_c(tmp_path) == 40.0


def test_no_thermal_zones_is_null(tmp_path: Path) -> None:
    assert edge_temp_c(tmp_path / "missing") is None
    assert edge_temp_c(tmp_path) is None


@pytest.mark.parametrize(
    ("status", "fps"),
    [
        ({"analytics": {"timing": {"visionkit": {"fps": 4.96}}}}, 5.0),
        ({"analytics": {"timing": {"visionkit": {"fps": 5.0}, "camara": {"fps": 9.7}}}}, 5.0),
        ({"analytics": {"timing": {}}}, None),
        ({"analytics": {"timing": {"visionkit": {"fps": True}}}}, None),
        ({"analytics": {"timing": {"visionkit": {"fps": -1}}}}, None),
        ({"analytics": None}, None),
        ({}, None),
    ],
)
def test_inference_fps_is_the_slowest_source(status: dict, fps: float | None) -> None:
    assert _inference_fps(status) == fps


def test_the_source_reports_temperature_and_fps(tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench) -> None:
    status = {**fixture("status"), "analytics": {"timing": {"visionkit": {"fps": 4.4}}}}
    bench.set_json("/api/status", status)
    source = CameraLabSource(inventory=inventory, bench=BenchClient(bench.port, timeout_sec=0.5), data_dir=tmp_path,
                             log=log, uploader=None, background=False, temperature=lambda: 43.5)  # fmt: skip
    assert source.metrics().inference_fps is None  # nothing read yet
    source.step()
    metrics = source.metrics()
    assert (metrics.inference_fps, metrics.edge_temp_c) == (4.4, 43.5)
    bench.set_json("/api/status", {**status, "state": "connecting"})
    source.step()
    assert source.metrics().inference_fps is None  # no video, no inference


# ---------------------------------------------------------------------------------------------------- load and frames


def _status(video: object, analyzed: dict[str, tuple[object, object]] | None = None) -> dict:
    """A live `/api/status` with the cumulative frame counters of the bench. `analyzed`: source -> (analizados, ms)."""
    timing = {
        name: {"analizados": count, "fallidos": 0, "ms": ms, "fps": 5.0}
        for name, (count, ms) in (analyzed or {}).items()
    }
    return {
        **fixture("status"),
        "analytics": {"cuadros": {"video": video, "descartados": 0, "desde": 1_700_000_000}, "timing": timing},
    }


def _health(cpu: object, gpu: object) -> dict:
    return {**fixture("health"), "cpu": {"carga_pct": cpu, "nucleos": 6}, "gpu": {"nombre": "Orin", "carga_pct": gpu}}


def _source(tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench) -> CameraLabSource:
    return CameraLabSource(inventory=inventory, bench=BenchClient(bench.port, timeout_sec=0.5), data_dir=tmp_path,
                           log=log, uploader=None, background=False, temperature=lambda: None)  # fmt: skip


def test_cpu_and_gpu_load_come_from_the_health_of_the_bench(
    tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench
) -> None:
    source = _source(tmp_path, inventory, log, bench)
    assert (source.metrics().cpu_pct, source.metrics().gpu_pct) == (None, None)  # nothing read yet
    bench.set_json("/api/health", _health(37.46, 62))
    source.step()
    metrics = source.metrics()
    assert (metrics.cpu_pct, metrics.gpu_pct) == (37.5, 62.0)
    bench.set_json("/api/health", _health(None, None))
    source.step()
    metrics = source.metrics()
    assert (metrics.cpu_pct, metrics.gpu_pct) == (None, None)
    bench.set_json("/api/health", {**fixture("health"), "cpu": None})  # no `gpu` value in the fixture either
    source.step()
    assert (source.metrics().cpu_pct, source.metrics().gpu_pct) == (None, None)


@pytest.mark.parametrize("bad", [True, "50", -1, 100.5, [], {}])
def test_load_that_is_not_a_percentage_is_null(
    tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench, bad: object
) -> None:
    source = _source(tmp_path, inventory, log, bench)
    bench.set_json("/api/health", _health(bad, bad))
    source.step()
    metrics = source.metrics()
    assert (metrics.cpu_pct, metrics.gpu_pct) == (None, None)


def test_load_goes_null_when_the_bench_does_not_answer(
    tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench
) -> None:
    source = _source(tmp_path, inventory, log, bench)
    bench.set_json("/api/health", _health(10, 20))
    bench.set_json("/api/status", _status(100, {"visionkit": (40, 80.0)}))
    source.step()
    assert source.metrics().cpu_pct == 10.0
    bench.set_json("/api/status", {}, status=500)
    source.step()
    metrics = source.metrics()
    assert (metrics.cpu_pct, metrics.gpu_pct, metrics.inference_ms) == (None, None, None)
    assert (metrics.frames_video, metrics.frames_analyzed) == (None, None)


def test_frames_are_the_difference_between_two_samples(
    tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench
) -> None:
    source = _source(tmp_path, inventory, log, bench)
    bench.set_json("/api/status", _status(1000, {"visionkit": (400, 80.0)}))
    source.step()
    first = source.metrics()
    assert (first.frames_video, first.frames_analyzed) == (None, None)  # nothing to compare with
    bench.set_json("/api/status", _status(1150, {"visionkit": (448, 83.4)}))
    source.step()
    second = source.metrics()
    assert (second.frames_video, second.frames_analyzed) == (150, 48)
    # The same counters again: nothing new.
    source.step()
    third = source.metrics()
    assert (third.frames_video, third.frames_analyzed) == (0, 0)


def test_a_counter_that_goes_down_means_the_bench_restarted(
    tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench
) -> None:
    source = _source(tmp_path, inventory, log, bench)
    bench.set_json("/api/status", _status(5000, {"visionkit": (2000, 80.0)}))
    source.step()
    source.metrics()
    bench.set_json("/api/status", _status(30, {"visionkit": (12, 80.0)}))
    source.step()
    metrics = source.metrics()
    assert (metrics.frames_video, metrics.frames_analyzed) == (30, 12)


def test_frames_use_the_busiest_source_and_the_inference_the_slowest(
    tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench
) -> None:
    source = _source(tmp_path, inventory, log, bench)
    bench.set_json("/api/status", _status(100, {"visionkit": (10, 80.0), "epp": (5, 30.0)}))
    source.step()
    source.metrics()
    bench.set_json("/api/status", _status(200, {"visionkit": (30, 80.04), "epp": (45, 120.26)}))
    source.step()
    metrics = source.metrics()
    assert (metrics.frames_video, metrics.frames_analyzed, metrics.inference_ms) == (100, 40, 120.3)


def test_the_gap_without_answer_is_covered_by_the_next_sample(
    tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench
) -> None:
    source = _source(tmp_path, inventory, log, bench)
    bench.set_json("/api/status", _status(100, {"visionkit": (10, 80.0)}))
    source.step()
    source.metrics()
    bench.set_json("/api/status", {}, status=500)
    source.step()
    assert source.metrics().frames_video is None
    bench.set_json("/api/status", _status(160, {"visionkit": (25, 80.0)}))
    source.step()
    metrics = source.metrics()
    assert (metrics.frames_video, metrics.frames_analyzed) == (60, 15)


@pytest.mark.parametrize("bad", [True, 1.5, "12", -3, 10**10, None])
def test_a_counter_that_is_not_a_count_gives_no_frames(
    tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench, bad: object
) -> None:
    source = _source(tmp_path, inventory, log, bench)
    bench.set_json("/api/status", _status(bad, {"visionkit": (bad, 80.0)}))
    source.step()
    source.metrics()
    bench.set_json("/api/status", _status(bad, {"visionkit": (bad, 80.0)}))
    source.step()
    metrics = source.metrics()
    assert (metrics.frames_video, metrics.frames_analyzed) == (None, None)


@pytest.mark.parametrize("ms", [None, True, "80", -1, 60001])
def test_inference_ms_needs_a_usable_number(
    tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench, ms: object
) -> None:
    source = _source(tmp_path, inventory, log, bench)
    bench.set_json("/api/status", _status(10, {"visionkit": (1, ms)}))
    source.step()
    assert source.metrics().inference_ms is None


def test_no_inference_ms_without_live_video(tmp_path: Path, inventory: dict, log: Logger, bench: FakeBench) -> None:
    source = _source(tmp_path, inventory, log, bench)
    bench.set_json("/api/status", {**_status(10, {"visionkit": (1, 80.0)}), "state": "connecting"})
    source.step()
    assert source.metrics().inference_ms is None
