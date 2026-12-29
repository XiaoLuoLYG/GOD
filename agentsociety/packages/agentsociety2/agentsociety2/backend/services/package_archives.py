"""Shared helpers for GOD package zip import/export."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator
from contextlib import ExitStack, contextmanager
from datetime import datetime
from hashlib import blake2b
from pathlib import Path
import re
import shutil
import stat
import tempfile
from threading import Lock
from typing import BinaryIO
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile


IGNORED_ARCHIVE_PREFIXES = ("__MACOSX/",)
_install_lock = Lock()


def destination_stamp(path: Path, *, moved_root: bool = False) -> bytes | None:
    """Fingerprint nested file versions without reading replay or asset contents."""
    try:
        root = path.lstat()
    except FileNotFoundError:
        return None

    digest = blake2b(digest_size=16)
    pending = [(path, root)]
    try:
        while pending:
            current, info = pending.pop()
            version = (
                str(current.relative_to(path)), info.st_dev, info.st_ino, info.st_mode,
                # Moving a prepared directory changes its own ctime on POSIX.
                info.st_size, info.st_mtime_ns, None if moved_root and current == path else info.st_ctime_ns,
            )
            digest.update(repr(version).encode("utf-8", "surrogatepass"))
            # lstat skips symlink targets. Junctions on Windows are reparse points.
            if stat.S_ISDIR(info.st_mode) and not (
                getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            ):
                pending.extend((child, child.lstat()) for child in sorted(current.iterdir()))
    except (FileNotFoundError, NotADirectoryError) as exc:
        raise FileExistsError("Destination changed during inspection. Preview the package again.") from exc
    return digest.digest()


InstallGuard = Callable[[Path, bytes | None], None]


def missing_dependency_targets(targets: Iterable[Path]) -> list[Path]:
    # A concurrent install may still roll back a dependency that is briefly visible.
    with _install_lock:
        return [target for target in targets if not target.exists()]


@contextmanager
def _stage_dependencies(
    dependencies: Iterable[tuple[Path, Path]],
) -> Iterator[list[tuple[Path, Path, bytes]]]:
    """Copy missing assets on their target filesystems before the final experiment check."""
    with ExitStack() as cleanup:
        prepared = []
        for source, target in dependencies:
            target.parent.mkdir(parents=True, exist_ok=True)
            work = Path(tempfile.mkdtemp(prefix=".god-install-", dir=target.parent))
            cleanup.callback(shutil.rmtree, work, ignore_errors=True)
            incoming = shutil.copytree(source, work / "incoming")
            stamp = destination_stamp(incoming, moved_root=True)
            if stamp is None:
                raise FileNotFoundError(incoming)
            prepared.append((incoming, target, stamp))
        yield prepared


def _withdraw_dependency(target: Path, staged: Path, stamp: bytes) -> None:
    # Leave a replacement or a local edit alone, even if the experiment failed to install.
    if destination_stamp(target, moved_root=True) == stamp:
        target.rename(staged)


@contextmanager
def staged_install(
    target: Path,
    *,
    overwrite: bool,
    conflict: str,
    guard: InstallGuard | None = None,
    dependencies: Iterable[tuple[Path, Path]] = (),
) -> Iterator[Path]:
    """Prepare a package on the destination filesystem before replacing an existing directory."""
    def identity() -> bytes | None:
        try:
            current = target.lstat()
        except FileNotFoundError:
            stamp = None
        else:
            if not overwrite or not stat.S_ISDIR(current.st_mode):
                raise FileExistsError(conflict)
            stamp = destination_stamp(target)
        if guard is not None:
            guard(target, stamp)
        return stamp

    original = identity()
    target.parent.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix=".god-install-", dir=target.parent))
    incoming = work / "incoming"
    previous = work / "previous"
    installed = False
    try:
        yield incoming
        # Serialize the final check and moves, never package copying or validation.
        with _stage_dependencies(dependencies) as prepared, _install_lock, ExitStack() as undo:
            if identity() != original:
                raise FileExistsError(conflict)
            for staged, destination, stamp in prepared:
                if destination.exists() or destination.is_symlink():
                    raise FileExistsError(f"Dependency already exists: {destination.name}")
                staged.rename(destination)
                undo.callback(_withdraw_dependency, destination, staged, stamp)
            if original is not None:
                target.rename(previous)
            try:
                incoming.rename(target)
                installed = True
                undo.pop_all()
            except BaseException:
                if original is not None:
                    try:
                        previous.rename(target)
                    except OSError as exc:
                        raise OSError(f"Could not restore {target}. Original package kept at {previous}") from exc
                raise
    finally:
        # If both moves failed, the backup is the user's only copy.
        if installed or not previous.exists():
            shutil.rmtree(work, ignore_errors=True)


def is_within(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def safe_extract_zip(zip_path: Path | BinaryIO, target_dir: Path) -> Path:
    target_dir.mkdir(parents=True, exist_ok=True)
    with ZipFile(zip_path) as archive:
        for member in archive.infolist():
            name = member.filename
            if member.is_dir() or any(name.startswith(prefix) for prefix in IGNORED_ARCHIVE_PREFIXES):
                continue
            if Path(name).is_absolute():
                raise ValueError(f"Archive member is absolute: {name}")
            destination = (target_dir / name).resolve()
            if not is_within(destination, target_dir):
                raise ValueError(f"Archive member escapes extract root: {name}")
            if destination.name.startswith("."):
                continue
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(member) as source, destination.open("wb") as target:
                shutil.copyfileobj(source, target)
    return target_dir


def zip_directory(source_dir: Path, zip_path: Path) -> Path:
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(zip_path, "w", ZIP_DEFLATED) as archive:
        for path in sorted(source_dir.rglob("*")):
            if path.is_dir() or path.name.startswith("."):
                continue
            archive.write(path, path.relative_to(source_dir))
    return zip_path


def temp_staging_dir(prefix: str = "god-package-") -> Path:
    return Path(tempfile.mkdtemp(prefix=prefix))


def sanitize_id(value: str, fallback: str = "package") -> str:
    safe = re.sub(r"[^A-Za-z0-9_.-]+", "-", value.strip()).strip("-._")
    return safe or fallback


def next_available_id(registry_root: Path, resource_id: str) -> str:
    safe = sanitize_id(resource_id)
    if not (registry_root / safe).exists():
        return safe
    index = 2
    while (registry_root / f"{safe}_{index}").exists():
        index += 1
    return f"{safe}_{index}"


def archive_copy_path(
    *,
    god_root: Path,
    category: str,
    resource_id: str,
    suffix: str,
) -> Path:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    safe_id = sanitize_id(resource_id)
    # A previous response for this ID may still be streaming in the same second.
    filename = f"{safe_id}-{stamp}-{uuid4().hex}-{suffix}.zip"
    target = god_root / ".god" / "exports" / category / filename
    target.parent.mkdir(parents=True, exist_ok=True)
    return target
