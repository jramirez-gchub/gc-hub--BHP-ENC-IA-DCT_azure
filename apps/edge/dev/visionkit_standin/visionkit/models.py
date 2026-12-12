"""Model registry calls camera-lab makes. The stand-in has no model files."""

from __future__ import annotations

REGISTRY = {
    name: None
    for name in (
        "yunet_face",
        "rfdetr_large_person",
        "rtmpose_body",
        "ppe_helmet_cls",
        "ppe_vest_cls",
        "rfdetr_nano_coco",
    )
}


def is_cached(name: str) -> bool:
    return name in REGISTRY


def model_path(name: str):
    raise FileNotFoundError(f"visionkit stand-in: no model file for {name}")
