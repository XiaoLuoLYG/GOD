import json
from functools import partial
import heapq
from io import BytesIO
from pathlib import Path
import tempfile
from zipfile import ZipFile

import anyio
import pytest
import yaml
from fastapi import FastAPI
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from agentsociety2.backend.routers import god_setup, map_packs, map_studio
from agentsociety2.backend.routers.map_studio import (
    CollisionEdit,
    MapDraftCreateRequest,
    MapDraftPatchRequest,
    PublishDraftRequest,
)
from agentsociety2.backend.services import map_generation


def _configure_tmp_god(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("GOD_ROOT", str(tmp_path))
    monkeypatch.setenv("GOD_ENV_FILE", str(tmp_path / ".env"))
    monkeypatch.setenv("LIVE_WORKSPACE_PATH", str(tmp_path / "quick_experiments"))
    for key in (
        "GOD_EXPERIMENT",
        "GOD_EXPERIMENT_RUN",
        "GOD_MAP_ID",
        "GOD_SETUP_MODE",
        "IMAGE_GEN_API_KEY",
        "IMAGE_GEN_API_BASE",
        "IMAGE_GEN_MODEL_NAME",
        "IMAGE_GEN_PROVIDER",
    ):
        monkeypatch.delenv(key, raising=False)


def _write_default_map_root(tmp_path: Path) -> None:
    maps_root = tmp_path / "agentsociety" / "custom" / "maps" / "the_ville"
    (maps_root / "visuals").mkdir(parents=True)
    (maps_root / "visuals" / "map.json").write_text(
        json.dumps(
            {
                "type": "map",
                "orientation": "orthogonal",
                "width": 4,
                "height": 4,
                "tilewidth": 32,
                "tileheight": 32,
                "tilesets": [],
                "layers": [
                    {"name": "Ground", "type": "tilelayer", "width": 4, "height": 4, "data": [0] * 16},
                    {"name": "Collisions", "type": "tilelayer", "width": 4, "height": 4, "data": [0] * 16},
                ],
            }
        ),
        encoding="utf-8",
    )
    (maps_root / "map.yaml").write_text(
        "\n".join(
            [
                "schema_version: 1",
                "map_id: the_ville",
                "display_name: The Ville",
                "tiled_map_path: visuals/map.json",
                "tile_size: 32",
                "locations:",
                "- id: plaza",
                "  name: Plaza",
                "  anchor_tile: {x: 1, y: 1}",
                "  interaction_ids: [wait]",
                "interactions:",
                "- id: wait",
                "  name: Wait",
                "  allowed_location_ids: [plaza]",
                "",
            ]
        ),
        encoding="utf-8",
    )


def _map_image_bytes() -> bytes:
    image = Image.new("RGB", (896, 640), (22, 28, 38))
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, 896, 640), fill=(28, 38, 52))
    draw.ellipse((80, 80, 380, 320), fill=(86, 94, 110))
    draw.rectangle((404, 70, 486, 360), fill=(78, 184, 206))
    draw.rectangle((0, 300, 896, 350), fill=(188, 198, 210))
    draw.rectangle((420, 0, 470, 640), fill=(188, 198, 210))
    return map_generation.encode_png_bytes(image)


def _walkable_tiles(collision_data: list[int]) -> set[tuple[int, int]]:
    return {
        (index % map_generation.MAP_WIDTH, index // map_generation.MAP_WIDTH)
        for index, value in enumerate(collision_data)
        if int(value or 0) == 0
    }


def _has_route(
    start: tuple[int, int],
    goal: tuple[int, int],
    walkable: set[tuple[int, int]],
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
            if neighbor not in walkable:
                continue
            next_cost = cost_so_far[current] + 1
            if next_cost >= cost_so_far.get(neighbor, 10**9):
                continue
            cost_so_far[neighbor] = next_cost
            priority = next_cost + abs(goal[0] - neighbor[0]) + abs(goal[1] - neighbor[1])
            heapq.heappush(frontier, (priority, neighbor))
    return False


def test_publish_preview_preserves_existing_packages_and_declared_ids(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    root = tmp_path / "agentsociety"
    maps = root / "custom/maps"
    app = FastAPI()
    app.include_router(map_studio.router)
    client = TestClient(app)
    url = "/api/v1/god/map-studio/publish-preview"
    preview = client.get(url, params={"map_id": "Moon Tower"}).json()
    assert preview == {"requested_map_id": "moon_tower", "map_id": "moon_tower", "renamed": False}
    assert not maps.exists()
    assert client.get(url, params={"map_id": "!!"}).status_code == 422

    (maps / "moon_tower").mkdir(parents=True)
    existing = root / "custom/generated_maps/old_name"
    existing.mkdir(parents=True)
    (existing / "map.yaml").write_text("map_id: moon_tower_2\n", encoding="utf-8")
    preview = client.get(url, params={"map_id": "moon_tower"}).json()
    assert preview == {"requested_map_id": "moon_tower", "map_id": "moon_tower_3", "renamed": True}
    assert not (maps / "moon_tower_3").exists()


def test_map_studio_draft_patch_publish_and_setup_visibility(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)

    async def fake_image(**_kwargs):
        return _map_image_bytes()

    monkeypatch.setattr(map_generation, "generate_map_image", fake_image)

    created = anyio.run(
        map_studio.create_draft,
        MapDraftCreateRequest(prompt="Moon base with a tall Cybertron tower"),
    )

    assert created.status == "ready"
    assert created.validation.ok is True
    assert created.preview_url.endswith(f"/drafts/{created.draft_id}/preview.png")
    draft_path = tmp_path / "agentsociety" / "custom" / "generated_maps" / "_drafts" / created.draft_id
    assert (draft_path / "map.yaml").exists()
    tiled = json.loads((draft_path / "visuals" / "map.json").read_text(encoding="utf-8"))
    assert tiled["width"] == 140
    assert tiled["height"] == 100
    assert tiled["layers"][1]["name"] == "Collisions"

    first_location = created.locations[0].model_copy(deep=True)
    first_location.anchor_tile = {"x": 5, "y": 5}
    patched = anyio.run(
        map_studio.patch_draft,
        created.draft_id,
        MapDraftPatchRequest(
            locations=[first_location],
            collision_edits=[CollisionEdit(x=5, y=5, blocked=False)],
        ),
    )

    assert patched.locations[0].anchor_tile == {"x": 5, "y": 5}
    assert patched.validation.ok is True

    published = anyio.run(
        map_studio.publish_draft,
        created.draft_id,
        PublishDraftRequest(map_id="moon_tower"),
    )

    assert published.map_id == "moon_tower"
    assert published.requested_map_id == "moon_tower"
    assert published.renamed is False
    assert Path(published.package_path).name == "moon_tower"

    # A second tab took the previewed name. Never publish under an unconfirmed ID.
    with pytest.raises(HTTPException) as conflict:
        anyio.run(
            map_studio.publish_draft,
            created.draft_id,
            PublishDraftRequest(map_id="moon_tower", expected_map_id="moon_tower"),
        )
    assert conflict.value.status_code == 409
    assert not Path(published.package_path).with_name("moon_tower_2").exists()

    renamed = anyio.run(
        map_studio.publish_draft,
        created.draft_id,
        PublishDraftRequest(map_id="moon_tower", expected_map_id="moon_tower_2"),
    )
    assert renamed.setup_url == "/setup?map_id=moon_tower_2"

    assert renamed.map_id == "moon_tower_2"
    assert renamed.requested_map_id == "moon_tower"
    assert renamed.renamed is True
    assert Path(renamed.package_path).name == "moon_tower_2"

    status = anyio.run(god_setup.setup_status)
    by_id = {item["map_id"]: item for item in status["maps"]}
    assert by_id["moon_tower_2"]["validation_status"]["ok"] is True
    assert by_id["moon_tower"]["validation_status"]["ok"] is True
    assert by_id["moon_tower"]["display_name"] == "moon_tower"

    manifest_path = Path(published.manifest_path)
    manifest = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
    assert manifest["display_name"] == "moon_tower"
    assert manifest["localized"]["zh"]["display_name"] == "moon_tower"
    assert manifest["localized"]["en"]["display_name"] == "moon_tower"


def test_map_studio_draft_can_export_before_publish(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    _write_default_map_root(tmp_path)

    async def fake_image(**_kwargs):
        return _map_image_bytes()

    monkeypatch.setattr(map_generation, "generate_map_image", fake_image)

    created = anyio.run(
        map_studio.create_draft,
        MapDraftCreateRequest(prompt="Exportable draft map"),
    )
    app = FastAPI()
    app.include_router(map_packs.router)
    response = TestClient(app).post(
        "/api/v1/god/map-packs/export",
        json={"map_id": created.map_id, "draft_id": created.draft_id},
    )

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    assert f"{created.map_id}-map-pack.zip" in response.headers["content-disposition"]
    saved, = (tmp_path / ".god" / "exports" / "maps").glob("*.zip")
    assert saved.read_bytes() == response.content
    assert not (tmp_path / f"{created.map_id}-map-pack.zip").exists()
    with ZipFile(BytesIO(response.content)) as archive:
        assert "map.yaml" in archive.namelist()
        assert "visuals/map.json" in archive.namelist()


def test_map_studio_uses_default_style_reference_when_no_upload(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setenv("IMAGE_GEN_API_KEY", "sk-test")
    _write_default_map_root(tmp_path)
    reference_path = tmp_path / "agentsociety" / "custom" / "maps" / "pku" / "visuals" / "preview.png"
    reference_path.parent.mkdir(parents=True, exist_ok=True)
    reference_path.write_bytes(_map_image_bytes())
    captured: dict[str, object] = {}

    async def fake_image(**kwargs):
        captured.update(kwargs)
        return _map_image_bytes()

    monkeypatch.setattr(map_generation, "generate_map_image", fake_image)

    created = anyio.run(
        map_studio.create_draft,
        MapDraftCreateRequest(prompt="Quiet university campus"),
    )

    assert captured["reference_bytes"] == reference_path.read_bytes()
    assert captured["reference_filename"] == "preview.png"
    assert created.style_reference_used == "god_default"
    assert len(created.collision_data) == map_generation.MAP_WIDTH * map_generation.MAP_HEIGHT


def test_map_studio_upload_reference_takes_precedence(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)
    default_path = tmp_path / "agentsociety" / "custom" / "maps" / "pku" / "visuals" / "preview.png"
    default_path.parent.mkdir(parents=True, exist_ok=True)
    default_path.write_bytes(b"default-reference")
    uploaded = _map_image_bytes()
    captured: dict[str, object] = {}

    async def fake_image(**kwargs):
        captured.update(kwargs)
        return _map_image_bytes()

    monkeypatch.setattr(map_generation, "generate_map_image", fake_image)

    state = anyio.run(
        partial(
            map_generation.create_draft,
            root=tmp_path / "agentsociety",
            prompt="Uploaded reference world",
            image_config={"IMAGE_GEN_API_KEY": "sk-test"},
            reference_bytes=uploaded,
            reference_filename="custom.png",
            reference_content_type="image/png",
        )
    )

    assert captured["reference_bytes"] == uploaded
    assert captured["reference_filename"] == "custom.png"
    assert state["style_reference_used"] == "uploaded"


def test_map_studio_reports_local_placeholder_without_image_key(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)
    reference_path = tmp_path / "agentsociety" / "custom" / "maps" / "pku" / "visuals" / "preview.png"
    reference_path.parent.mkdir(parents=True, exist_ok=True)
    reference_path.write_bytes(_map_image_bytes())

    created = anyio.run(
        map_studio.create_draft,
        MapDraftCreateRequest(prompt="Quiet university campus"),
    )

    assert created.style_reference_used == "local_placeholder"
    assert any("local placeholder" in warning for warning in created.warnings)


@pytest.mark.parametrize("download", [False, True])
def test_map_image_errors_redact_provider_keys(monkeypatch, tmp_path, download):
    from aiohttp import web
    from aiohttp.test_utils import TestServer

    _configure_tmp_god(monkeypatch, tmp_path)
    key = "fixture-provider-secret"

    async def run():
        async def respond(request):
            if download and request.method == "POST":
                return web.json_response({"data": [{"url": str(server.make_url("/asset.png"))}]})
            return web.Response(status=403, text=f"Access denied for {key} ({key[:8]}...)")

        app = web.Application()
        app.router.add_post("/v1/images/generations", respond)
        app.router.add_get("/asset.png", respond)
        async with TestServer(app) as server:
            config = {"IMAGE_GEN_API_BASE": str(server.make_url("/v1")), "IMAGE_GEN_API_KEY": key}
            with pytest.raises(HTTPException) as exc:
                await map_generation.generate_map_image(prompt="Town square", image_config=config)
            assert exc.value.status_code == 502
            assert "Access denied" in exc.value.detail
            assert key[:8] not in exc.value.detail

    anyio.run(run)


def test_map_studio_reports_image_model_failure_without_placeholder_draft(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)

    async def failing_image(**_kwargs):
        raise HTTPException(
            status_code=502,
            detail="Image model request failed: Billing hard limit has been reached.",
        )

    monkeypatch.setattr(map_generation, "generate_map_image", failing_image)

    with pytest.raises(HTTPException) as exc_info:
        anyio.run(
            map_studio.create_draft,
            MapDraftCreateRequest(
                prompt="Moon base with paths",
                image_config={
                    "image_api_key": "sk-test",
                    "image_api_base": "https://api.openai.com/v1",
                    "image_model": "gpt-image-1.5",
                    "image_provider": "openai",
                },
            ),
        )

    assert exc_info.value.status_code == 502
    assert "Billing hard limit" in str(exc_info.value.detail)
    assert not list((tmp_path / "agentsociety" / "custom" / "generated_maps" / "_drafts").glob("*"))
    assert not (tmp_path / ".env").exists()


def test_map_studio_saves_image_config_from_create_after_success(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)
    captured: dict[str, object] = {}

    async def fake_image(**kwargs):
        captured.update(kwargs)
        return _map_image_bytes()

    monkeypatch.setattr(map_generation, "generate_map_image", fake_image)

    created = anyio.run(
        map_studio.create_draft,
        MapDraftCreateRequest(
            prompt="Moon base with paths",
            image_config={
                "IMAGE_GEN_API_KEY": "test-map-image-key",
                "IMAGE_GEN_API_BASE": "https://api.openai.com/v1",
                "IMAGE_GEN_MODEL_NAME": "gpt-image-1.5",
                "IMAGE_GEN_PROVIDER": "openai",
            },
        ),
    )

    assert created.style_reference_used != "local_placeholder"
    assert captured["image_config"]["IMAGE_GEN_API_KEY"] == "test-map-image-key"
    env_text = (tmp_path / ".env").read_text(encoding="utf-8")
    assert "IMAGE_GEN_API_KEY=test-map-image-key" in env_text
    assert "IMAGE_GEN_MODEL_NAME=gpt-image-1.5" in env_text


def test_map_generation_respects_an_explicitly_cleared_image_key(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setenv("IMAGE_GEN_API_KEY", "environment-fixture")
    (tmp_path / ".env").write_text("IMAGE_GEN_API_KEY=\n", encoding="utf-8")
    config = map_studio._image_env()
    assert map_generation._image_config_value(config, "IMAGE_GEN_API_KEY") == ""


def test_changing_image_service_requires_its_own_key(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)
    env_file = tmp_path / ".env"
    saved = "IMAGE_GEN_API_BASE=https://images.example/v1\nIMAGE_GEN_API_KEY=fixture-key\n"
    env_file.write_text(saved, encoding="utf-8")
    changed = {"image_api_base": "https://other.example/v1", "image_api_key": " "}
    for resolve in (god_setup._resolve_image_config, map_studio._image_env):
        with pytest.raises(HTTPException) as exc:
            resolve(changed)
        assert exc.value.status_code == 400
        same = resolve({"image_api_base": "https://images.example:443/alternate"})
        assert same["IMAGE_GEN_API_KEY"] == "fixture-key"
        assert resolve({**changed, "image_api_key": "new-key"})["IMAGE_GEN_API_KEY"] == "new-key"

    with pytest.raises(HTTPException) as exc:
        anyio.run(map_studio.save_image_config, map_studio.MapImageConfigRequest(image_config=changed))
    assert exc.value.status_code == 400
    assert env_file.read_text(encoding="utf-8") == saved


def test_map_studio_saves_image_config_endpoint_redacts_status(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)

    status = anyio.run(
        map_studio.save_image_config,
        map_studio.MapImageConfigRequest(
            image_config={
                "image_api_key": "test-map-image-key",
                "image_api_base": "https://api.openai.com/v1",
                "image_model": "gpt-image-1.5",
                "image_provider": "openai",
            },
        ),
    )

    assert status["image_model_config"]["IMAGE_GEN_API_KEY"]["configured"] is True
    assert status["image_model_config"]["IMAGE_GEN_API_KEY"]["value"].endswith("key")
    env_text = (tmp_path / ".env").read_text(encoding="utf-8")
    assert "IMAGE_GEN_API_KEY=test-map-image-key" in env_text
    assert "IMAGE_GEN_API_BASE=https://api.openai.com/v1" in env_text


def test_map_studio_patch_returns_updated_collision_data(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)

    async def fake_image(**_kwargs):
        return _map_image_bytes()

    monkeypatch.setattr(map_generation, "generate_map_image", fake_image)
    created = anyio.run(
        map_studio.create_draft,
        MapDraftCreateRequest(prompt="Moon base with paths"),
    )

    patched = anyio.run(
        map_studio.patch_draft,
        created.draft_id,
        MapDraftPatchRequest(collision_edits=[CollisionEdit(x=12, y=9, blocked=True)]),
    )

    assert patched.collision_data[9 * map_generation.MAP_WIDTH + 12] == 1

    patched_again = anyio.run(
        map_studio.patch_draft,
        created.draft_id,
        MapDraftPatchRequest(collision_edits=[CollisionEdit(x=12, y=9, blocked=False)]),
    )

    assert patched_again.collision_data[9 * map_generation.MAP_WIDTH + 12] == 0


def test_blocked_entrance_has_a_repair_target_and_preserves_other_edits(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)
    created = anyio.run(map_studio.create_draft, MapDraftCreateRequest(prompt="Moon base with paths"))
    location = created.locations[0]
    tile = location.anchor_tile

    def edit(*edits):
        return anyio.run(
            map_studio.patch_draft, created.draft_id, MapDraftPatchRequest(collision_edits=list(edits))
        )

    blocked = edit(CollisionEdit(**tile, blocked=True), CollisionEdit(x=12, y=9, blocked=True))
    assert not blocked.validation.ok
    assert any("anchor is not walkable" in text for text in blocked.validation.errors)
    assert len(blocked.validation.issues) == len(blocked.validation.errors)
    assert {"group": "collisions", "location_id": location.id, "code": "blocked"} in blocked.validation.issues
    assert any(issue["group"] == "routes" for issue in blocked.validation.issues)

    fixed = edit(CollisionEdit(**tile, blocked=False))
    assert fixed.validation.ok and not fixed.validation.issues
    assert fixed.collision_data[9 * map_generation.MAP_WIDTH + 12] == 1


def test_map_studio_regenerate_preserves_calibration(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)

    async def fake_image(**_kwargs):
        return _map_image_bytes()

    monkeypatch.setattr(map_generation, "generate_map_image", fake_image)
    created = anyio.run(
        map_studio.create_draft,
        MapDraftCreateRequest(prompt="Moon base with paths"),
    )
    first_location = created.locations[0].model_copy(deep=True)
    first_location.anchor_tile = {"x": 12, "y": 9}
    patched = anyio.run(
        map_studio.patch_draft,
        created.draft_id,
        MapDraftPatchRequest(
            locations=[first_location],
            collision_edits=[CollisionEdit(x=12, y=9, blocked=True)],
        ),
    )

    regenerated = anyio.run(map_studio.regenerate_image, created.draft_id)

    assert regenerated.locations[0].anchor_tile == patched.locations[0].anchor_tile
    assert regenerated.collision_data[9 * map_generation.MAP_WIDTH + 12] == 1


def test_map_studio_regenerate_constrains_location_asset_paths(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)

    async def fake_image(**_kwargs):
        return _map_image_bytes()

    monkeypatch.setattr(map_generation, "generate_map_image", fake_image)
    created = anyio.run(
        map_studio.create_draft,
        MapDraftCreateRequest(prompt="Moon base with paths"),
    )
    first_location = created.locations[0].model_copy(deep=True)
    first_location.id = "../escape"

    anyio.run(
        map_studio.patch_draft,
        created.draft_id,
        MapDraftPatchRequest(locations=[first_location]),
    )
    anyio.run(map_studio.regenerate_image, created.draft_id)

    draft_path = tmp_path / "agentsociety" / "custom" / "generated_maps" / "_drafts" / created.draft_id
    assert not (draft_path / "escape.png").exists()
    assert (draft_path / "location_assets" / "escape.png").exists()


def test_map_studio_create_route_returns_style_and_collision_fields(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)

    async def fake_image(**_kwargs):
        return _map_image_bytes()

    monkeypatch.setattr(map_generation, "generate_map_image", fake_image)
    app = FastAPI()
    app.include_router(map_studio.router)

    response = TestClient(app).post(
        "/api/v1/god/map-studio/drafts",
        json={"prompt": "Quiet university campus"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["style_reference_used"] == "local_placeholder"
    assert len(payload["collision_data"]) == map_generation.MAP_WIDTH * map_generation.MAP_HEIGHT


def test_map_studio_generated_collision_layer_connects_all_locations(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)

    async def fake_image(**_kwargs):
        return _map_image_bytes()

    monkeypatch.setattr(map_generation, "generate_map_image", fake_image)

    created = anyio.run(
        map_studio.create_draft,
        MapDraftCreateRequest(prompt="Moon base with a tall Cybertron tower"),
    )

    walkable = _walkable_tiles(created.collision_data)
    anchors = {
        location.id: (location.anchor_tile["x"], location.anchor_tile["y"])
        for location in created.locations
    }
    hub_id = created.locations[0].id
    for location_id, tile in anchors.items():
        assert tile in walkable
        assert _has_route(anchors[hub_id], tile, walkable), location_id


def test_map_studio_recomputes_roads_while_preserving_manual_collision_overrides(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_default_map_root(tmp_path)

    async def fake_image(**_kwargs):
        return _map_image_bytes()

    monkeypatch.setattr(map_generation, "generate_map_image", fake_image)
    created = anyio.run(
        map_studio.create_draft,
        MapDraftCreateRequest(prompt="Moon base with paths"),
    )
    first_location = created.locations[0].model_copy(deep=True)
    first_location.anchor_tile = {"x": 12, "y": 9}

    patched = anyio.run(
        map_studio.patch_draft,
        created.draft_id,
        MapDraftPatchRequest(
            locations=[first_location],
            collision_edits=[CollisionEdit(x=2, y=2, blocked=False)],
        ),
    )

    walkable = _walkable_tiles(patched.collision_data)
    anchors = {
        location.id: (location.anchor_tile["x"], location.anchor_tile["y"])
        for location in patched.locations
    }
    assert patched.collision_data[2 * map_generation.MAP_WIDTH + 2] == 0
    assert _has_route(anchors[patched.locations[0].id], anchors[patched.locations[1].id], walkable)

    regenerated = anyio.run(map_studio.regenerate_image, created.draft_id)

    regenerated_walkable = _walkable_tiles(regenerated.collision_data)
    regenerated_anchors = {
        location.id: (location.anchor_tile["x"], location.anchor_tile["y"])
        for location in regenerated.locations
    }
    assert regenerated.locations[0].anchor_tile == patched.locations[0].anchor_tile
    assert regenerated.collision_data[2 * map_generation.MAP_WIDTH + 2] == 0
    assert _has_route(
        regenerated_anchors[regenerated.locations[0].id],
        regenerated_anchors[regenerated.locations[1].id],
        regenerated_walkable,
    )


@pytest.mark.parametrize("failure", ["fsync", "replace"])
def test_image_settings_write_can_be_retried_after_disk_error(monkeypatch, tmp_path, failure):
    _configure_tmp_god(monkeypatch, tmp_path)
    path = tmp_path / ".env"
    original = b"# keep this comment\nGOD_LLM_MODEL=local\nIMAGE_GEN_API_KEY=old\n"
    path.write_bytes(original)
    mode = path.stat().st_mode
    submitted = {"IMAGE_GEN_API_BASE": "https://other.example/v1", "IMAGE_GEN_API_KEY": "new"}

    def fail(*args):
        assert path.read_bytes() == original
        raise OSError("simulated write failure")

    with monkeypatch.context() as patch:
        patch.setattr(f"os.{failure}", fail)
        with pytest.raises(HTTPException) as exc:
            god_setup._write_image_env_values(submitted)
    assert exc.value.status_code == 500
    assert path.read_bytes() == original
    assert not list(tmp_path.glob("*.tmp"))
    god_setup._write_image_env_values(submitted)
    assert path.stat().st_mode == mode
    assert path.read_text().startswith("# keep this comment\nGOD_LLM_MODEL=local\n")
    assert map_studio._image_env({})["IMAGE_GEN_API_KEY"] == "new"


def test_repeated_env_keys_cannot_restore_a_previous_service_key(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    path = tmp_path / ".env"
    path.write_text("IMAGE_GEN_API_BASE=https://old.example\nIMAGE_GEN_API_KEY=one\nIMAGE_GEN_API_KEY=two\n")
    god_setup._write_image_env_values({"IMAGE_GEN_API_BASE": "https://new.example", "IMAGE_GEN_API_KEY": "new"})
    for resolve in (map_studio._image_env, god_setup._resolve_image_config):
        assert resolve({})["IMAGE_GEN_API_KEY"] == "new"
