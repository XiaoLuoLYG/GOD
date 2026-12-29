from __future__ import annotations

from pathlib import Path
from zipfile import ZipFile

import pytest

from agentsociety2.backend.services import package_archives


def test_safe_extract_rejects_path_traversal(tmp_path: Path) -> None:
    archive_path = tmp_path / "bad.zip"
    with ZipFile(archive_path, "w") as archive:
        archive.writestr("../escape.txt", "nope")

    with pytest.raises(ValueError, match="escapes extract root"):
        package_archives.safe_extract_zip(archive_path, tmp_path / "out")


def test_safe_extract_ignores_platform_metadata(tmp_path: Path) -> None:
    archive_path = tmp_path / "meta.zip"
    with ZipFile(archive_path, "w") as archive:
        archive.writestr("__MACOSX/._map.yaml", "metadata")
        archive.writestr("map.yaml", "map_id: demo\n")

    extracted = package_archives.safe_extract_zip(archive_path, tmp_path / "out")

    assert (extracted / "map.yaml").exists()
    assert not (extracted / "__MACOSX").exists()


@pytest.mark.parametrize("restore_fails", [False, True])
def test_install_rename_failure_keeps_the_only_copy_of_the_original(monkeypatch, tmp_path, restore_fails):
    target = tmp_path / "demo"
    target.mkdir()
    (target / "old.txt").write_bytes(b"original")
    rename = Path.rename

    def fail_install(path, dest):
        if dest == target and (restore_fails or (path / "new.txt").exists()):
            raise OSError("rename interrupted")
        return rename(path, dest)

    monkeypatch.setattr(Path, "rename", fail_install)
    with pytest.raises(OSError) as error:
        with package_archives.staged_install(target, overwrite=True, conflict="taken") as package:
            package.mkdir()
            (package / "new.txt").write_bytes(b"replacement")
    if restore_fails:
        backup, = tmp_path.rglob("old.txt")
        assert backup.read_bytes() == b"original"
        assert str(backup.parent) in str(error.value)
    else:
        assert (target / "old.txt").read_bytes() == b"original"
        assert list(tmp_path.iterdir()) == [target]


def test_staged_install_rechecks_destination_before_commit(tmp_path):
    target = tmp_path / "demo"
    with pytest.raises(FileExistsError, match="taken"):
        with package_archives.staged_install(target, overwrite=True, conflict="taken") as package:
            package.mkdir()
            target.mkdir()
            (target / "other.txt").write_bytes(b"another import")
    assert (target / "other.txt").read_bytes() == b"another import"
    assert list(tmp_path.iterdir()) == [target]


@pytest.mark.parametrize("edit", ["replace", "update", "wal"])
def test_staged_install_preserves_nested_changes_during_copy(tmp_path, edit):
    target = tmp_path / "demo"
    inner = target / "run"
    inner.mkdir(parents=True)
    file = inner / "sqlite.db"
    file.write_bytes(b"before")
    with pytest.raises(FileExistsError, match="taken"):
        with package_archives.staged_install(target, overwrite=True, conflict="taken") as incoming:
            incoming.mkdir()
            if edit == "replace":
                draft = inner / "new"
                draft.write_bytes(b"edited")
                draft.replace(file)
            elif edit == "update":
                file.write_bytes(b"updated frame")
            else:
                file = inner / "sqlite.db-wal"
                file.write_bytes(b"pending")
    assert file.read_bytes() in (b"edited", b"updated frame", b"pending")
    assert list(tmp_path.iterdir()) == [target]


def test_staged_install_never_replaces_a_regular_file(tmp_path):
    target = tmp_path / "town"
    target.write_bytes(b"existing file")
    with pytest.raises(FileExistsError):
        with package_archives.staged_install(target, overwrite=True, conflict="taken"):
            pytest.fail("unexpected install")
    assert target.read_bytes() == b"existing file"


def test_next_available_id_uses_numeric_suffix(tmp_path: Path) -> None:
    root = tmp_path / "registry"
    (root / "town").mkdir(parents=True)
    (root / "town_2").mkdir()

    assert package_archives.next_available_id(root, "town") == "town_3"


def test_archive_copy_path_creates_scoped_export_dir(tmp_path: Path) -> None:
    target = package_archives.archive_copy_path(
        god_root=tmp_path,
        category="maps",
        resource_id="town",
        suffix="map-pack",
    )

    assert target.parent == tmp_path / ".god" / "exports" / "maps"
    assert target.name.endswith("-map-pack.zip")
    assert "town" in target.name
