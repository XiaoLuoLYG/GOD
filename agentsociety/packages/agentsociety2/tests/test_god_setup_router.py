import base64
import asyncio
import io
import json
from pathlib import Path

import anyio
import pytest
from fastapi import FastAPI
from fastapi import HTTPException, UploadFile
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from agentsociety2.backend.routers import god_setup
from agentsociety2.backend.routers.god_setup import (
    AgentStudioGenerateRequest,
    DraftBasics,
    GenerateDraftRequest,
    ModelConfigPayload,
    PublishRequest,
    StartDefaultRequest,
)


def _configure_tmp_god(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("GOD_ROOT", str(tmp_path))
    monkeypatch.setenv("GOD_ENV_FILE", str(tmp_path / ".env"))
    monkeypatch.setenv("LIVE_WORKSPACE_PATH", str(tmp_path / "quick_experiments"))
    for key in (
        "GOD_AGENT_BACKEND",
        "GOD_LLM_API_KEY",
        "GOD_LLM_API_BASE",
        "GOD_LLM_MODEL",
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


def _write_test_map_package(tmp_path: Path, map_id: str, *, valid: bool = True) -> Path:
    package = tmp_path / "agentsociety" / "custom" / "maps" / map_id
    (package / "visuals").mkdir(parents=True)
    (package / "characters").mkdir(parents=True)
    if valid:
        (package / "visuals" / "map.json").write_text(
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
    (package / "map.yaml").write_text(
        "\n".join(
            [
                "schema_version: 1",
                f"map_id: {map_id}",
                f"display_name: {map_id.title()}",
                "tiled_map_path: visuals/map.json",
                "tile_size: 32",
                "character_root: characters",
                "default_location_order:",
                "- lab",
                "- yard",
                "spawn_points:",
                "- id: start",
                "  location_id: lab",
                "locations:",
                "- id: lab",
                "  name: Lab",
                "  aliases: [lab]",
                "  anchor_tile: {x: 1, y: 1}",
                "  interaction_ids: [inspect]",
                "- id: yard",
                "  name: Yard",
                "  aliases: [yard]",
                "  anchor_tile: {x: 2, y: 1}",
                "  interaction_ids: [walk]",
                "interactions:",
                "- id: inspect",
                "  name: Inspect",
                "  allowed_location_ids: [lab]",
                "- id: walk",
                "  name: Walk",
                "  allowed_location_ids: [yard]",
                "",
            ]
        ),
        encoding="utf-8",
    )
    return package


def _large_sprite_sheet_bytes() -> bytes:
    image = Image.new("RGBA", (768, 1024), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    colors = [
        (36, 31, 28, 255),
        (112, 34, 48, 255),
        (237, 205, 168, 255),
        (68, 84, 88, 255),
    ]
    for row in range(4):
        for col in range(3):
            left = col * 256 + 76
            top = row * 256 + 38
            draw.ellipse((left + 52, top + 10, left + 128, top + 88), fill=colors[2])
            draw.rectangle((left + 40, top + 74, left + 140, top + 190), fill=colors[(row + col) % len(colors)])
            draw.polygon(
                [
                    (left + 30, top + 35),
                    (left + 92, top - 4),
                    (left + 156, top + 32),
                    (left + 132, top + 72),
                    (left + 50, top + 78),
                ],
                fill=colors[0],
            )
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


def _empty_sprite_sheet_bytes() -> bytes:
    image = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


def _raw_draft() -> dict:
    return {
        "experiment_context": {
            "title": "Stanford Prison Adaptation",
            "background": "A bounded simulation about assigned authority roles.",
            "simulation_goal": "Observe role pressure without abuse.",
        },
        "init_config": {
            "env_modules": [
                {
                    "module_type": "PixelTownSocialEnv",
                    "kwargs": {
                        "initial_locations": {"1": "school", "2": "not_a_place"},
                        "default_group_name": "Role Study Chat",
                    },
                }
            ],
            "agents": [
                {
                    "agent_id": 1,
                    "agent_type": "JiuwenClawAgent",
                    "kwargs": {
                        "id": 1,
                        "name": "Warden",
                        "profile": {
                            "name": "Warden",
                            "role": "coordinator",
                            "persona": "Calm and procedural",
                        },
                    },
                },
                {
                    "agent_id": 2,
                    "agent_type": "JiuwenClawAgent",
                    "kwargs": {
                        "id": 2,
                        "name": "Participant",
                        "profile": {
                            "name": "Participant",
                            "role": "participant",
                        },
                    },
                },
            ],
        },
        "steps": {
            "start_t": "2026-05-11T08:20:00+08:00",
            "steps": [{"type": "run", "num_steps": 2, "tick": 600}],
        },
        "warnings": [],
    }


def test_setup_status_redacts_api_key_and_requires_first_setup(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    (tmp_path / ".env").write_text(
        "GOD_LLM_API_KEY=sk-test-secret\nGOD_LLM_MODEL=gpt-test\n",
        encoding="utf-8",
    )

    status = anyio.run(god_setup.setup_status)

    assert status["model_config"]["GOD_LLM_API_KEY"] == {
        "configured": True,
        "value": "••••cret",
    }
    assert status["model_config"]["GOD_LLM_MODEL"]["value"] == "gpt-test"
    assert status["image_model_default"] == god_setup.IMAGE_ENV_DEFAULTS["IMAGE_GEN_MODEL_NAME"]
    assert status["needs_setup"] is True
    assert status["setup_mode"] is False


def test_setup_status_exposes_setup_mode(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setenv("GOD_SETUP_MODE", "1")

    status = anyio.run(god_setup.setup_status)

    assert status["setup_mode"] is True


def test_setup_progress_follows_only_the_current_launch(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setenv("GOD_SETUP_MODE", "1")
    app = FastAPI()
    app.include_router(god_setup.router)
    client = TestClient(app)
    request = god_setup._write_start_request("demo", "1", tmp_path)
    path = god_setup._start_request_file()
    url = "/api/v1/god/setup/start-request?request_id=" + request["request_id"]

    assert client.get(url).json() == {"phase": "queued"}
    consumed = path.rename(str(path) + ".consumed")
    assert client.get(url).json() == {"phase": "preparing"}
    consumed.rename(str(path) + ".failed")
    assert client.get(url).json() == {"phase": "setupFailed"}
    assert client.get(url + "other").json() == {"phase": "queued"}
    monkeypatch.delenv("GOD_SETUP_MODE")
    monkeypatch.setenv("GOD_PRIME_FIRST_STEP", "0")
    assert client.get(url).json() == {"phase": "starting", "prime_first_step": False}


def test_setup_saves_the_codex_runtime_without_exposing_credentials(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    (tmp_path / ".env").write_text("GOD_LLM_API_KEY=sk-test-secret\nGOD_LLM_MODEL=gpt-test\n", encoding="utf-8")

    async def ready():
        return "ready"

    monkeypatch.setattr(god_setup, "codex_login_status", ready)
    app = FastAPI()
    app.include_router(god_setup.router)
    client = TestClient(app)
    assert client.get("/api/v1/god/setup/codex-status").json() == {"status": "ready"}
    assert client.get("/api/v1/god/setup/status").json()["can_resume_current"] is False
    workspace = tmp_path / "quick_experiments"
    init_dir = workspace / "hypothesis_demo" / "experiment_1" / "init"
    init_dir.mkdir(parents=True)
    (init_dir / "init_config.json").write_text("{}", encoding="utf-8")
    god_setup._write_current_experiment("demo", "1", workspace)
    response = client.post("/api/v1/god/setup/model-config", json={"GOD_AGENT_BACKEND": "codex"})
    assert response.status_code == 200
    assert response.json()["codex_status"] == "ready"
    assert response.json()["model_config"]["GOD_AGENT_BACKEND"]["value"] == "codex"
    assert response.json()["can_resume_current"] is True
    start_request = client.post("/api/v1/god/setup/start-request", json={})
    assert start_request.status_code == 200
    assert start_request.json()["hypothesis_id"] == "demo"
    assert "sk-test-secret" not in response.text
    assert "GOD_AGENT_BACKEND=codex\n" in (tmp_path / ".env").read_text()

    async def missing():
        return "missing"

    monkeypatch.setattr(god_setup, "codex_login_status", missing)
    before = (tmp_path / ".env").read_bytes()
    assert client.post("/api/v1/god/setup/model-config", json={"GOD_AGENT_BACKEND": "codex"}).status_code == 400
    assert (tmp_path / ".env").read_bytes() == before


def test_setup_status_does_not_invent_default_llm_model(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)

    status = anyio.run(god_setup.setup_status)

    assert status["model_config"]["GOD_LLM_MODEL"] == {
        "configured": False,
        "value": "",
    }
    assert status["needs_setup"] is True


def test_setup_status_loads_enabled_curated_experiments(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    workspace = tmp_path / "quick_experiments"
    workspace.mkdir(parents=True)
    (workspace / "experiment_registry.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "experiments": [
                    {
                        "key": "god_town",
                        "label": "GOD Town",
                        "description": "A normal weekday in The Ville.",
                        "hypothesis_id": "god_town",
                        "experiment_id": "1",
                        "map_id": "the_ville",
                        "public_slug": "god-town-daily-life",
                        "image": "assets/screenshots/map-the-ville.png",
                        "tags": ["daily life"],
                        "agent_pack": "jiuwen-town-residents",
                        "replay_slug": "god-town",
                        "enabled": True,
                    },
                    {
                        "key": "moon_role_study",
                        "label": "Moon Role Study",
                        "description": "A curated no-replay ExperimentPack.",
                        "hypothesis_id": "moon_role_study",
                        "experiment_id": "1",
                        "map_id": "moon_base",
                        "public_slug": "moon-role-study",
                        "image": "assets/screenshots/map-the-ville.png",
                        "tags": ["role study"],
                        "agent_pack": "moon-role-cast",
                        "enabled": True,
                    },
                    {
                        "key": "stanford_role_pressure_moon_base",
                        "label": "Stanford Role Pressure",
                        "description": "A curated ExperimentPack stored in a localized hypothesis directory.",
                        "hypothesis_id": "斯坦福监狱实验适配模拟",
                        "experiment_id": "1",
                        "map_id": "月球基地",
                        "public_slug": "stanford-role-pressure-moon-base",
                        "tags": ["role pressure"],
                        "enabled": True,
                    },
                    {
                        "key": "scratch",
                        "label": "Scratch Draft",
                        "description": "Not public.",
                        "hypothesis_id": "scratch",
                        "experiment_id": "1",
                        "map_id": "the_ville",
                        "public_slug": "scratch",
                        "enabled": False,
                    },
                ],
            }
        ),
        encoding="utf-8",
    )
    for hypothesis_id in ("god_town", "moon_role_study", "斯坦福监狱实验适配模拟"):
        init_dir = workspace / f"hypothesis_{hypothesis_id}" / "experiment_1" / "init"
        init_dir.mkdir(parents=True)
        (init_dir / "init_config.json").write_text("{}", encoding="utf-8")

    status = anyio.run(god_setup.setup_status)

    by_key = {item["key"]: item for item in status["default_experiments"]}
    assert set(by_key) == {"god_town", "moon_role_study", "stanford_role_pressure_moon_base"}
    assert by_key["moon_role_study"]["public_slug"] == "moon-role-study"
    assert by_key["moon_role_study"]["config_exists"] is True
    assert by_key["stanford_role_pressure_moon_base"]["hypothesis_id"] == "斯坦福监狱实验适配模拟"
    assert by_key["stanford_role_pressure_moon_base"]["config_exists"] is True
    assert status["default_experiment"]["key"] == "god_town"


def test_setup_status_reads_each_builtin_roster_independently(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    workspace = tmp_path / "quick_experiments"
    for name, content in [
        ("god_town", "{"),
        ("pku_trump_visit", json.dumps({"agents": [{"agent_id": n} for n in range(22)]})),
    ]:
        folder = workspace / f"hypothesis_{name}" / "experiment_1" / "init"
        folder.mkdir(parents=True)
        (folder / "init_config.json").write_text(content, encoding="utf-8")

    status = anyio.run(god_setup.setup_status)
    by_key = {item["key"]: item for item in status["default_experiments"]}
    assert by_key["god_town"]["agent_count"] is None
    assert by_key["pku_trump_visit"]["agent_count"] == 22
    assert status["launcher_platform"] in {"windows", "posix"}
    (folder / "init_config.json").write_text('{"agents": []}', encoding="utf-8")
    refreshed = anyio.run(god_setup.setup_status)
    campus = next(item for item in refreshed["default_experiments"] if item["key"] == "pku_trump_visit")
    assert campus["agent_count"] == 0


def test_builtin_start_checks_displayed_count_before_switching(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    folder = tmp_path / "quick_experiments" / "hypothesis_god_town" / "experiment_1" / "init"
    folder.mkdir(parents=True)
    (folder / "init_config.json").write_text('{"agents": [{}, {}]}', encoding="utf-8")
    with pytest.raises(HTTPException) as error:
        anyio.run(god_setup.start_default_experiment, StartDefaultRequest(expected_agent_count=1))
    assert error.value.status_code == 409
    assert not (tmp_path / ".god" / "current_experiment.json").exists()
    assert not (tmp_path / ".god" / "run" / "start-request.json").exists()

    result = anyio.run(god_setup.start_default_experiment, StartDefaultRequest(expected_agent_count=2))
    assert result["experiment_key"] == "god_town"


def test_setup_status_marks_default_experiment_replay_db_existence(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    workspace = tmp_path / "quick_experiments"
    for hypothesis_id in ("god_town", "pku_trump_visit"):
        init_dir = workspace / f"hypothesis_{hypothesis_id}" / "experiment_1" / "init"
        init_dir.mkdir(parents=True)
        (init_dir / "init_config.json").write_text("{}", encoding="utf-8")
    pku_run_dir = workspace / "hypothesis_pku_trump_visit" / "experiment_1" / "run"
    pku_run_dir.mkdir(parents=True)
    (pku_run_dir / "sqlite.db").write_bytes(b"db")

    status = anyio.run(god_setup.setup_status)

    by_key = {item["key"]: item for item in status["default_experiments"]}
    assert by_key["god_town"]["config_exists"] is True
    assert by_key["god_town"]["replay_db_exists"] is False
    assert by_key["pku_trump_visit"]["config_exists"] is True
    assert by_key["pku_trump_visit"]["replay_db_exists"] is True


def test_agent_studio_generate_keeps_location_on_current_map():
    response = anyio.run(
        god_setup.generate_agent_studio_options,
        AgentStudioGenerateRequest(
            experiment_context={
                "title": "Town Test",
                "background": "A realistic town experiment.",
            },
            map_id="test_map",
            map_locations=[
                {"id": "lab", "name": "Lab"},
                {"id": "yard", "name": "Yard"},
            ],
            language="zh",
            source={"prompt": "一个每天去月球上班的变形金刚", "mbti": "INTP"},
            locked_choices={"initial_location": "yard"},
            custom_choices={"personality_core": "外冷内热的机械生命"},
        ),
    )

    assert response.initial_location == "yard"
    assert response.selected_choices["initial_location"] == "yard"
    assert response.profile_patch["role"]
    assert response.profile_patch["agent_studio"]["custom_choices"]["personality_core"] == "外冷内热的机械生命"
    assert "world_conflict" not in response.profile_patch
    assert "virtual_locations" not in response.profile_patch


def test_agent_studio_generate_localizes_known_context_and_locations():
    response = anyio.run(
        god_setup.generate_agent_studio_options,
        AgentStudioGenerateRequest(
            experiment_context={
                "title": "上帝模式小镇 · 维尔普通工作日",
                "background": "晚春的一个工作日清晨 8:20。维尔小镇是一个 200 多人的小镇，10 位常住居民彼此熟识但不黏腻。天气晴朗微风，温度 18 摄氏度。镇上没有突发事件，是一段反映自然节奏的日常切片。",
            },
            map_id="the_ville",
            map_locations=[
                {
                    "id": "park",
                    "name": "约翰逊公园",
                    "localized": {"en": {"name": "Johnson Park"}, "zh": {"name": "约翰逊公园"}},
                },
            ],
            language="en",
        ),
    )

    location_group = next(group for group in response.groups if group.id == "initial_location")
    assert location_group.options[0].label == "Johnson Park (park)"
    assert "late-spring weekday morning" in response.profile_patch["scenario"]
    assert "晚春" not in response.profile_patch["persona"]


def test_agent_studio_generate_avoids_chinese_location_label_in_english():
    response = anyio.run(
        god_setup.generate_agent_studio_options,
        AgentStudioGenerateRequest(
            experiment_context={
                "title": "Moon Base Study",
                "background": "A grounded observation scenario on a base map.",
            },
            map_id="moon_base",
            map_locations=[
                {"id": "moon_base", "name": "月球基地"},
            ],
            language="en",
        ),
    )

    location_group = next(group for group in response.groups if group.id == "initial_location")
    assert location_group.options[0].label == "Moon Base (moon_base)"
    assert response.profile_patch["routine"]["initial_location_label"] == "Moon Base (moon_base)"
    assert "月球基地" not in response.profile_patch["daily_routine"]


def test_agent_studio_generate_hides_chinese_location_id_in_english_label():
    response = anyio.run(
        god_setup.generate_agent_studio_options,
        AgentStudioGenerateRequest(
            experiment_context={
                "title": "Custom Map Study",
                "background": "A grounded observation scenario on a custom map.",
            },
            map_id="custom_map",
            map_locations=[
                {"id": "月球基地", "name": "月球基地"},
            ],
            language="en",
        ),
    )

    location_group = next(group for group in response.groups if group.id == "initial_location")
    assert location_group.options[0].label.startswith("Location ")
    assert not any("\u4e00" <= char <= "\u9fff" for char in location_group.options[0].label)
    assert not any("\u4e00" <= char <= "\u9fff" for char in response.profile_patch["daily_routine"])


def test_agent_studio_generate_does_not_fallback_to_fake_location():
    response = anyio.run(
        god_setup.generate_agent_studio_options,
        AgentStudioGenerateRequest(
            experiment_context={
                "title": "Empty Map",
                "background": "A map package has not defined locations yet.",
            },
            map_id="empty_map",
            map_locations=[],
            language="en",
        ),
    )

    location_group = next(group for group in response.groups if group.id == "initial_location")
    assert location_group.options == []
    assert response.initial_location == ""
    assert response.selected_choices["initial_location"] == ""
    assert response.profile_patch["routine"]["initial_location"] == ""


def test_agent_studio_generate_strips_preview_data_url_from_profile_patch():
    response = god_setup._agent_studio_response(
        AgentStudioGenerateRequest(
            experiment_context={"background": "Campus day"},
            map_id="pku",
            map_locations=[{"id": "library", "name": "Library"}],
            language="zh",
            source={
                "prompt": "reference student",
                "photo_name": "reference.png",
                "character_asset": {
                    "sprite_name": "Generated_Agent_24_Test",
                    "filename": "Generated_Agent_24_Test.png",
                    "image_url": "/characters/Generated_Agent_24_Test.png",
                    "frame_width": 32,
                    "frame_height": 32,
                    "preview_data_url": "data:image/png;base64,abc123",
                    "source": {"provider": "openai", "model": "gpt-image-1.5"},
                },
            },
        )
    )

    serialized = json.dumps(response.profile_patch, ensure_ascii=False)
    assert "preview_data_url" not in serialized
    assert "data:image" not in serialized
    assert response.profile_patch["appearance"]["character_sprite"] == "Generated_Agent_24_Test"
    assert response.profile_patch["agent_studio"]["character_asset"]["filename"] == "Generated_Agent_24_Test.png"


def test_image_model_uses_default_for_blank_setting_and_honors_overrides(monkeypatch, tmp_path):
    from agentsociety2.backend.routers import map_studio

    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setenv("IMAGE_GEN_API_KEY", "test-image-key")
    env_file = tmp_path / ".env"
    env_file.write_text("IMAGE_GEN_MODEL_NAME=\n", encoding="utf-8")
    assert god_setup._resolve_image_config({})["IMAGE_GEN_MODEL_NAME"] == "gpt-image-2.6-flare"
    env_file.write_text("IMAGE_GEN_MODEL_NAME=saved-model\n", encoding="utf-8")
    for resolve in (god_setup._resolve_image_config, map_studio._image_env):
        assert resolve({})["IMAGE_GEN_MODEL_NAME"] == "saved-model"
        assert resolve({"image_model": "chosen-model"})["IMAGE_GEN_MODEL_NAME"] == "chosen-model"


@pytest.mark.parametrize("with_reference", [False, True])
def test_image_requests_use_current_defaults(monkeypatch, tmp_path, with_reference):
    from aiohttp import web
    from aiohttp.test_utils import TestServer
    from agentsociety2.backend.services import map_generation

    _configure_tmp_god(monkeypatch, tmp_path)
    _write_test_map_package(tmp_path, "the_ville")
    monkeypatch.delenv("GOD_MAP_STUDIO_IMAGE_SIZE", raising=False)
    requests = []
    image = _large_sprite_sheet_bytes()

    async def respond(request):
        body = await request.post() if with_reference else await request.json()
        if with_reference:
            assert body["image"].file.read() == image
        requests.append((body["model"], body["size"], body.get("background"), body.get("output_format")))
        return web.json_response({"data": [{"b64_json": base64.b64encode(image).decode()}]})

    async def run():
        app = web.Application()
        app.router.add_post("/v1/images/edits" if with_reference else "/v1/images/generations", respond)
        async with TestServer(app) as server:
            monkeypatch.setenv("IMAGE_GEN_API_BASE", str(server.make_url("/v1")))
            monkeypatch.setenv("IMAGE_GEN_API_KEY", "test-image-key")
            reference = image if with_reference else None
            await map_generation.generate_map_image(prompt="Town square", reference_bytes=reference)
            await god_setup._generate_agent_sprite_asset(
                reference_bytes=reference, reference_filename="resident.png", content_type="image/png",
                agent_id=1, agent_name="Lee", map_id="the_ville", prompt="Reader", mbti="",
                appearance={}, image_config={},
            )

    anyio.run(run)
    assert requests == [
        ("gpt-image-2.6-flare", "1536x1024", None, None if with_reference else "png"),
        ("gpt-image-2.6-flare", "1024x1024", "transparent", "png"),
    ]


def test_agent_studio_character_requires_image_config(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    package = _write_test_map_package(tmp_path, "the_ville")
    source = Image.new("RGB", (24, 24), (92, 140, 220))
    buffer = io.BytesIO()
    source.save(buffer, format="PNG")
    buffer.seek(0)

    async def call_endpoint():
        return await god_setup.generate_agent_studio_character(
            file=UploadFile(buffer, filename="reference.png"),
            map_id="the_ville",
            agent_id=23,
            agent_name="Moon Transformer",
            prompt="A Transformer who commutes to the moon",
            mbti="INTP",
            appearance_json="{}",
            image_api_base="https://api.openai.com/v1",
            image_model="gpt-image-1.5",
            image_provider="openai",
        )

    with pytest.raises(HTTPException) as exc_info:
        anyio.run(call_endpoint)

    assert exc_info.value.status_code == 400
    assert "IMAGE_GEN_API_KEY" in str(exc_info.value.detail)
    assert not list((package / "characters").glob("Generated_Agent_23*.png"))


def test_agent_studio_character_generation_writes_draft_sprite_not_map_sprite(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    package = _write_test_map_package(tmp_path, "the_ville")
    source = Image.new("RGB", (24, 24), (92, 140, 220))
    buffer = io.BytesIO()
    source.save(buffer, format="PNG")
    buffer.seek(0)

    async def fake_request(*args, **kwargs):
        return _large_sprite_sheet_bytes()

    monkeypatch.setattr(god_setup, "_request_openai_sprite_image", fake_request)

    async def call_endpoint():
        return await god_setup.generate_agent_studio_character(
            file=UploadFile(buffer, filename="reference.png"),
            map_id="the_ville",
            agent_id=23,
            agent_name="Moon Transformer",
            prompt="A Transformer who commutes to the moon",
            mbti="INTP",
            appearance_json='{"hair": "dark", "style": "red jacket"}',
            image_api_key="test-image-key",
            image_api_base="https://api.openai.com/v1",
            image_model="gpt-image-1.5",
            image_provider="openai",
        )

    asset = anyio.run(call_endpoint)
    output_path = tmp_path / "agentsociety" / "custom" / "agent_packs" / "_drafts" / "characters" / asset.filename

    assert asset.sprite_name.startswith("Generated_Agent_23")
    assert asset.sprite_name == output_path.stem
    assert "/agent-studio/draft-characters/" in asset.image_url
    assert asset.image_url.endswith(asset.filename)
    assert asset.preview_data_url and asset.preview_data_url.startswith("data:image/png;base64,")
    assert asset.source["model"] == "gpt-image-1.5"
    assert "key" not in json.dumps(asset.source).lower()
    assert output_path.exists()
    assert not list((package / "characters").glob("Generated_Agent_23*.png"))
    with Image.open(output_path) as generated:
        assert generated.size == (96, 128)
        assert generated.mode == "RGBA"
    assert "IMAGE_GEN_API_KEY=test-image-key" in (tmp_path / ".env").read_text(encoding="utf-8")


def test_agent_studio_legacy_character_route_still_reads_map_sprite(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    package = _write_test_map_package(tmp_path, "the_ville")
    sprite_path = package / "characters" / "Legacy_Alice.png"
    sprite_path.write_bytes(_large_sprite_sheet_bytes())
    app = FastAPI()
    app.include_router(god_setup.router)
    client = TestClient(app)

    response = client.get("/api/v1/god/setup/agent-studio/characters/the_ville/Legacy_Alice.png")

    assert response.status_code == 200, response.text
    assert response.content == sprite_path.read_bytes()


def test_agent_studio_character_invalid_ai_sheet_retries_without_partial_files(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    package = _write_test_map_package(tmp_path, "the_ville")
    source = Image.new("RGB", (24, 24), (92, 140, 220))
    buffer = io.BytesIO()
    source.save(buffer, format="PNG")
    buffer.seek(0)
    attempts = 0

    async def fake_request(*args, **kwargs):
        nonlocal attempts
        attempts += 1
        return _empty_sprite_sheet_bytes()

    monkeypatch.setattr(god_setup, "_request_openai_sprite_image", fake_request)

    async def call_endpoint():
        return await god_setup.generate_agent_studio_character(
            file=UploadFile(buffer, filename="reference.png"),
            map_id="the_ville",
            agent_id=23,
            agent_name="Moon Transformer",
            appearance_json="{}",
            image_api_key="test-image-key",
            image_api_base="https://api.openai.com/v1",
            image_model="gpt-image-1.5",
            image_provider="openai",
        )

    with pytest.raises(HTTPException) as exc_info:
        anyio.run(call_endpoint)

    assert attempts == god_setup.AGENT_SPRITE_GENERATION_ATTEMPTS
    assert exc_info.value.status_code == 502
    assert "valid 96x128" in str(exc_info.value.detail)
    assert not list((package / "characters").glob("Generated_Agent_23*.png"))
    env_text = (tmp_path / ".env").read_text(encoding="utf-8") if (tmp_path / ".env").exists() else ""
    assert "IMAGE_GEN_API_KEY" not in env_text


def test_agent_studio_save_agent_pack_persists_profile_and_sprite(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_test_map_package(tmp_path, "the_ville")
    sprite_bytes = _large_sprite_sheet_bytes()
    sprite_data = "data:image/png;base64," + base64.b64encode(sprite_bytes).decode("ascii")
    app = FastAPI()
    app.include_router(god_setup.router)
    client = TestClient(app)

    response = client.post(
        "/api/v1/god/setup/agent-studio/save-agent-pack",
        json={
            "pack_id": "moon_transformer",
            "display_name": "Moon Transformer",
            "agent": {
                "agent_id": 23,
                "agent_type": "JiuwenClawAgent",
                "kwargs": {
                    "id": 23,
                    "name": "Moon Transformer",
                    "skill_ids": ["routine.daily"],
                    "profile": {
                        "name": "Moon Transformer",
                        "role": "commuter",
                        "routine": {"initial_location": "lab"},
                        "appearance": {
                            "character_asset": {
                                "sprite_name": "Moon_Transformer",
                                "filename": "Moon_Transformer.png",
                                "frame_width": 32,
                                "frame_height": 32,
                                "preview_data_url": sprite_data,
                                "source": {"provider": "openai", "map_id": "the_ville"},
                            },
                            "character_sprite": "Moon_Transformer",
                        },
                    },
                },
            },
            "initial_location": "lab",
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["pack_id"] == "moon_transformer"
    package = tmp_path / "agentsociety" / "custom" / "agent_packs" / "moon_transformer"
    assert package.joinpath("agent_pack.yaml").exists()
    assert package.joinpath("agents", "23", "profile.json").exists()
    assert package.joinpath("agents", "23", "runtime.json").exists()
    assert package.joinpath("characters", "Moon_Transformer.png").exists()
    profile = json.loads(package.joinpath("agents", "23", "profile.json").read_text(encoding="utf-8"))
    assert profile["appearance"]["character_sprite"] == "Moon_Transformer"
    assert "preview_data_url" not in json.dumps(profile)


def test_image_model_error_redacts_masked_api_key():
    masked_key = "sk-" + "...***************************."
    local_key = "sk-" + "test-local-secret"
    sanitized = god_setup._sanitize_model_error(
        f"Incorrect API key provided: {masked_key}",
        local_key,
    )

    assert "sk-..." not in sanitized
    assert "redacted" in sanitized


def test_setup_status_scans_map_packages_and_keeps_invalid_visible(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_test_map_package(tmp_path, "the_ville")
    _write_test_map_package(tmp_path, "lab_map")
    _write_test_map_package(tmp_path, "broken_map", valid=False)
    (tmp_path / ".env").write_text("GOD_MAP_ID=lab_map\n", encoding="utf-8")

    status = anyio.run(god_setup.setup_status)

    by_id = {item["map_id"]: item for item in status["maps"]}
    assert status["selected_map_id"] == "the_ville"
    assert by_id["lab_map"]["validation_status"]["ok"] is True
    assert by_id["broken_map"]["validation_status"]["ok"] is False
    assert status["map_locations"][0]["id"] == "lab"


def test_merged_env_prefers_saved_env_file_over_stale_process_env(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setenv("GOD_LLM_API_BASE", "https://api.openai.com/v1")
    (tmp_path / ".env").write_text(
        "GOD_LLM_API_KEY=sk-test-secret\n"
        "GOD_LLM_API_BASE=https://dashscope.aliyuncs.com/compatible-mode/v1\n"
        "GOD_LLM_MODEL=qwen-plus\n",
        encoding="utf-8",
    )

    env = god_setup._merged_env()

    assert env["GOD_LLM_API_BASE"] == "https://dashscope.aliyuncs.com/compatible-mode/v1"
    assert env["GOD_LLM_MODEL"] == "qwen-plus"


@pytest.mark.parametrize(("provider_status", "provider_body", "expected"), [
    (200, {"choices": [{"message": {"content": "OK"}}]}, "connected"),
    (200, {"answer": "unsupported response"}, "failed"),
    (401, {"error": "fixture-secret"}, "unauthorized"),
    (404, {"error": "fixture-secret"}, "not_found"),
    (429, {"error": "fixture-secret"}, "rate_limited"),
])
def test_connection_uses_unsaved_model_and_keeps_saved_key(
    monkeypatch, tmp_path, provider_status, provider_body, expected,
):
    from aiohttp import web

    _configure_tmp_god(monkeypatch, tmp_path)

    async def run():
        async def completion(request):
            assert request.headers["Authorization"] == "Bearer fixture-secret"
            body = await request.json()
            assert body["model"] == "unsaved-model"
            assert body["messages"] == [{"role": "user", "content": "Reply with OK."}]
            return web.json_response(provider_body, status=provider_status)

        app = web.Application()
        app.router.add_post("/v1/chat/completions", completion)
        runner = web.AppRunner(app)
        await runner.setup()
        try:
            await web.TCPSite(runner, "127.0.0.1", 0).start()
            port = runner.addresses[0][1]
            saved = (
                f"GOD_LLM_API_BASE=http://127.0.0.1:{port}/v1\n"
                "GOD_LLM_API_KEY=fixture-secret\nGOD_LLM_MODEL=saved-model\n"
            )
            env_file = tmp_path / ".env"
            env_file.write_text(saved, encoding="utf-8")
            result = await god_setup.test_model_connection(ModelConfigPayload(
                GOD_LLM_API_KEY=" ", GOD_LLM_MODEL="unsaved-model",
                GOD_LLM_API_BASE=f"http://127.0.0.1:{port}/v1/chat/completions",
            ))
            assert result == {"model": expected, "codex": None}
            assert env_file.read_text(encoding="utf-8") == saved
        finally:
            await runner.cleanup()

    anyio.run(run)


def test_connection_requires_a_new_key_for_a_different_origin(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    (tmp_path / ".env").write_text(
        "GOD_LLM_API_BASE=https://saved.example/v1\nGOD_LLM_API_KEY=fixture-secret\n"
        "GOD_LLM_MODEL=saved-model\n",
        encoding="utf-8",
    )
    app = FastAPI()
    app.include_router(god_setup.router)
    response = TestClient(app).post(
        "/api/v1/god/setup/test-connection",
        json={"GOD_LLM_API_BASE": "https://new.example/v1"},
    )
    assert response.json() == {"model": "missing_key", "codex": None}


@pytest.mark.parametrize("endpoint", ["model-config", "generate-draft", "publish"])
def test_setup_rejects_reuse_of_a_saved_key_for_a_different_origin(monkeypatch, tmp_path, endpoint):
    _configure_tmp_god(monkeypatch, tmp_path)
    env_file = tmp_path / ".env"
    original = "GOD_LLM_API_BASE=https://saved.invalid/v1\nGOD_LLM_API_KEY=fixture-key\nGOD_LLM_MODEL=fixture-model\n"
    env_file.write_text(original, encoding="utf-8")

    async def mock_completion(**_):
        return _raw_draft()

    monkeypatch.setattr(god_setup, "_call_openai_compatible", mock_completion)
    config = {"GOD_LLM_API_BASE": "https://replacement.invalid/v1"}
    payload = config if endpoint == "model-config" else {"model_config": config, "basics": {}, "draft": _raw_draft()}
    app = FastAPI()
    app.include_router(god_setup.router)
    response = TestClient(app).post(f"/api/v1/god/setup/{endpoint}", json=payload)

    assert response.status_code == 400
    assert env_file.read_text(encoding="utf-8") == original
    assert not (tmp_path / ".god").exists()
    assert not (tmp_path / "quick_experiments").exists()


def test_save_model_config_keeps_same_origin_key_and_accepts_a_replacement(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    (tmp_path / ".env").write_text(
        "GOD_LLM_API_BASE=https://saved.invalid/v1\nGOD_LLM_API_KEY=fixture-key\n",
        encoding="utf-8",
    )
    anyio.run(god_setup.save_model_config, ModelConfigPayload(
        GOD_LLM_API_BASE="https://saved.invalid:443/another-path", GOD_BACKEND_PORT="8007", GOD_FRONTEND_PORT="5178",
    ))
    assert god_setup._read_env()["GOD_LLM_API_KEY"] == "fixture-key"
    assert god_setup._read_env()["GOD_BACKEND_PORT"] == "8007"
    assert god_setup._read_env()["GOD_FRONTEND_PORT"] == "5178"

    anyio.run(god_setup.save_model_config, ModelConfigPayload(
        GOD_LLM_API_BASE="https://replacement.invalid/v1", GOD_LLM_API_KEY="replacement-key",
    ))
    env = god_setup._read_env()
    assert env["GOD_LLM_API_BASE"] == "https://replacement.invalid/v1"
    assert env["GOD_LLM_API_KEY"] == "replacement-key"


@pytest.mark.parametrize(("key", "value"), [
    ("GOD_BACKEND_PORT", "99999"), ("GOD_BACKEND_PORT", "0"), ("GOD_FRONTEND_PORT", "not-a-port"),
])
def test_save_model_config_rejects_invalid_ports_without_saving(monkeypatch, tmp_path, key, value):
    _configure_tmp_god(monkeypatch, tmp_path)
    with pytest.raises(HTTPException) as exc:
        anyio.run(god_setup.save_model_config, ModelConfigPayload(**{key: value}))
    assert exc.value.status_code == 400
    assert not (tmp_path / ".env").exists()


def test_codex_connection_accepts_a_slow_temporary_turn(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)

    async def ready():
        return "ready"

    async def start(_brain, context):
        assert not context.enable_memory and context.work_dir is None

    async def ask(_brain, request):
        assert request.prompt == "Reply with OK."
        loop = asyncio.get_running_loop()
        reply = asyncio.Event()
        loop.call_later(45, reply.set)
        now = loop.time
        with monkeypatch.context() as clock:
            clock.setattr(loop, "time", lambda: now() + 46)
            await reply.wait()
        return "OK"

    monkeypatch.setattr(god_setup, "codex_login_status", ready)
    monkeypatch.setattr("agentsociety2.agent.brains.codex.CodexBrain.start", start)
    monkeypatch.setattr("agentsociety2.agent.brains.codex.CodexBrain.ask", ask)
    assert anyio.run(god_setup.test_model_connection, ModelConfigPayload(
        GOD_AGENT_BACKEND="codex",
    )) == {"model": "missing_key", "codex": "connected"}
    assert not (tmp_path / ".env").exists()


def test_save_model_config_does_not_write_empty_model_default(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)

    anyio.run(
        god_setup.save_model_config,
        ModelConfigPayload(GOD_LLM_API_BASE="https://api.openai.com/v1"),
    )

    env_text = (tmp_path / ".env").read_text(encoding="utf-8")
    assert "GOD_LLM_API_BASE=https://api.openai.com/v1" in env_text
    assert "GOD_LLM_MODEL=" not in env_text


@pytest.mark.parametrize("value", ["model\nINJECTED=1", "model\rINJECTED=1", "model\u2028INJECTED=1", "$(id)", "`id`", "model;id"])
def test_model_config_rejects_env_injection_without_changing_file(monkeypatch, tmp_path, value):
    _configure_tmp_god(monkeypatch, tmp_path)
    env_file = tmp_path / ".env"
    original = "# retained\nGOD_LLM_MODEL=old-model\n"
    env_file.write_text(original, encoding="utf-8")
    app = FastAPI()
    app.include_router(god_setup.router)

    response = TestClient(app).post(
        "/api/v1/god/setup/model-config",
        json={"GOD_LLM_MODEL": value, "GOD_LLM_API_KEY": "sk-test"},
    )

    assert response.status_code == 400
    assert value not in response.json()["detail"]
    assert env_file.read_text(encoding="utf-8") == original


def test_image_config_uses_same_env_validation(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    with pytest.raises(HTTPException) as exc:
        god_setup._write_image_env_values({"IMAGE_GEN_MODEL_NAME": "model\nINJECTED=1"})
    assert exc.value.status_code == 400
    assert not (tmp_path / ".env").exists()


def test_model_config_keeps_valid_values_and_filters_unknown_keys(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    god_setup._write_model_env_values({
        "GOD_LLM_MODEL": "provider/model-v1:free",
        "GOD_LLM_API_KEY": "sk-test_123+/=",
        "GOD_LLM_API_BASE": "http://[::1]:11434/v1",
        "PATH": "/tmp/untrusted",
    })
    values = god_setup._read_env()
    assert values["GOD_LLM_MODEL"] == "provider/model-v1:free"
    assert values["GOD_LLM_API_KEY"] == "sk-test_123+/="
    assert values["GOD_LLM_API_BASE"] == "http://[::1]:11434/v1"
    assert "PATH" not in values


@pytest.mark.parametrize("model_config", [
    ModelConfigPayload(GOD_LLM_MODEL="model\nINJECTED=1"),
    ModelConfigPayload(GOD_FRONTEND_PORT="-1"),
])
def test_publish_rejects_bad_config_before_creating_experiment(monkeypatch, tmp_path, model_config):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_test_map_package(tmp_path, "the_ville")
    with pytest.raises(HTTPException) as exc:
        anyio.run(god_setup.publish_experiment, PublishRequest(
            draft=_raw_draft(),
            model_config=model_config,
        ))
    assert exc.value.status_code == 400
    assert not (tmp_path / "quick_experiments").exists()


def test_image_config_rejects_bad_values_before_generation(monkeypatch, tmp_path):
    from agentsociety2.backend.routers import map_studio

    _configure_tmp_god(monkeypatch, tmp_path)
    for resolve in (god_setup._resolve_image_config, map_studio._submitted_image_env):
        with pytest.raises(HTTPException) as exc:
            resolve({"image_api_key": "sk-test", "image_model": "model\nINJECTED=1"})
        assert exc.value.status_code == 400


def test_normalize_draft_uses_selected_map_package(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_test_map_package(tmp_path, "the_ville")
    _write_test_map_package(tmp_path, "lab_map")

    raw = _raw_draft()
    draft = god_setup._normalize_draft(
        raw,
        DraftBasics(
            title="Lab Scenario",
            background="Coordinate a lab handoff.",
            agent_count=2,
            map_id="lab_map",
        ),
    )

    env = draft["init_config"]["env_modules"][0]["kwargs"]
    assert env["map_id"] == "lab_map"
    assert env["map_manifest_path"] == "custom/maps/lab_map/map.yaml"
    assert draft["experiment_context"]["map_id"] == "lab_map"
    assert set(env["initial_locations"].values()) <= {"lab", "yard"}


def test_generate_draft_normalizes_model_output(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setattr(god_setup, "_known_location_ids", lambda: ["school", "park", "cafe"])

    async def fake_call(**_kwargs):
        return _raw_draft()

    monkeypatch.setattr(god_setup, "_call_openai_compatible", fake_call)

    draft = anyio.run(
        god_setup.generate_draft,
        GenerateDraftRequest(
            model_config=ModelConfigPayload(GOD_LLM_API_KEY="sk-test", GOD_LLM_MODEL="qwen-plus"),
            basics=DraftBasics(
                title="Stanford Prison Adaptation",
                background="A bounded simulation about assigned authority roles.",
                agent_count=2,
            ),
        ),
    )

    assert len(draft["init_config"]["agents"]) == 2
    first_profile = draft["init_config"]["agents"][0]["kwargs"]["profile"]
    assert first_profile["scenario_role"] == "coordinator"
    assert draft["init_config"]["agents"][0]["kwargs"]["experiment_context"]["title"] == "Stanford Prison Adaptation"
    assert draft["init_config"]["env_modules"][0]["kwargs"]["initial_locations"]["2"] in {"school", "park", "cafe"}
    assert draft["warnings"]
    latest = json.loads((tmp_path / ".god" / "run" / "latest-draft.json").read_text(encoding="utf-8"))
    assert latest["basics"]["background"] == "A bounded simulation about assigned authority roles."
    assert latest["draft"]["experiment_context"]["title"] == "Stanford Prison Adaptation"


def test_generate_draft_requires_explicit_model(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)

    with pytest.raises(HTTPException) as exc_info:
        anyio.run(
            god_setup.generate_draft,
            GenerateDraftRequest(
                model_config=ModelConfigPayload(GOD_LLM_API_KEY="sk-test"),
                basics=DraftBasics(agent_count=2),
            ),
        )

    assert exc_info.value.status_code == 400
    assert "GOD_LLM_MODEL is required" in str(exc_info.value.detail)


def test_latest_draft_route_is_empty_when_missing(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    app = FastAPI()
    app.include_router(god_setup.router)

    response = TestClient(app).get("/api/v1/god/setup/latest-draft")

    assert response.status_code == 200
    assert response.json()["draft"] is None


def test_latest_draft_route_returns_persisted_setup_draft(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    latest_path = tmp_path / ".god" / "run" / "latest-draft.json"
    latest_path.parent.mkdir(parents=True)
    latest_path.write_text(
        json.dumps(
            {
                "generated_at": "2026-05-27T00:00:00+00:00",
                "basics": {
                    "title": "Moon Tower",
                    "background": "A generated moon base draft.",
                    "agent_count": 2,
                    "map_id": "moon_tower",
                    "language": "zh",
                    "start_t": "2026-05-11T08:20:00+08:00",
                    "num_steps": 4,
                    "tick": 1800,
                    "movement_tiles_per_second": 8,
                    "movement_min_steps_per_trip": 3,
                },
                "draft": _raw_draft(),
            }
        ),
        encoding="utf-8",
    )
    app = FastAPI()
    app.include_router(god_setup.router)

    response = TestClient(app).get("/api/v1/god/setup/latest-draft")

    assert response.status_code == 200
    payload = response.json()
    assert payload["draft"]["experiment_context"]["title"] == "Stanford Prison Adaptation"
    assert payload["basics"]["map_id"] == "moon_tower"


def test_generate_draft_uses_saved_api_base_when_request_omits_it(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setenv("GOD_LLM_API_BASE", "https://api.openai.com/v1")
    (tmp_path / ".env").write_text(
        "GOD_LLM_API_KEY=sk-env-key\n"
        "GOD_LLM_API_BASE=https://dashscope.aliyuncs.com/compatible-mode/v1\n"
        "GOD_LLM_MODEL=qwen-plus\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(god_setup, "_known_location_ids", lambda: ["school", "park", "cafe"])
    captured = {}

    async def fake_call(**kwargs):
        captured.update(kwargs)
        return _raw_draft()

    monkeypatch.setattr(god_setup, "_call_openai_compatible", fake_call)

    anyio.run(
        god_setup.generate_draft,
        GenerateDraftRequest(
            model_config=ModelConfigPayload(),
            basics=DraftBasics(agent_count=2),
        ),
    )

    assert captured["api_base"] == "https://dashscope.aliyuncs.com/compatible-mode/v1"
    assert captured["model"] == "qwen-plus"


def test_generate_draft_falls_back_to_default_map_when_selected_missing(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    _write_test_map_package(tmp_path, "the_ville")
    captured = {}

    async def fake_call(**kwargs):
        captured["package"] = kwargs["package"]
        return _raw_draft()

    monkeypatch.setattr(god_setup, "_call_openai_compatible", fake_call)

    draft = anyio.run(
        god_setup.generate_draft,
        GenerateDraftRequest(
            model_config=ModelConfigPayload(GOD_LLM_API_KEY="sk-test", GOD_LLM_MODEL="qwen-plus"),
            basics=DraftBasics(agent_count=2, map_id="missing_map"),
        ),
    )

    assert captured["package"].map_id == "the_ville"
    assert draft["experiment_context"]["map_id"] == "the_ville"


def test_normalize_draft_replaces_generic_agent_names(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setattr(god_setup, "_known_location_ids", lambda: ["school", "park", "cafe"])
    raw = _raw_draft()
    raw["init_config"]["agents"][0]["kwargs"]["name"] = "Jiuwen Agent 1"
    raw["init_config"]["agents"][0]["kwargs"]["profile"]["name"] = "Jiuwen Agent 1"

    draft = god_setup._normalize_draft(
        raw,
        DraftBasics(
            title="角色压力观察",
            background="安全版监狱角色压力实验，观察权力、规则和沟通。",
            agent_count=2,
        ),
    )

    first = draft["init_config"]["agents"][0]
    assert first["kwargs"]["name"] != "Jiuwen Agent 1"
    assert first["kwargs"]["profile"]["name"] == first["kwargs"]["name"]
    assert first["kwargs"]["profile"]["role"] != "participant"


def test_normalize_draft_uses_public_channel_default(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setattr(god_setup, "_known_location_ids", lambda: ["school", "park", "cafe"])
    raw = _raw_draft()
    raw["init_config"]["env_modules"][0]["kwargs"].pop("default_group_name")

    draft = god_setup._normalize_draft(
        raw,
        DraftBasics(
            title="Lab Scenario",
            background="Coordinate a lab handoff.",
            agent_count=2,
        ),
    )

    env = draft["init_config"]["env_modules"][0]["kwargs"]
    assert env["default_group_name"] == "Lab Scenario公开频道"


def test_normalize_draft_uses_english_public_channel_default(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setattr(god_setup, "_known_location_ids", lambda: ["school", "park", "cafe"])
    raw = _raw_draft()
    raw["init_config"]["env_modules"][0]["kwargs"].pop("default_group_name")

    draft = god_setup._normalize_draft(
        raw,
        DraftBasics(
            title="Lab Scenario",
            background="Coordinate a lab handoff.",
            agent_count=2,
            language="en",
        ),
    )

    env = draft["init_config"]["env_modules"][0]["kwargs"]
    assert env["default_group_name"] == "Lab Scenario Public Channel"


def test_normalize_draft_backfills_scenario_specific_agents(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setattr(god_setup, "_known_location_ids", lambda: ["home", "school", "cafe", "market", "park"])

    draft = god_setup._normalize_draft(
        {"init_config": {"agents": []}},
        DraftBasics(
            title="早高峰协作实验",
            background="小镇早高峰，居民需要在咖啡馆和市场之间协调采购清单和交接时间。",
            agent_count=2,
        ),
    )

    agents = draft["init_config"]["agents"]
    profiles = [agent["kwargs"]["profile"] for agent in agents]
    assert all(agent["kwargs"]["enable_skill_runtime"] is True for agent in agents)
    assert agents[0]["kwargs"]["skill_ids"] != agents[1]["kwargs"]["skill_ids"]
    assert "skills" not in profiles[0]
    assert "采购" in profiles[1]["persona"]


def test_normalize_draft_removes_legacy_jiuwen_runtime_fields(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setattr(god_setup, "_known_location_ids", lambda: ["school", "park", "cafe"])
    raw = _raw_draft()
    raw["init_config"]["agents"][0]["kwargs"].update(
        {
            "enable_skill_runtime": False,
            "common_skill_ids": [],
            "skill_ids": [],
            "enable_daily_life": True,
            "daily_life_skill_path": "legacy.py",
            "skill_runtime_skill_names": ["legacy.daily"],
        }
    )
    raw["init_config"]["agents"][0]["kwargs"]["profile"]["skills"] = ["class.learn"]

    draft = god_setup._normalize_draft(
        raw,
        DraftBasics(
            title="Legacy Config",
            background="Coordinate classroom research.",
            agent_count=2,
        ),
    )

    kwargs = draft["init_config"]["agents"][0]["kwargs"]
    assert kwargs["enable_skill_runtime"] is True
    assert kwargs["common_skill_ids"] == god_setup.COMMON_SKILL_IDS
    assert kwargs["skill_ids"] == ["class.learn"]
    assert "skills" not in kwargs["profile"]
    assert "enable_daily_life" not in kwargs
    assert "daily_life_skill_path" not in kwargs
    assert "skill_runtime_skill_names" not in kwargs


def test_generate_draft_accepts_empty_basics_with_defaults(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setattr(god_setup, "_known_location_ids", lambda: ["school", "park", "cafe"])

    captured = {}

    async def fake_call(**kwargs):
        captured["basics"] = kwargs["basics"]
        return {}

    monkeypatch.setattr(god_setup, "_call_openai_compatible", fake_call)

    draft = anyio.run(
        god_setup.generate_draft,
        GenerateDraftRequest(
            model_config=ModelConfigPayload(GOD_LLM_API_KEY="sk-test", GOD_LLM_MODEL="qwen-plus"),
            basics={},
        ),
    )

    assert captured["basics"].background
    assert captured["basics"].agent_count == 10
    assert draft["experiment_context"]["background"] == captured["basics"].background
    assert len(draft["init_config"]["agents"]) == 10


def test_generate_draft_reports_timeout_as_gateway_timeout(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)

    async def fake_call(**_kwargs):
        raise asyncio.TimeoutError

    monkeypatch.setattr(god_setup, "_call_openai_compatible", fake_call)

    with pytest.raises(HTTPException) as exc_info:
        anyio.run(
            god_setup.generate_draft,
            GenerateDraftRequest(
                model_config=ModelConfigPayload(GOD_LLM_API_KEY="sk-test", GOD_LLM_MODEL="qwen-plus"),
                basics=DraftBasics(background="custom background"),
            ),
        )

    assert exc_info.value.status_code == 504
    assert "timed out" in str(exc_info.value.detail)


def test_publish_writes_new_experiment_context_and_start_request(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    monkeypatch.setattr(god_setup, "_known_location_ids", lambda: ["school", "park", "cafe"])

    result = anyio.run(
        god_setup.publish_experiment,
        PublishRequest(
            draft=_raw_draft(),
            model_config=ModelConfigPayload(GOD_LLM_API_KEY="sk-test", GOD_LLM_MODEL="qwen-plus"),
            requested_hypothesis_id="role_study",
            start_immediately=True,
        ),
    )

    exp_dir = Path(result["experiment_path"])
    context = json.loads((exp_dir / "init" / "experiment_context.json").read_text(encoding="utf-8"))
    init_config = json.loads((exp_dir / "init" / "init_config.json").read_text(encoding="utf-8"))
    current = json.loads((tmp_path / ".god" / "current_experiment.json").read_text(encoding="utf-8"))
    start_request = json.loads((tmp_path / ".god" / "run" / "start-request.json").read_text(encoding="utf-8"))

    assert context["title"] == "Stanford Prison Adaptation"
    assert init_config["agents"][0]["kwargs"]["experiment_context"]["title"] == context["title"]
    assert current["hypothesis_id"] == "role_study"
    assert current["map_id"] == "the_ville"
    assert start_request["hypothesis_id"] == "role_study"
    assert "GOD_EXPERIMENT=role_study" not in (tmp_path / ".env").read_text(encoding="utf-8")


def test_start_default_experiment_writes_current_and_start_request(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    default_dir = tmp_path / "quick_experiments" / "hypothesis_god_town" / "experiment_1" / "init"
    default_dir.mkdir(parents=True)
    (default_dir / "init_config.json").write_text("{}", encoding="utf-8")

    result = anyio.run(god_setup.start_default_experiment)

    assert result["hypothesis_id"] == "god_town"
    assert result["experiment_id"] == "1"
    current = json.loads((tmp_path / ".god" / "current_experiment.json").read_text(encoding="utf-8"))
    start_request = json.loads((tmp_path / ".god" / "run" / "start-request.json").read_text(encoding="utf-8"))
    assert current["hypothesis_id"] == "god_town"
    assert current["map_id"] == "the_ville"
    assert start_request["hypothesis_id"] == "god_town"


def test_start_default_experiment_can_select_pku_without_writing_env_map(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    (tmp_path / ".env").write_text("GOD_MAP_ID=the_ville\n", encoding="utf-8")
    default_dir = tmp_path / "quick_experiments" / "hypothesis_pku_trump_visit" / "experiment_1" / "init"
    default_dir.mkdir(parents=True)
    (default_dir / "init_config.json").write_text("{}", encoding="utf-8")

    result = anyio.run(
        god_setup.start_default_experiment,
        StartDefaultRequest(experiment_key="pku_trump_visit"),
    )

    assert result["hypothesis_id"] == "pku_trump_visit"
    assert result["map_id"] == "pku"
    current = json.loads((tmp_path / ".god" / "current_experiment.json").read_text(encoding="utf-8"))
    assert current["hypothesis_id"] == "pku_trump_visit"
    assert current["map_id"] == "pku"
    assert "GOD_MAP_ID=pku" not in (tmp_path / ".env").read_text(encoding="utf-8")


def test_start_default_experiment_uses_curated_registry_entry(monkeypatch, tmp_path):
    _configure_tmp_god(monkeypatch, tmp_path)
    workspace = tmp_path / "quick_experiments"
    workspace.mkdir(parents=True)
    (workspace / "experiment_registry.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "experiments": [
                    {
                        "key": "moon_role_study",
                        "label": "Moon Role Study",
                        "description": "A curated built-in ExperimentPack.",
                        "hypothesis_id": "moon_role_study",
                        "experiment_id": "1",
                        "map_id": "moon_base",
                        "public_slug": "moon-role-study",
                        "image": "assets/screenshots/map-the-ville.png",
                        "tags": ["role study"],
                        "agent_pack": "moon-role-cast",
                        "enabled": True,
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    init_dir = workspace / "hypothesis_moon_role_study" / "experiment_1" / "init"
    init_dir.mkdir(parents=True)
    (init_dir / "init_config.json").write_text("{}", encoding="utf-8")

    result = anyio.run(
        god_setup.start_default_experiment,
        StartDefaultRequest(experiment_key="moon_role_study"),
    )

    assert result["hypothesis_id"] == "moon_role_study"
    assert result["map_id"] == "moon_base"
    current = json.loads((tmp_path / ".god" / "current_experiment.json").read_text(encoding="utf-8"))
    start_request = json.loads((tmp_path / ".god" / "run" / "start-request.json").read_text(encoding="utf-8"))
    assert current["hypothesis_id"] == "moon_role_study"
    assert current["label"] == "Moon Role Study"
    assert current["map_id"] == "moon_base"
    assert start_request["hypothesis_id"] == "moon_role_study"


def test_complete_role_visuals_updates_missing_agent_images(monkeypatch, tmp_path):
    monkeypatch.setenv("GOD_ROOT", str(tmp_path))
    monkeypatch.setenv("GOD_ENV_FILE", str(tmp_path / ".env"))
    monkeypatch.setenv("LIVE_WORKSPACE_PATH", str(tmp_path / "agentsociety" / "quick_experiments"))
    package_root = tmp_path / "agentsociety" / "custom" / "maps" / "demo_map"
    (package_root / "characters").mkdir(parents=True)
    (package_root / "visuals").mkdir(parents=True)
    (package_root / "visuals" / "map.json").write_text(
        json.dumps(
            {
                "type": "map",
                "orientation": "orthogonal",
                "width": 2,
                "height": 2,
                "tilewidth": 32,
                "tileheight": 32,
                "tilesets": [],
                "layers": [
                    {"name": "Ground", "type": "tilelayer", "width": 2, "height": 2, "data": [0, 0, 0, 0]},
                    {"name": "Collisions", "type": "tilelayer", "width": 2, "height": 2, "data": [0, 0, 0, 0]},
                ],
            }
        ),
        encoding="utf-8",
    )
    (package_root / "map.yaml").write_text(
        "\n".join(
            [
                "schema_version: 1",
                "map_id: demo_map",
                "display_name: Demo Map",
                "tiled_map_path: visuals/map.json",
                "tile_size: 32",
                "character_root: characters",
                "locations:",
                "- id: plaza",
                "  name: Plaza",
                "  anchor_tile: {x: 0, y: 0}",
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

    async def fake_generate(**kwargs):
        filename = f"Generated_Agent_{kwargs['agent_id']}_demo.png"
        (package_root / "characters" / filename).write_bytes(b"png")
        return god_setup.AgentStudioCharacterAsset(
            sprite_name=Path(filename).stem,
            filename=filename,
            image_url=f"/api/v1/god/setup/agent-studio/characters/demo_map/{filename}",
            frame_width=32,
            frame_height=32,
            generated_from_photo=False,
            source={"map_id": "demo_map"},
        )

    monkeypatch.setattr(god_setup, "_generate_agent_sprite_asset", fake_generate)
    draft = {
        "experiment_context": {"title": "Demo", "background": "A demo scenario", "map_id": "demo_map"},
        "init_config": {
            "env_modules": [{"module_type": "PixelTownSocialEnv", "kwargs": {"map_id": "demo_map"}}],
            "agents": [
                {
                    "agent_id": 1,
                    "agent_type": "JiuwenClawAgent",
                    "kwargs": {
                        "id": 1,
                        "name": "Ada",
                        "profile": {"name": "Ada", "role": "student", "persona": "curious"},
                    },
                }
            ],
        },
        "steps": {},
        "readme": "",
        "warnings": [],
    }

    result = anyio.run(
        god_setup.complete_role_visuals,
        god_setup.CompleteRoleVisualsRequest(draft=draft),
    )

    agent = result.draft["init_config"]["agents"][0]
    assert result.completed_count == 1
    assert result.failed_count == 0
    assert agent["kwargs"]["profile"]["appearance"]["character_sprite"] == "Generated_Agent_1_demo"
    assert agent["kwargs"]["profile"]["agent_studio"]["character_asset"]["filename"] == "Generated_Agent_1_demo.png"
