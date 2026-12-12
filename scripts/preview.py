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
# Pin both the ordered artwork and the grid so live edits cannot silently change a recording.
REPLAYS = {
    "god-town": ("the_ville/visuals/the_ville_jan7.json",
                 "1fa040a30c7c823c4c044b9076f969bbec87bd015e48f8fad65bfdf981d3fcaf"),
    "pku-public-situation": ("pku/visuals/map.json",
                             "b3ed14729ab9018d9fd018e736010916f6f8061444ccaebc8ac8184cd1ee08ca"),
}


def assemble_map(data, slug, source, expected):
    folder = data / "replays" / slug / "map"
    manifest = json.loads((folder / "map.json").read_text(encoding="utf-8"))
    tiled = json.loads(source.read_text(encoding="utf-8"))
    tiles = tiled["tilesets"]
    if len(tiles) != len(manifest["tilesets"]):
        raise ValueError(f"{slug}: tileset count changed")
    digest = hashlib.sha256()

    def copy_image(relative, *targets, root=source.parent):
        path = (root / relative).resolve()
        if not path.is_relative_to(root) or path.suffix.lower() != ".png":
            raise ValueError(f"{slug}: invalid map image path")
        image = path.read_bytes()
        digest.update(hashlib.sha256(image).digest())
        for target in targets:
            if target.exists() and target.read_bytes() != image:
                raise ValueError(f"{slug}: conflicting image at {target}")
            target.write_bytes(image)

    (folder / "assets").mkdir(exist_ok=True)
    for index, tile in enumerate(tiles):
        item = manifest["tilesets"][index]
        target = f"assets/tileset-{index}.png"
        if tile["name"] != item["name"] or item["image_url"] != target:
            raise ValueError(f"{slug}: tileset {index} no longer matches the recording")
        copy_image(tile["image"], folder / target)
        tile["image"] = target
    if slug == "pku-public-situation":
        copy_image("preview.png", folder / "preview.png", data / "map-packs/pku/preview.png")
    # Keep old map/characters URLs without shipping a second copy of the agent pack.
    replay = json.loads((folder.parent / "manifest.json").read_text(encoding="utf-8"))
    pack = (data / "agent-packs" / replay["agent_pack"]).resolve()
    if pack.parent != (data / "agent-packs").resolve():
        raise ValueError(f"{slug}: invalid agent pack")
    (folder / "characters").mkdir(exist_ok=True)
    for sprite in manifest["character_sprites"]:
        filename = sprite["image_url"]
        if filename != f"characters/{Path(filename).name}" or "\\" in filename:
            raise ValueError(f"{slug}: invalid character path")
        digest.update(filename.encode("utf-8"))
        copy_image(filename, folder / filename, root=pack)
    grid = (json.dumps(tiled, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    digest.update(grid)
    if digest.hexdigest() != expected:
        raise ValueError(f"{slug}: map changed. Review the recording before updating its digest to {digest.hexdigest()}")
    (folder / "tiled-map.json").write_bytes(grid)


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
    parser.add_argument("--kev", action="store_true", help="open the Kev reading club instead of the original replay")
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
                replay = "kev" if args.kev else "god-town"
                url = f"http://127.0.0.1:{server.server_port}/replays/{replay}/"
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
