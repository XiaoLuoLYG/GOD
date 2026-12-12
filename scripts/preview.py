"""Build or preview the recorded public experiments with Python's standard library."""

import argparse
from functools import partial
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import tempfile
import webbrowser


ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "docs/site"
MAPS = ROOT / "agentsociety/custom/maps"
# Pin the recorded artwork, in Tiled order, so a live map edit cannot change a replay silently.
REPLAYS = {
    "god-town": ("the_ville/visuals/the_ville_jan7.json",
                 "d0d7a8efb427821047c4b116a2ff5e4324829134949568507cc3b7b2e742ed92"),
    "pku-public-situation": ("pku/visuals/map.json",
                             "9a21a506a1121403b9e89dc8659bcee6587c1afb27e48be21506ba15fbeb054e"),
}


def assemble_map(data, slug, source, expected):
    folder = data / "replays" / slug / "map"
    manifest = json.loads((folder / "map.json").read_text(encoding="utf-8"))
    recorded = json.loads((folder / "tiled-map.json").read_text(encoding="utf-8"))["tilesets"]
    tiles = json.loads(source.read_text(encoding="utf-8"))["tilesets"]
    if len(tiles) != len(recorded) or len(tiles) != len(manifest["tilesets"]):
        raise ValueError(f"{slug}: tileset count changed")
    digest = hashlib.sha256()

    def copy_image(relative, *targets):
        path = (source.parent / relative).resolve()
        if not path.is_relative_to(source.parent) or path.suffix.lower() != ".png":
            raise ValueError(f"{slug}: invalid map image path")
        image = path.read_bytes()
        digest.update(hashlib.sha256(image).digest())
        for target in targets:
            if target.exists() and target.read_bytes() != image:
                raise ValueError(f"{slug}: conflicting image at {target}")
            target.write_bytes(image)

    (folder / "assets").mkdir(exist_ok=True)
    for index, tile in enumerate(tiles):
        exported = recorded[index]
        item = manifest["tilesets"][index]
        target = f"assets/tileset-{index}.png"
        if not (tile["name"] == exported["name"] == item["name"]
                and exported["image"] == item["image_url"] == target):
            raise ValueError(f"{slug}: tileset {index} no longer matches the recording")
        copy_image(tile["image"], folder / target)
    if slug == "pku-public-situation":
        copy_image("preview.png", folder / "preview.png", data / "map-packs/pku/preview.png")
    if digest.hexdigest() != expected:
        raise ValueError(f"{slug}: artwork changed. Review the recording before updating its digest to {digest.hexdigest()}")


def build(destination):
    if destination.resolve().is_relative_to(SITE):
        raise ValueError("Choose a new directory outside docs/site")

    def ignore(folder, names):
        return [name for name in names if name.startswith(".") or name.endswith((".zip", ".log"))
                or name == "downloads" or (Path(folder) / name).is_symlink()]

    shutil.copytree(SITE, destination, ignore=ignore)
    for slug, (source, digest) in REPLAYS.items():
        assemble_map(destination / "public-data", slug, MAPS / source, digest)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build", type=Path, metavar="DIR", help="write a new static site directory and exit")
    parser.add_argument("--port", type=int, default=0, help="local port (default: choose a free port)")
    parser.add_argument("--no-browser", action="store_true", help="print the local address without opening it")
    args = parser.parse_args()
    try:
        if args.build:
            build(args.build)
            return
        with tempfile.TemporaryDirectory(prefix="god-preview-") as temp:
            site = Path(temp) / "site"
            build(site)
            handler = partial(SimpleHTTPRequestHandler, directory=str(site))
            with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
                url = f"http://127.0.0.1:{server.server_port}/replays/god-town/"
                print(f"GOD replay  {url}\nPress Ctrl+C to stop.", flush=True)
                if not args.no_browser:
                    webbrowser.open(url)
                server.serve_forever()
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"Cannot prepare the replay: {error}\n")


if __name__ == "__main__":
    main()
