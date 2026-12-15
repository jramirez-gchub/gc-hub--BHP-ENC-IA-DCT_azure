from __future__ import annotations

import json
import os
import stat
from pathlib import Path
from typing import Any

import pytest

from hss_edge.log import Logger
from hss_edge.outbox import Outbox


def _put(outbox: Outbox, cls: str, data: Any = None) -> int:
    item, _ = outbox.enqueue(
        cls=cls, topic=f"gchub/v2/P-11/{cls}", qos=1, retain=False, type="t", time="2026-12-11T10:00:00Z", data=data
    )
    return item.seq


def test_enqueue_assigns_seq_and_id_once_and_persists(tmp_path: Path, log: Logger) -> None:
    outbox = Outbox(tmp_path, log)
    first = _put(outbox, "health", {"a": 1})
    second = _put(outbox, "state")
    assert (first, second) == (1, 2)
    files = sorted(path.name for path in tmp_path.iterdir())
    assert files == ["000000000001.json", "000000000002.json", "seq"]
    mode = stat.S_IMODE((tmp_path / "000000000001.json").stat().st_mode)
    assert mode == 0o600

    again = Outbox(tmp_path, log)
    assert [item.seq for item in again.items()] == [1, 2]
    assert again.items()[0].id == outbox.items()[0].id
    assert again.items()[0].data == {"a": 1}
    assert _put(again, "telemetry") == 3


def test_ack_removes_the_file_and_the_sequence_keeps_growing(tmp_path: Path, log: Logger) -> None:
    outbox = Outbox(tmp_path, log)
    seq = _put(outbox, "health")
    outbox.ack(seq)
    outbox.ack(seq)
    assert len(outbox) == 0
    assert not (tmp_path / "000000000001.json").exists()
    assert Outbox(tmp_path, log).last_seq == 1
    assert _put(Outbox(tmp_path, log), "health") == 2


def test_count_follows_each_class(tmp_path: Path, log: Logger) -> None:
    outbox = Outbox(tmp_path, log, max_items=4)
    assert (outbox.count("finding"), outbox.count("telemetry"), outbox.count("other")) == (0, 0, 0)
    first = _put(outbox, "finding")
    _put(outbox, "telemetry")
    _put(outbox, "telemetry")
    _put(outbox, "health")
    assert (outbox.count("finding"), outbox.count("telemetry"), outbox.count("health")) == (1, 2, 1)
    # The bound drops telemetry: the count follows.
    _put(outbox, "finding")
    assert (len(outbox), outbox.count("finding"), outbox.count("telemetry")) == (4, 2, 1)
    outbox.ack(first)
    outbox.ack(first)  # a second ack changes nothing
    assert (len(outbox), outbox.count("finding")) == (3, 1)
    # A restart counts what it reads back.
    again = Outbox(tmp_path, log, max_items=4)
    assert [again.count(cls) for cls in ("finding", "telemetry", "health", "evidence")] == [1, 1, 1, 0]


def test_peek_gives_the_oldest(tmp_path: Path, log: Logger) -> None:
    outbox = Outbox(tmp_path, log)
    assert outbox.peek() is None
    _put(outbox, "state")
    _put(outbox, "health")
    head = outbox.peek()
    assert head is not None
    assert head.seq == 1


def test_bound_drops_telemetry_first_then_other_classes_never_findings(tmp_path: Path, log: Logger) -> None:
    outbox = Outbox(tmp_path, log, max_items=3)
    _put(outbox, "finding")
    _put(outbox, "health")
    _put(outbox, "telemetry")
    _, dropped = outbox.enqueue(cls="finding", topic="x", qos=1, retain=False, type="t", time="t", data=None)
    assert [item.cls for item in dropped] == ["telemetry"]
    _, dropped = outbox.enqueue(cls="finding", topic="x", qos=1, retain=False, type="t", time="t", data=None)
    assert [item.cls for item in dropped] == ["health"]
    _, dropped = outbox.enqueue(cls="finding", topic="x", qos=1, retain=False, type="t", time="t", data=None)
    assert dropped == []
    assert [item.cls for item in outbox.items()] == ["finding"] * 4
    assert outbox.dropped == 2


def test_corrupt_files_are_moved_aside_and_temp_files_removed(tmp_path: Path, log_stream: Any, log: Logger) -> None:
    outbox = Outbox(tmp_path, log)
    _put(outbox, "health")
    (tmp_path / "000000000002.json").write_text("{not json", encoding="utf-8")
    bad_fields = json.loads((tmp_path / "000000000001.json").read_text(encoding="utf-8"))
    bad_fields["extra"] = 1
    (tmp_path / "000000000003.json").write_text(json.dumps(bad_fields), encoding="utf-8")
    wrong_name = json.loads((tmp_path / "000000000001.json").read_text(encoding="utf-8"))
    (tmp_path / "000000000009.json").write_text(json.dumps(wrong_name), encoding="utf-8")
    (tmp_path / "000000000004.json.tmp").write_text("half", encoding="utf-8")
    (tmp_path / "notes.txt").write_text("ignored", encoding="utf-8")

    again = Outbox(tmp_path, log)
    assert [item.seq for item in again.items()] == [1]
    assert (tmp_path / "000000000002.json.corrupt").exists()
    assert (tmp_path / "000000000003.json.corrupt").exists()
    assert (tmp_path / "000000000009.json.corrupt").exists()
    assert not (tmp_path / "000000000004.json.tmp").exists()
    assert "corrupt outbox file moved aside" in log_stream.getvalue()


def test_existing_folder_is_restricted_to_the_owner(tmp_path: Path, log: Logger) -> None:
    folder = tmp_path / "outbox"
    folder.mkdir(mode=0o777)
    folder.chmod(0o777)
    Outbox(folder, log)
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700


def test_an_open_folder_is_reported(tmp_path: Path, log_stream: Any, log: Logger) -> None:
    folder = tmp_path / "outbox"
    folder.mkdir()
    folder.chmod(0o777)
    Outbox(folder, log)
    assert "outbox folder was open to other users" in log_stream.getvalue()


def test_a_planted_link_or_pipe_is_never_loaded(tmp_path: Path, log_stream: Any, log: Logger) -> None:
    folder = tmp_path / "outbox"
    outbox = Outbox(folder, log)
    _put(outbox, "finding")
    planted = json.loads((folder / "000000000001.json").read_text(encoding="utf-8"))
    planted["seq"] = 7
    outside = tmp_path / "planted.json"
    outside.write_text(json.dumps(planted), encoding="utf-8")
    (folder / "000000000007.json").symlink_to(outside)
    os.mkfifo(folder / "000000000008.json")
    (folder / "seq").unlink()
    (folder / "seq").symlink_to(tmp_path / "planted-seq")
    (tmp_path / "planted-seq").write_text("900", encoding="ascii")

    again = Outbox(folder, log)
    assert [item.seq for item in again.items()] == [1]
    assert again.last_seq == 1
    assert (folder / "000000000007.json.corrupt").is_symlink()
    assert (folder / "000000000008.json.corrupt").exists()
    assert outside.exists()
    assert log_stream.getvalue().count("corrupt outbox file moved aside") == 2


def test_a_symlink_temp_file_is_replaced_not_followed(tmp_path: Path, log: Logger) -> None:
    victim = tmp_path / "victim.txt"
    victim.write_text("keep", encoding="utf-8")
    outbox = Outbox(tmp_path / "outbox", log)
    (tmp_path / "outbox" / "seq.tmp").symlink_to(victim)
    _put(outbox, "health")
    assert victim.read_text(encoding="utf-8") == "keep"


def test_unknown_class_is_a_programming_error(tmp_path: Path, log: Logger) -> None:
    outbox = Outbox(tmp_path, log)
    with pytest.raises(ValueError, match="class"):
        _put(outbox, "command")
