"""The uv image of the Dockerfile and the `uv_build` range of pyproject.toml move together (AGENTS.md section 7).

uv builds the package with its bundled backend only if its own version is inside the range. Outside the range, the
build downloads a backend that `uv.lock` does not cover.
"""

from __future__ import annotations

import json
import re
from importlib import resources

from conftest import EDGE_DIR


def _version(text: str) -> tuple[int, ...]:
    return tuple(int(part) for part in text.split("."))


def test_uv_image_is_inside_the_uv_build_range() -> None:
    dockerfile = (EDGE_DIR / "Dockerfile").read_text(encoding="utf-8")
    pyproject = (EDGE_DIR / "pyproject.toml").read_text(encoding="utf-8")
    uv_from = r"^FROM ghcr\.io/astral-sh/uv:(\d+\.\d+\.\d+)@sha256:[0-9a-f]{64} AS uv$"
    image = re.search(uv_from, dockerfile, re.MULTILINE)
    backend = re.search(r'"uv_build>=(\d+(?:\.\d+)*),<(\d+(?:\.\d+)*)"', pyproject)
    assert image is not None, "uv image with tag and digest not found in the Dockerfile"
    assert backend is not None, "uv_build range not found in pyproject.toml"
    assert _version(backend.group(1)) <= _version(image.group(1)) < _version(backend.group(2))


def test_the_image_build_never_leaves_the_lockfile() -> None:
    dockerfile = (EDGE_DIR / "Dockerfile").read_text(encoding="utf-8")
    syncs = [line for line in dockerfile.splitlines() if line.startswith("RUN uv sync")]
    assert len(syncs) == 2
    assert all("--locked" in line for line in syncs)
    # Dependencies: wheels only, no source build. Package: built without network, with the bundled backend.
    assert "--no-build" in syncs[0]
    assert "--offline" in syncs[1]


def test_the_visionkit_stand_in_never_enters_the_package_or_the_image() -> None:
    # ADR 0033: the stand-in lives in dev/, outside src/ (the wheel holds src/hss_edge only).
    assert (EDGE_DIR / "dev" / "visionkit_standin" / "visionkit" / "__init__.py").is_file()
    assert [path for path in (EDGE_DIR / "src").rglob("*") if "visionkit" in path.name or "standin" in path.name] == []
    # The image build context takes only the paths .dockerignore allows: never dev/.
    lines = [line.strip() for line in (EDGE_DIR / ".dockerignore").read_text(encoding="utf-8").splitlines()]
    assert lines[0] == "**"
    allowed = [line for line in lines if line.startswith("!")]
    assert allowed and not any("dev" in line for line in allowed)
    # hss-edge never imports visionkit nor camera-lab: it talks to the bench over HTTP only.
    for path in (EDGE_DIR / "src").rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        assert re.search(r"^\s*(?:import|from)\s+(?:visionkit|camera_lab_)", text, re.MULTILINE) is None, path


def test_the_openapi_document_ships_inside_the_package() -> None:
    # The validators of the input API load this file at run time: it must be package data, like the contract schema.
    document = resources.files("hss_edge.api").joinpath("openapi.json")
    assert document.is_file()
    assert json.loads(document.read_text(encoding="utf-8"))["info"]["version"] == "1.0.0-draft"
    assert (EDGE_DIR / "src" / "hss_edge" / "api" / "openapi.json").is_file()
    # The image build context takes all of src/, and the build backend packs every file of the module.
    lines = [line.strip() for line in (EDGE_DIR / ".dockerignore").read_text(encoding="utf-8").splitlines()]
    assert "!src/**" in lines
    pyproject = (EDGE_DIR / "pyproject.toml").read_text(encoding="utf-8")
    assert 'build-backend = "uv_build"' in pyproject and "source-exclude" not in pyproject


def test_the_input_api_uses_the_standard_library_server_only() -> None:
    # ADR 0035: no web framework. The only imports outside the standard library are the ones of the package.
    allowed = {"jsonschema"}
    for path in (EDGE_DIR / "src" / "hss_edge" / "api").glob("*.py"):
        text = path.read_text(encoding="utf-8")
        for name in re.findall(r"^(?:import|from)\s+([A-Za-z_][A-Za-z0-9_]*)", text, re.MULTILINE):
            assert name in allowed or name in STDLIB, (path.name, name)


STDLIB = {
    "__future__", "collections", "contextlib", "dataclasses", "functools", "hashlib", "hmac", "http", "importlib", "io",
    "itertools", "json", "math", "re", "socket", "socketserver", "threading", "time", "typing", "uuid",
}  # fmt: skip
