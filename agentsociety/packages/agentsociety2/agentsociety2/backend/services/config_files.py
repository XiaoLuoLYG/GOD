"""Atomic writes shared by the setup and experiment editors."""

import os
import stat
import tempfile
from pathlib import Path

from fastapi import HTTPException


def write_config_text(config_path: Path, content: str) -> None:
    """Publish only a complete file, keeping existing access permissions."""
    try:
        try:
            mode = stat.S_IMODE(config_path.stat().st_mode)
        except FileNotFoundError:
            mode = None
        # Replacing a file can otherwise bypass its read-only permissions.
        if mode is not None and ((mode & 0o222) == 0 or not os.access(config_path, os.W_OK)):
            raise HTTPException(status_code=403, detail=f"{config_path.name} is read-only.")

        fd, pending = tempfile.mkstemp(dir=config_path.parent, prefix=".god-config-", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            if mode is not None:
                os.chmod(pending, mode)
            os.replace(pending, config_path)
        finally:
            Path(pending).unlink(missing_ok=True)
    except OSError as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Could not save {config_path.name}. Check disk space and permissions, then retry.",
        ) from exc
