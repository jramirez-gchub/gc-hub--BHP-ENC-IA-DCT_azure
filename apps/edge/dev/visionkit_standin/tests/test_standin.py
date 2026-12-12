"""Tests of the visionkit stand-in: the guard, the script and the result shapes camera-lab reads.

The pure-logic tests need only the standard library: `make edge-test` runs them. The image tests need numpy and
OpenCV: they skip when those are absent (`apps/edge/uv.lock` has neither) and run in the camera-lab development image.
"""

from __future__ import annotations

import importlib
import importlib.util
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

STANDIN_DIR = Path(__file__).resolve().parents[1]
if str(STANDIN_DIR) not in sys.path:
    sys.path.insert(0, str(STANDIN_DIR))

HAS_IMAGE_LIBS = all(importlib.util.find_spec(name) is not None for name in ("numpy", "cv2"))
needs_image_libs = pytest.mark.skipif(not HAS_IMAGE_LIBS, reason="numpy and OpenCV are not installed")


@pytest.fixture
def visionkit(monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    monkeypatch.setenv("VISIONKIT_STANDIN_SIMULATED_ONLY", "1")
    monkeypatch.delenv("VISIONKIT_STANDIN_SCRIPT", raising=False)
    return importlib.import_module("visionkit")


@pytest.fixture
def frame() -> Any:
    numpy = pytest.importorskip("numpy")
    pytest.importorskip("cv2")
    return numpy.zeros((720, 1280, 3), numpy.uint8)


# ---------------------------------------------------------------- pure logic (standard library only)


def test_it_declares_that_it_is_a_stand_in(visionkit: ModuleType) -> None:
    assert visionkit.STANDIN is True
    assert visionkit.__version__.endswith("+standin")


def test_the_package_imports_without_numpy(visionkit: ModuleType) -> None:
    # The classes load lazily: importing the package, the guard or the script never loads the image module.
    importlib.import_module("visionkit.licensing")
    importlib.import_module("visionkit._script")
    assert "visionkit._standin" not in sys.modules
    with pytest.raises(AttributeError):
        _ = visionkit.NotAClass
    if not HAS_IMAGE_LIBS:
        with pytest.raises(ModuleNotFoundError):
            _ = visionkit.Anonymizer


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


def test_script_default_has_four_people_inside_the_frame(visionkit: ModuleType) -> None:
    from visionkit import _script

    actors = _script.actors(_script.load(), 100.0)
    assert [a.track_id for a in actors] == [1, 2, 3, 4]
    for actor in actors:
        x, y, w, h = actor.box
        assert x >= 0 and x + w <= 1 and y >= 0 and y + h <= 1


def test_script_steps_and_movement_follow_the_time(visionkit: ModuleType) -> None:
    from visionkit import _script

    script = _script.load()
    first = {a.track_id: a for a in _script.actors(script, 0.0)}
    later = {a.track_id: a for a in _script.actors(script, 5.0)}
    assert first[2].helmet is True and later[2].helmet is False  # takes the helmet off at second 4
    assert first[1].box != later[1].box  # walks
    phone = {a.track_id: a for a in _script.actors(script, 9.0)}[3]
    assert (phone.phone_kind, phone.phone_since) == ("near_head", 3.0)


def test_script_bounces_on_the_frame_edges(visionkit: ModuleType) -> None:
    from visionkit import _script

    assert _script._bounce(0.5, 0.2) == pytest.approx(0.5)
    assert _script._bounce(0.9, 0.2) == pytest.approx(0.7)
    assert _script._bounce(1.7, 0.2) == pytest.approx(0.1)


def test_a_script_file_replaces_the_default(visionkit: ModuleType, monkeypatch: pytest.MonkeyPatch,
                                            tmp_path: Path) -> None:  # fmt: skip
    from visionkit import _script

    path = tmp_path / "guion.json"
    path.write_text('{"persons": [{"track_id": 7, "box": [0.5, 0.5, 0.1, 0.2], "helmet": false, "vest": null,'
                    ' "start": 1, "end": 3}]}', "utf-8")  # fmt: skip
    monkeypatch.setenv("VISIONKIT_STANDIN_SCRIPT", str(path))
    script = _script.load()
    assert _script.actors(script, 0.5) == []
    (actor,) = _script.actors(script, 2.0)
    assert (actor.track_id, actor.helmet, actor.vest) == (7, False, None)
    assert _script.actors(script, 3.0) == []


def test_models_and_sessions_are_absent(visionkit: ModuleType) -> None:
    from visionkit import errors, models, ort_session

    assert models.is_cached("yunet_face") and not models.is_cached("unknown")
    with pytest.raises(FileNotFoundError):
        models.model_path("yunet_face")
    with pytest.raises(RuntimeError):
        ort_session.open_session("x", None)
    assert issubclass(errors.EvaluationLimitReached, Exception)


# ---------------------------------------------------------------- image classes (numpy and OpenCV)


@needs_image_libs
@pytest.mark.parametrize("name", ["Anonymizer", "PPEDetector", "PhoneUsageDetector"])
def test_no_class_works_without_the_guard_variable(visionkit: ModuleType, monkeypatch: pytest.MonkeyPatch,
                                                   name: str) -> None:  # fmt: skip
    monkeypatch.delenv("VISIONKIT_STANDIN_SIMULATED_ONLY")
    with pytest.raises(RuntimeError, match="VISIONKIT_STANDIN_SIMULATED_ONLY"):
        getattr(visionkit, name)()


@needs_image_libs
def test_anonymizer_stamps_the_banner_and_keeps_the_input(visionkit: ModuleType, frame: Any) -> None:
    source = frame.copy()
    out, faces = visionkit.Anonymizer(method="blur", padding=0.25)(source)
    assert faces == [] and out.shape == source.shape
    assert not source.any(), "the input frame must not change"
    assert out[:20].any(), "the banner is drawn at the top"


@needs_image_libs
def test_detector_returns_pixel_boxes_inside_the_frame(visionkit: ModuleType, frame: Any) -> None:
    result = visionkit.PPEDetector(require=("helmet", "vest"))(frame, timestamp=100.0)
    assert [p.track_id for p in result.persons] == [1, 2, 3, 4]
    for person in result.persons:
        box = person.box
        assert 0 <= box.x1 < box.x2 <= 1280 and 0 <= box.y1 < box.y2 <= 720
        assert person.helmet in (True, False, None) and person.vest in (True, False, None)


@needs_image_libs
def test_detector_follows_the_timestamp(visionkit: ModuleType, frame: Any) -> None:
    detector = visionkit.PPEDetector()
    first = {p.track_id: p for p in detector(frame, timestamp=50.0).persons}
    later = {p.track_id: p for p in detector(frame, timestamp=55.0).persons}
    assert first[2].helmet is True and later[2].helmet is False
    assert first[1].box != later[1].box


@needs_image_libs
def test_detector_answers_only_what_is_required(visionkit: ModuleType, frame: Any) -> None:
    person = visionkit.PPEDetector(require=("helmet",))(frame, timestamp=0.0).persons[0]
    assert person.helmet is True and person.vest is None


@needs_image_libs
def test_classify_persons_keeps_order_and_track_ids(visionkit: ModuleType, frame: Any) -> None:
    detector = visionkit.PPEDetector()
    detector.warmup(person_detector=False)
    found = detector(frame, timestamp=0.0).persons
    boxes = [(p.box.x1, p.box.y1, p.box.x2, p.box.y2) for p in reversed(found)] + [(0.0, 0.0, 5.0, 5.0)]
    result = detector.classify_persons(frame, boxes, track_ids=[40, 30, 20, 10, 99], timestamp=0.0)
    assert [p.track_id for p in result.persons] == [40, 30, 20, 10, 99]
    assert [(p.helmet, p.vest) for p in result.persons[:4]] == [(p.helmet, p.vest) for p in reversed(found)]
    assert (result.persons[4].helmet, result.persons[4].vest) == (None, None)  # a box over nobody


@needs_image_libs
def test_phone_needs_the_sustain_time(visionkit: ModuleType, frame: Any) -> None:
    detector = visionkit.PhoneUsageDetector(sustain_seconds=2.0)

    def at(t: float) -> Any:
        return {p.track_id: p for p in detector(frame, timestamp=1000.0 + t).persons}[3]

    assert (at(0).using_phone, at(0).kind) == (False, None)
    assert (at(7).using_phone, at(7).kind) == (False, "near_head")  # visible for 1 s
    assert (at(9).using_phone, at(9).kind) == (True, "near_head")
