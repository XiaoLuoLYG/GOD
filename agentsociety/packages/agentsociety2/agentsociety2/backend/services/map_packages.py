"""Discovery and validation helpers for GOD pixel-town map packages."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from functools import lru_cache
import heapq
import json
import os
from pathlib import Path
import shutil
import tempfile
from typing import Any

import yaml

from agentsociety2.backend.services import package_archives


DEFAULT_MAP_ID = "the_ville"
GENERATED_MAPS_DIRNAME = "generated_maps"
MANIFEST_FILENAMES = ("map.yaml", "map.yml", "town.yaml", "town.yml", "map.json", "town.json")
REQUIRED_ROUTE_PAIRS: dict[str, tuple[tuple[str, str], ...]] = {
    "the_ville": (("park", "cafe"), ("home", "market")),
    "pku": (
        ("west_gate", "centennial_hall"),
        ("dormitory", "library"),
        ("weiming_lake", "teaching_building"),
    ),
}


@dataclass(frozen=True)
class MapValidation:
    ok: bool
    errors: tuple[str, ...] = ()
    warnings: tuple[str, ...] = ()
    issues: tuple[dict[str, str], ...] = ()

    def as_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "errors": list(self.errors),
            "warnings": list(self.warnings),
            **({"issues": list(self.issues)} if self.issues else {}),
        }


@dataclass(frozen=True)
class MapPackage:
    map_id: str
    display_name: str
    package_path: Path
    manifest_path: Path
    manifest: dict[str, Any]
    validation: MapValidation

    @property
    def tile_size(self) -> int:
        return int(self.manifest.get("tile_size") or 32)

    @property
    def locations(self) -> list[dict[str, Any]]:
        values = self.manifest.get("locations") or []
        return [item for item in values if isinstance(item, dict)]

    @property
    def interactions(self) -> list[dict[str, Any]]:
        values = self.manifest.get("interactions") or []
        return [item for item in values if isinstance(item, dict)]

    @property
    def default_location_order(self) -> list[str]:
        raw = self.manifest.get("default_location_order") or []
        return [str(item) for item in raw if str(item).strip()]


def agentsociety_root() -> Path:
    """Return the best current AgentSociety root."""

    candidates: list[Path] = []
    if os.getenv("GOD_ROOT"):
        candidates.append(Path(os.environ["GOD_ROOT"]).expanduser().resolve() / "agentsociety")

    cwd = Path.cwd().resolve()
    candidates.extend([cwd, cwd / "agentsociety"])
    candidates.extend(parent for parent in cwd.parents)

    code_root = Path(__file__).resolve()
    candidates.extend(parent for parent in code_root.parents)

    for candidate in candidates:
        if (candidate / "custom" / "maps").exists():
            return candidate

    return cwd


def maps_root(root: Path | None = None) -> Path:
    return (root or agentsociety_root()) / "custom" / "maps"


def generated_maps_root(root: Path | None = None) -> Path:
    return (root or agentsociety_root()) / "custom" / GENERATED_MAPS_DIRNAME


def map_package_roots(root: Path | None = None) -> tuple[Path, ...]:
    root = root or agentsociety_root()
    return (maps_root(root), generated_maps_root(root))


@lru_cache(maxsize=8)
def _parse_map_yaml(text: str) -> Any:
    return yaml.safe_load(text)


def _load_structured(path: Path) -> dict[str, Any]:
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() in {".yaml", ".yml"}:
        # Replay requests share the same small manifest. Key by content so edits
        # take effect immediately, and keep each caller's nested data independent.
        data = deepcopy(_parse_map_yaml(text)) if len(text) <= 128 * 1024 else yaml.safe_load(text)
    else:
        data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError(f"Expected object in map manifest: {path}")
    return data


def _is_generated_manifest_path(manifest_path: Path) -> bool:
    return GENERATED_MAPS_DIRNAME in manifest_path.resolve().parts


def _generated_route_location_ids(manifest: dict[str, Any], location_ids: set[str]) -> list[str]:
    raw_order = manifest.get("default_location_order")
    if isinstance(raw_order, list):
        ordered = [str(item) for item in raw_order if str(item).strip()]
        if ordered:
            return ordered
    spawn_points = manifest.get("spawn_points")
    if isinstance(spawn_points, list):
        ordered = [
            str(item.get("location_id"))
            for item in spawn_points
            if isinstance(item, dict) and str(item.get("location_id") or "").strip()
        ]
        if ordered:
            return list(dict.fromkeys(ordered))
    locations = manifest.get("locations")
    if isinstance(locations, list):
        ordered = [
            str(item.get("id"))
            for item in locations
            if isinstance(item, dict)
            and str(item.get("id") or "").strip()
            and str(item.get("id")) in location_ids
        ]
        if ordered:
            return ordered
    return sorted(location_ids)


def _has_walkable_route(
    start: tuple[int, int],
    goal: tuple[int, int],
    walkable: set[tuple[int, int]],
    width: int,
    height: int,
) -> bool:
    if start not in walkable or goal not in walkable:
        return False

    frontier: list[tuple[int, tuple[int, int]]] = [(0, start)]
    cost_so_far: dict[tuple[int, int], int] = {start: 0}
    while frontier:
        _, current = heapq.heappop(frontier)
        if current == goal:
            return True
        x, y = current
        for neighbor in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if not (0 <= neighbor[0] < width and 0 <= neighbor[1] < height and neighbor in walkable):
                continue
            next_cost = cost_so_far[current] + 1
            if neighbor in cost_so_far and cost_so_far[neighbor] <= next_cost:
                continue
            cost_so_far[neighbor] = next_cost
            priority = next_cost + abs(goal[0] - neighbor[0]) + abs(goal[1] - neighbor[1])
            heapq.heappush(frontier, (priority, neighbor))
    return False


def is_within(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def safe_resolve(base: Path, raw: str, package_root: Path) -> Path:
    path = Path(raw).expanduser()
    resolved = path if path.is_absolute() else (base / path).resolve()
    if not is_within(resolved, package_root):
        raise ValueError(f"Map package resource escapes package root: {raw}")
    return resolved


def _manifest_path_for_dir(path: Path) -> Path | None:
    for filename in MANIFEST_FILENAMES:
        candidate = path / filename
        if candidate.exists() and candidate.is_file():
            return candidate
    return None


def find_manifest_path(requested: str, root: Path) -> Path | None:
    """Look up an exact map ID without falling back to the default map."""
    for root_path in map_package_roots(root):
        direct_dir = root_path / requested
        direct_manifest = _manifest_path_for_dir(direct_dir)
        if direct_manifest:
            return direct_manifest.resolve()

    for root_path in map_package_roots(root):
        for package_dir in sorted(root_path.iterdir() if root_path.exists() else []):
            if not package_dir.is_dir() or package_dir.name.startswith(("_", ".")):
                continue
            manifest_path = _manifest_path_for_dir(package_dir)
            if not manifest_path:
                continue
            try:
                manifest = _load_structured(manifest_path)
            except Exception:
                continue
            if str(manifest.get("map_id") or package_dir.name) == requested:
                return manifest_path.resolve()

    return None


def resolve_manifest_path(map_id: str | None = None, root: Path | None = None) -> Path:
    root = root or agentsociety_root()
    requested = str(map_id or DEFAULT_MAP_ID).strip() or DEFAULT_MAP_ID
    manifest = find_manifest_path(requested, root)
    if manifest is not None:
        return manifest
    if requested != DEFAULT_MAP_ID:
        return resolve_manifest_path(DEFAULT_MAP_ID, root)

    raise FileNotFoundError(f"No map package manifest found for map_id={requested!r}")


def tiled_map_path(package: MapPackage) -> Path:
    raw = str(package.manifest.get("tiled_map_path") or "visuals/map.json")
    return safe_resolve(package.manifest_path.parent, raw, package.package_path)


def load_tiled_map(package: MapPackage) -> tuple[Path, dict[str, Any]]:
    path = tiled_map_path(package)
    return path, _load_structured(path)


def tileset_image_path(
    package: MapPackage, tileset_index: int, *, tiled_map: dict[str, Any] | None = None,
) -> Path:
    map_path = tiled_map_path(package)
    if tiled_map is None:
        tiled_map = _load_structured(map_path)
    tilesets = tiled_map.get("tilesets", []) or []
    if tileset_index < 0 or tileset_index >= len(tilesets):
        raise IndexError("Tileset not found")
    tileset = tilesets[tileset_index]
    if not isinstance(tileset, dict) or not tileset.get("image"):
        raise FileNotFoundError("Tileset image not found")
    return safe_resolve(map_path.parent, str(tileset["image"]), package.package_path)


def character_root_path(package: MapPackage) -> Path | None:
    raw = str(package.manifest.get("character_root") or "characters").strip()
    if not raw:
        return None
    path = safe_resolve(package.manifest_path.parent, raw, package.package_path)
    return path if path.exists() and path.is_dir() else None


def character_sprites(package: MapPackage) -> list[dict[str, Any]]:
    root = character_root_path(package)
    if root is None:
        return []
    return [
        {
            "name": path.stem,
            "filename": path.name,
            "frame_width": int(package.manifest.get("character_frame_width") or package.tile_size),
            "frame_height": int(package.manifest.get("character_frame_height") or package.tile_size),
        }
        for path in sorted(root.glob("*.png"))
        if path.is_file()
    ]


def character_sprite_path(package: MapPackage, character_name: str) -> Path:
    root = character_root_path(package)
    if root is None:
        raise FileNotFoundError("Map package has no character sprites")
    safe_name = Path(character_name).name
    for candidate in (root / safe_name, root / f"{safe_name}.png"):
        resolved = candidate.resolve()
        if is_within(resolved, root) and resolved.exists() and resolved.is_file():
            return resolved
    raise FileNotFoundError(f"Character sprite not found: {character_name}")


def location_asset_path(package: MapPackage, location_id: str) -> Path:
    requested = str(location_id)
    for location in package.locations:
        if str(location.get("id") or "") != requested:
            continue
        visual_asset = str(location.get("visual_asset") or "").strip()
        if not visual_asset:
            raise FileNotFoundError("Location has no visual asset")
        return safe_resolve(package.manifest_path.parent, visual_asset, package.package_path)
    raise FileNotFoundError(f"Location not found: {location_id}")


def validate_manifest_path(manifest_path: Path) -> MapValidation:
    errors: list[str] = []
    warnings: list[str] = []
    issues: list[dict[str, str]] = []

    def report(group: str, message: str, **context: str) -> None:
        # Preserve the CLI's human-readable errors in the same order as the UI targets.
        errors.append(message)
        issues.append({"group": group, **context})

    manifest_path = manifest_path.resolve()
    package_root = manifest_path.parent

    try:
        manifest = _load_structured(manifest_path)
    except Exception as exc:
        report("manifest", f"manifest could not be read: {exc}", field="map.yaml")
        return MapValidation(False, tuple(errors), issues=tuple(issues))
    is_generated_package = _is_generated_manifest_path(manifest_path)

    for key in ("map_id", "display_name", "tile_size", "tiled_map_path", "locations"):
        if key not in manifest or manifest.get(key) in (None, ""):
            report("manifest", f"missing required field: {key}", field=key)
    map_id = str(manifest.get("map_id") or package_root.name)

    try:
        map_path = safe_resolve(package_root, str(manifest.get("tiled_map_path") or "visuals/map.json"), package_root)
    except ValueError as exc:
        report("assets", str(exc), field="tiled_map_path")
        map_path = package_root / "__invalid__.json"

    tiled_map: dict[str, Any] = {}
    if not map_path.exists():
        report("assets", f"tiled_map_path missing: {map_path}", field="tiled_map_path")
    else:
        try:
            tiled_map = _load_structured(map_path)
        except Exception as exc:
            report("assets", f"tiled map could not be read: {exc}", field="tiled_map_path")

    if not tiled_map:
        if not errors:
            report("manifest", "Tiled map is empty", field="tiled_map_path")
        return MapValidation(False, tuple(errors), tuple(warnings), tuple(issues))

    def dimension(value: Any, key: str) -> int:
        try:
            number = int(str(value))
        except ValueError:
            number = 0
        if number <= 0:
            report("manifest", f"{key} must be a positive integer", field=key)
            return 0
        return number

    width = dimension(tiled_map.get("width"), "width")
    height = dimension(tiled_map.get("height"), "height")
    if not width or not height:
        return MapValidation(False, tuple(errors), tuple(warnings), tuple(issues))

    if str(tiled_map.get("orientation") or "orthogonal") != "orthogonal":
        report("manifest", "v1 map packages support only orthogonal Tiled maps", field="orientation")
    tilewidth = dimension(tiled_map["tilewidth"], "tilewidth") if "tilewidth" in tiled_map else 0
    tileheight = dimension(tiled_map["tileheight"], "tileheight") if "tileheight" in tiled_map else 0
    tile_size = dimension(manifest.get("tile_size"), "tile_size")
    if tilewidth and tileheight and tile_size and (tilewidth != tile_size or tileheight != tile_size):
        warnings.append(f"manifest tile_size {tile_size} differs from tiled map {tilewidth}x{tileheight}")

    collisions = next(
        (
            layer
            for layer in tiled_map.get("layers", []) or []
            if isinstance(layer, dict)
            and layer.get("name") == "Collisions"
            and layer.get("type") == "tilelayer"
        ),
        None,
    )
    walkable: set[tuple[int, int]] = set()
    if not collisions or not isinstance(collisions.get("data"), list):
        report("collisions", "tiled map must include a tile layer named Collisions", field="Collisions")
    elif len(collisions["data"]) != width * height:
        report("collisions", "Collisions layer must have one value per map tile", field="Collisions")
    else:
        for index, gid in enumerate(collisions["data"]):
            try:
                empty = int(gid or 0) == 0
            except (TypeError, ValueError, OverflowError):
                report("collisions", f"invalid Collisions cell at index {index}", field=f"Collisions[{index}]")
                break
            if empty:
                walkable.add((index % width, index // width))

    for index, tileset in enumerate(tiled_map.get("tilesets", []) or []):
        if not isinstance(tileset, dict) or not tileset.get("image"):
            continue
        try:
            image_path = safe_resolve(map_path.parent, str(tileset["image"]), package_root)
        except ValueError as exc:
            report("assets", f"tileset[{index}] {exc}", field=f"tileset[{index}]")
            continue
        if not image_path.exists() or not image_path.is_file():
            report("assets", f"tileset[{index}] image missing: {image_path}", field=f"tileset[{index}]")

    locations = manifest.get("locations") or []
    if not isinstance(locations, list) or not locations:
        report("manifest", "locations must be a non-empty list", field="locations")
        locations = []
    location_ids: set[str] = set()
    location_anchors: dict[str, tuple[int, int]] = {}
    for item in locations:
        if not isinstance(item, dict):
            report("manifest", f"invalid location entry: {item!r}", field="locations")
            continue
        location_id = str(item.get("id") or "").strip()
        if not location_id:
            report("manifest", f"location missing id: {item!r}", field="locations")
            continue
        if location_id in location_ids:
            report("manifest", f"duplicate location id: {location_id}", location_id=location_id, field="id")
        location_ids.add(location_id)
        anchor = item.get("anchor_tile") or {}
        try:
            x = int(anchor["x"])
            y = int(anchor["y"])
        except Exception:
            report("anchors", f"location {location_id} missing integer anchor_tile", location_id=location_id)
            continue
        if x < 0 or y < 0 or x >= width or y >= height:
            report("anchors", f"location {location_id} anchor out of bounds: ({x}, {y})", location_id=location_id)
        elif collisions and (x, y) not in walkable:
            message = f"location {location_id} anchor is not walkable: ({x}, {y})"
            if is_generated_package:
                report("collisions", f"generated map {message}", location_id=location_id, code="blocked")
            else:
                warnings.append(message)
        else:
            location_anchors[location_id] = (x, y)
        visual_asset = str(item.get("visual_asset") or "").strip()
        if visual_asset:
            try:
                visual_path = safe_resolve(package_root, visual_asset, package_root)
            except ValueError as exc:
                report("assets", f"location {location_id} {exc}", location_id=location_id, field="visual_asset")
                continue
            if not visual_path.exists() or not visual_path.is_file():
                report(
                    "assets", f"location {location_id} visual_asset missing: {visual_path}",
                    location_id=location_id, field="visual_asset",
                )

    if walkable and width > 0 and height > 0:
        for start_id, goal_id in REQUIRED_ROUTE_PAIRS.get(map_id, ()):
            start = location_anchors.get(start_id)
            goal = location_anchors.get(goal_id)
            if start is None or goal is None:
                report(
                    "routes", f"required route {start_id}->{goal_id} references unknown location",
                    location_id=start_id, target_id=goal_id,
                )
            elif not _has_walkable_route(start, goal, walkable, width, height):
                report(
                    "routes", f"required route {start_id}->{goal_id} is not reachable",
                    location_id=start_id, target_id=goal_id,
                )
        if is_generated_package:
            route_ids = _generated_route_location_ids(manifest, location_ids)
            if len(route_ids) > 1:
                start_id = route_ids[0]
                start = location_anchors.get(start_id)
                for goal_id in route_ids[1:]:
                    goal = location_anchors.get(goal_id)
                    if start is None or goal is None:
                        report(
                            "routes", f"generated route {start_id}->{goal_id} references unknown location",
                            location_id=start_id, target_id=goal_id,
                        )
                    elif not _has_walkable_route(start, goal, walkable, width, height):
                        report(
                            "routes", f"generated route {start_id}->{goal_id} is not reachable",
                            location_id=start_id, target_id=goal_id,
                        )

    interactions = manifest.get("interactions") or []
    if not isinstance(interactions, list):
        report("interactions", "interactions must be a list", field="interactions")
        interactions = []
    interaction_ids: set[str] = set()
    for item in interactions:
        if not isinstance(item, dict):
            report("interactions", f"invalid interaction entry: {item!r}", field="interactions")
            continue
        interaction_id = str(item.get("id") or "").strip()
        if not interaction_id:
            report("interactions", f"interaction missing id: {item!r}", field="id")
            continue
        if interaction_id in interaction_ids:
            report("interactions", f"duplicate interaction id: {interaction_id}", interaction_id=interaction_id)
        interaction_ids.add(interaction_id)
        for location_id in item.get("allowed_location_ids", []) or []:
            if str(location_id) not in location_ids:
                report(
                    "interactions", f"interaction {interaction_id} references unknown location: {location_id}",
                    location_id=str(location_id), interaction_id=interaction_id,
                )

    for item in locations:
        if not isinstance(item, dict):
            continue
        location_id = str(item.get("id") or "").strip()
        for interaction_id in item.get("interaction_ids", []) or []:
            if str(interaction_id) not in interaction_ids:
                report(
                    "interactions", f"location {location_id} references unknown interaction: {interaction_id}",
                    location_id=location_id, interaction_id=str(interaction_id),
                )

    char_root = str(manifest.get("character_root") or "").strip()
    if char_root:
        try:
            root = safe_resolve(package_root, char_root, package_root)
        except ValueError as exc:
            report("assets", str(exc), field="character_root")
        else:
            if not root.exists() or not root.is_dir():
                warnings.append(f"character_root missing: {root}")
            elif not any(root.glob("*.png")):
                warnings.append(f"character_root has no role walking image PNGs: {root}")

    return MapValidation(not errors, tuple(errors), tuple(warnings), tuple(issues))


def load_map_package_by_manifest(manifest_path: Path) -> MapPackage:
    manifest_path = manifest_path.resolve()
    manifest = _load_structured(manifest_path)
    map_id = str(manifest.get("map_id") or manifest_path.parent.name)
    display_name = str(manifest.get("display_name") or map_id)
    return MapPackage(
        map_id=map_id,
        display_name=display_name,
        package_path=manifest_path.parent,
        manifest_path=manifest_path,
        manifest=manifest,
        validation=validate_manifest_path(manifest_path),
    )


def load_map_package(map_id: str | None = None, root: Path | None = None) -> MapPackage:
    return load_map_package_by_manifest(resolve_manifest_path(map_id, root))


def list_map_packages(root: Path | None = None) -> list[MapPackage]:
    root = root or agentsociety_root()
    found: list[MapPackage] = []
    seen: set[str] = set()
    for root_path in map_package_roots(root):
        if not root_path.exists():
            continue
        for package_dir in sorted(root_path.iterdir()):
            if not package_dir.is_dir() or package_dir.name.startswith(("_", ".")):
                continue
            manifest_path = _manifest_path_for_dir(package_dir)
            if not manifest_path:
                continue
            try:
                package = load_map_package_by_manifest(manifest_path)
                if package.map_id in seen:
                    continue
                seen.add(package.map_id)
                found.append(package)
            except Exception:
                validation = validate_manifest_path(manifest_path)
                if package_dir.name in seen:
                    continue
                seen.add(package_dir.name)
                found.append(
                    MapPackage(
                        map_id=package_dir.name,
                        display_name=package_dir.name,
                        package_path=package_dir,
                        manifest_path=manifest_path,
                        manifest={},
                        validation=validation,
                    )
                )
    return found


def export_map_pack(package: MapPackage, zip_path: Path) -> Path:
    return package_archives.zip_directory(package.package_path, zip_path)


def import_map_pack_zip(
    zip_path: Path,
    *,
    root: Path | None = None,
    requested_map_id: str | None = None,
    overwrite: bool = False,
    guard: package_archives.InstallGuard | None = None,
) -> MapPackage:
    from dataclasses import replace

    root = root or agentsociety_root()
    with tempfile.TemporaryDirectory(prefix="god-map-pack-") as temp:
        extracted = package_archives.safe_extract_zip(zip_path, Path(temp))
        manifest_path = _find_manifest_in_extracted_root(extracted)
        if manifest_path is None:
            raise ValueError("MapPack archive must contain map.yaml or a compatible map manifest")
        package = load_map_package_by_manifest(manifest_path)
        if not package.validation.ok:
            raise ValueError(f"Imported MapPack is invalid: {package.validation.errors}")
        map_id = package_archives.sanitize_id(requested_map_id or package.map_id, "map")
        target = maps_root(root) / map_id
        with package_archives.staged_install(
            target, overwrite=overwrite, guard=guard, conflict=f"MapPack already exists: {map_id}",
        ) as incoming:
            shutil.copytree(package.package_path, incoming)
            _rewrite_manifest_map_id(incoming, map_id)
            # Required routes can depend on the ID chosen during import.
            package = load_map_package_by_manifest(incoming / manifest_path.name)
            if not package.validation.ok:
                raise ValueError(f"Imported MapPack is invalid: {package.validation.errors}")
    target = target.resolve()
    warnings = tuple(
        message.replace(str(package.package_path), str(target)) for message in package.validation.warnings
    )
    return replace(
        package, package_path=target, manifest_path=target / manifest_path.name,
        validation=replace(package.validation, warnings=warnings),
    )


def _find_manifest_in_extracted_root(root: Path) -> Path | None:
    direct = _manifest_path_for_dir(root)
    if direct is not None:
        return direct
    candidates = [
        manifest
        for child in root.iterdir()
        if child.is_dir()
        for manifest in [_manifest_path_for_dir(child)]
        if manifest is not None
    ]
    return candidates[0] if len(candidates) == 1 else None


def _rewrite_manifest_map_id(package_path: Path, map_id: str) -> None:
    manifest_path = _manifest_path_for_dir(package_path)
    if manifest_path is None:
        return
    manifest = _load_structured(manifest_path)
    manifest["map_id"] = map_id
    manifest.setdefault("display_name", map_id)
    localized = manifest.get("localized")
    if isinstance(localized, dict):
        for locale_values in localized.values():
            if isinstance(locale_values, dict):
                locale_values.setdefault("display_name", manifest.get("display_name") or map_id)
    if manifest_path.suffix.lower() in {".yaml", ".yml"}:
        manifest_path.write_text(yaml.safe_dump(manifest, allow_unicode=True, sort_keys=False), encoding="utf-8")
    else:
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def relative_manifest_path(package: MapPackage, root: Path | None = None) -> str:
    root = root or agentsociety_root()
    try:
        return package.manifest_path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return str(package.manifest_path)


def localized_metadata(value: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(value, dict):
        return {}
    localized: dict[str, dict[str, Any]] = {}
    for locale, fields in value.items():
        if not isinstance(fields, dict):
            continue
        localized[str(locale)] = {str(key): item for key, item in fields.items()}
    return localized


def _is_generated_map_package(package: MapPackage, root: Path | None = None) -> bool:
    root = root or agentsociety_root()
    try:
        package.package_path.resolve().relative_to(generated_maps_root(root).resolve())
        return True
    except ValueError:
        return False


def _public_display_name(package: MapPackage, root: Path | None = None) -> str:
    if _is_generated_map_package(package, root):
        return package.map_id
    return package.display_name


def _public_localized_metadata(package: MapPackage, root: Path | None = None) -> dict[str, dict[str, Any]]:
    localized = localized_metadata(package.manifest.get("localized"))
    if _is_generated_map_package(package, root):
        localized = {locale: dict(fields) for locale, fields in localized.items()}
        for locale in ("en", "zh"):
            localized.setdefault(locale, {})["display_name"] = package.map_id
    return localized


def map_package_summary(package: MapPackage, root: Path | None = None) -> dict[str, Any]:
    return {
        "map_id": package.map_id,
        "display_name": _public_display_name(package, root),
        "localized": _public_localized_metadata(package, root),
        "package_path": str(package.package_path),
        "manifest_path": str(package.manifest_path),
        "manifest_config_path": relative_manifest_path(package, root),
        "tile_size": package.tile_size,
        "location_count": len(package.locations),
        "interaction_count": len(package.interactions),
        "locations": package.locations,
        "interactions": package.interactions,
        "default_location_order": package.default_location_order,
        "character_count": len(character_sprites(package)),
        "validation_status": package.validation.as_dict(),
    }
