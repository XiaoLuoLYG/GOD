"""Install the optional, checksum-pinned JiuwenSwarm runtime on first use."""

import hashlib
import http.client
import os
from pathlib import Path
import stat
import sys
import tempfile
from urllib.request import urlopen
import zipfile

PIN = Path(__file__).with_name("jiuwen-runtime.sha256")
MIRRORS = (
    "https://github.com/XiaoLuoLYG/GOD/releases/download/public-site-packs/",
    "https://atomgit.com/yigeluo/GOD/releases/download/public-site-packs/",
)
REQUIRED = (
    "pyproject.toml", "uv.lock", "jiuwenswarm/start_services.py", "jiuwenswarm/instance_manager/__init__.py",
    "jiuwenswarm/channels/web/frontend/package.json", "jiuwenswarm/channels/web/frontend/package-lock.json",
)


def download(archive, name, digest):
    for base in MIRRORS:
        print(f"[GOD] Downloading {name} from {base.split('/')[2]}", flush=True)
        try:
            sha = hashlib.sha256()
            with urlopen(base + name, timeout=45) as response, archive.open("wb") as out:
                while chunk := response.read(1024 * 512):
                    sha.update(chunk)
                    out.write(chunk)
                    if out.tell() > 128 * 1024 * 1024:
                        raise ValueError("unexpected archive size")
            if sha.hexdigest() == digest:
                return
            raise ValueError("SHA-256 mismatch")
        except (OSError, http.client.HTTPException, ValueError) as exc:
            print(f"[GOD] {exc}", file=sys.stderr)
    raise SystemExit("[GOD] Could not download a verified JiuwenSwarm runtime. Check the network "
                     "and retry, set RUNTIME_ROOT to a local installation, or select a different backend.")


def install(dest, digest, name):
    def ready(folder):
        return all((folder / f).is_file() for f in REQUIRED) and (folder / (".god-" + digest)).is_file()

    if ready(dest):
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as staging:
        root = Path(staging)
        archive = root / "runtime.zip"
        download(archive, name, digest)
        unpacked = root / "runtime"
        unpacked.mkdir()
        with zipfile.ZipFile(archive) as z:
            for item in z.infolist():
                path = unpacked / item.filename
                mode = item.external_attr >> 16
                if ("\\" in item.filename or ":" in item.filename or ".." in path.parts
                        or os.path.isabs(item.filename) or stat.S_ISLNK(mode)):
                    raise ValueError("Unsafe runtime archive entry")
                z.extract(item, unpacked)
                if mode & 0o111 and os.name != "nt":
                    path.chmod(0o755)
        (unpacked / (".god-" + digest)).touch()
        if not ready(unpacked):
            raise SystemExit("[GOD] Incomplete JiuwenSwarm archive")
        if dest.exists():
            if ready(dest):
                return
            dest.rename(root / "incomplete")
        try:
            unpacked.rename(dest)
        except OSError:
            if not ready(dest):
                raise
        print("[GOD] JiuwenSwarm verified and installed", flush=True)


if __name__ == "__main__":
    sha256, filename = PIN.read_text(encoding="ascii").split()
    install(PIN.parent.parent / ".god" / ("jiuwen-" + sha256[:12]), sha256, filename)
