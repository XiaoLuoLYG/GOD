from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from pathlib import Path
from zipfile import ZipFile

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from agentsociety2.backend.routers import live_experiments, package_imports
from agentsociety2.backend.services import package_imports as package_import_service


def _client(monkeypatch, tmp_path: Path) -> TestClient:
    monkeypatch.setenv("GOD_ROOT", str(tmp_path))
    monkeypatch.setenv("LIVE_WORKSPACE_PATH", str(tmp_path / "agentsociety" / "quick_experiments"))
    app = FastAPI()
    app.include_router(package_imports.router)
    return TestClient(app)


def _write_map_pack_zip(tmp_path: Path) -> Path:
    source = tmp_path / "source"
    map_dir = source / "map"
    (map_dir / "visuals").mkdir(parents=True)
    (map_dir / "visuals" / "map.json").write_text(
        '{"type":"map","orientation":"orthogonal","width":1,"height":1,"tilewidth":32,"tileheight":32,"tilesets":[],"layers":[{"name":"Collisions","type":"tilelayer","width":1,"height":1,"data":[0]}]}',
        encoding="utf-8",
    )
    (map_dir / "map.yaml").write_text(
        "schema_version: 1\nmap_id: demo_map\ndisplay_name: Demo Map\ntiled_map_path: visuals/map.json\ntile_size: 32\nlocations:\n- id: plaza\n  name: Plaza\n  anchor_tile: {x: 0, y: 0}\ninteractions: []\n",
        encoding="utf-8",
    )
    zip_path = tmp_path / "map.zip"
    with ZipFile(zip_path, "w") as archive:
        for path in map_dir.rglob("*"):
            if path.is_file():
                archive.write(path, path.relative_to(map_dir))
    return zip_path


def test_import_preview_rejects_unknown_zip(monkeypatch, tmp_path: Path) -> None:
    client = _client(monkeypatch, tmp_path)
    zip_path = tmp_path / "unknown.zip"
    with ZipFile(zip_path, "w") as archive:
        archive.writestr("notes.txt", "hello")

    with zip_path.open("rb") as file:
        response = client.post(
            "/api/v1/god/packages/import-preview",
            files={"file": ("unknown.zip", file, "application/zip")},
        )

    assert response.status_code == 400
    assert "Could not identify package type" in response.text


def test_import_preview_rejects_replay_data_archive(monkeypatch, tmp_path: Path) -> None:
    client = _client(monkeypatch, tmp_path)
    zip_path = tmp_path / "god-town-replay-data.zip"
    with ZipFile(zip_path, "w") as archive:
        archive.writestr("timeline.json", "[]")
        archive.writestr("steps/000000.json", "{}")
        archive.writestr("agents/profiles.json", "[]")
        archive.writestr("map/map.json", "{}")

    with zip_path.open("rb") as file:
        response = client.post(
            "/api/v1/god/packages/import-preview",
            files={"file": (zip_path.name, file, "application/zip")},
        )

    assert response.status_code == 400
    assert "Replay archives are viewable replay data" in response.text


def test_import_preview_cleans_staging_when_extract_fails(monkeypatch, tmp_path: Path) -> None:
    zip_path = tmp_path / "bad.zip"
    with ZipFile(zip_path, "w") as archive:
        archive.writestr("../escape.txt", "nope")
    staging = tmp_path / "staging"
    monkeypatch.setattr(
        package_import_service.package_archives,
        "temp_staging_dir",
        lambda _prefix: staging,
    )

    with pytest.raises(ValueError, match="escapes extract root"):
        package_import_service.create_preview(
            zip_path,
            agentsociety_root=tmp_path / "agentsociety",
            workspace_root=tmp_path / "workspace",
        )

    assert not staging.exists()


def test_map_import_preview_and_install(monkeypatch, tmp_path: Path) -> None:
    client = _client(monkeypatch, tmp_path)
    zip_path = _write_map_pack_zip(tmp_path)

    with zip_path.open("rb") as file:
        preview = client.post(
            "/api/v1/god/packages/import-preview",
            files={"file": ("map.zip", file, "application/zip")},
        )
    assert preview.status_code == 200
    payload = preview.json()
    assert payload["package_type"] == "map"
    assert payload["resource_id"] == "demo_map"

    install = client.post(
        "/api/v1/god/packages/install",
        json={"preview_token": payload["preview_token"], "conflict_strategy": "save_as"},
    )

    assert install.status_code == 200
    assert (tmp_path / "agentsociety" / "custom" / "maps" / "demo_map" / "map.yaml").exists()


def test_map_install_chooses_unused_ids_and_can_retry_an_explicit_conflict(monkeypatch, tmp_path: Path) -> None:
    client = _client(monkeypatch, tmp_path)
    zip_path = _write_map_pack_zip(tmp_path)

    def preview_token() -> str:
        response = client.post(
            "/api/v1/god/packages/import-preview",
            files={"file": ("map.zip", zip_path.read_bytes(), "application/zip")},
        )
        assert response.status_code == 200
        return response.json()["preview_token"]

    install_url = "/api/v1/god/packages/install"
    for expected_id in ("demo_map", "demo_map_2", "demo_map_3"):
        response = client.post(install_url, json={"preview_token": preview_token()})
        assert response.status_code == 200
        assert response.json()["resource_id"] == expected_id

    token = preview_token()
    conflict = client.post(install_url, json={"preview_token": token, "requested_id": "demo_map_2"})
    assert conflict.status_code == 400
    assert "already exists" in conflict.json()["detail"]
    retried = client.post(install_url, json={"preview_token": token, "requested_id": "another_map"})
    assert retried.status_code == 200
    assert retried.json()["resource_id"] == "another_map"


def test_install_preview_cleans_staging_when_rezip_fails(monkeypatch, tmp_path: Path) -> None:
    zip_path = _write_map_pack_zip(tmp_path)
    preview = package_import_service.create_preview(
        zip_path,
        agentsociety_root=tmp_path / "agentsociety",
        workspace_root=tmp_path / "workspace",
    )
    staging = preview.staging_root

    def fail_zip(_source: Path, _target: Path) -> Path:
        raise RuntimeError("zip failed")

    monkeypatch.setattr(package_import_service.package_archives, "zip_directory", fail_zip)

    with pytest.raises(RuntimeError, match="zip failed"):
        package_import_service.install_preview(
            preview_token=preview.token,
            conflict_strategy="save_as",
            agentsociety_root=tmp_path / "agentsociety",
            workspace_root=tmp_path / "workspace",
        )

    assert not staging.exists()


def test_experiment_preview_uses_zip_name_when_old_pack_has_no_id(monkeypatch, tmp_path: Path) -> None:
    client = _client(monkeypatch, tmp_path)
    zip_path = tmp_path / "god-town-experiment-pack.zip"
    with ZipFile(zip_path, "w") as archive:
        archive.writestr(
            "init/init_config.json",
            '{"env_modules":[{"module_type":"PixelTownSocialEnv","kwargs":{"map_id":"the_ville"}}],"agents":[{"agent_id":1,"agent_type":"JiuwenClawAgent","kwargs":{"id":1}}]}',
        )
        archive.writestr(
            "init/steps.yaml",
            "start_t: '2026-05-11T08:20:00+08:00'\nsteps:\n- type: run\n  num_steps: 1\n  tick: 600\n",
        )

    with zip_path.open("rb") as file:
        preview = client.post(
            "/api/v1/god/packages/import-preview",
            files={"file": (zip_path.name, file, "application/zip")},
        )

    assert preview.status_code == 200
    assert preview.json()["resource_id"] == "god-town"


def test_experiment_import_warns_and_installs_setup_without_run(monkeypatch, tmp_path: Path) -> None:
    client = _client(monkeypatch, tmp_path)
    zip_path = tmp_path / "god-town-experiment-pack.zip"
    init_config = {
        "env_modules": [
            {
                "module_type": "PixelTownSocialEnv",
                "kwargs": {
                    "map_id": "the_ville",
                    "map_manifest_path": "/Users/example/GOD/agentsociety/custom/maps/the_ville/map.yaml",
                },
            }
        ],
        "agents": [
            {
                "agent_id": 1,
                "agent_type": "JiuwenClawAgent",
                "kwargs": {
                    "id": 1,
                    "name": "Alice",
                    "profile": {"name": "Alice"},
                    "session_id": "local-run-agent-1",
                    "trusted_dirs": ["/Users/example/GOD/agentsociety"],
                },
            }
        ],
    }
    with ZipFile(zip_path, "w") as archive:
        archive.writestr("init/init_config.json", json.dumps(init_config))
        archive.writestr(
            "init/steps.yaml",
            "start_t: '2026-05-11T08:20:00+08:00'\nsteps:\n- type: run\n  num_steps: 1\n  tick: 600\n",
        )
        archive.writestr("run.sh", "#!/usr/bin/env bash\n")
        archive.writestr("run/sqlite.db", "db")
        archive.writestr("run/thread_messages.jsonl", "{}")
        archive.writestr("run/agents/1/.runtime/agent_state_snapshot.json", "{}")
        archive.writestr("run_2/sqlite.db", "db")

    with zip_path.open("rb") as file:
        preview = client.post(
            "/api/v1/god/packages/import-preview",
            files={"file": (zip_path.name, file, "application/zip")},
        )
    assert preview.status_code == 200
    payload = preview.json()
    assert any("ignored run content" in warning for warning in payload["validation"]["warnings"])

    install = client.post(
        "/api/v1/god/packages/install",
        json={"preview_token": payload["preview_token"], "conflict_strategy": "save_as"},
    )

    assert install.status_code == 200
    target = Path(install.json()["install_path"])
    assert target.joinpath("init", "init_config.json").exists()
    installed_text = target.joinpath("init", "init_config.json").read_text(encoding="utf-8")
    assert "session_id" not in installed_text
    assert "trusted_dirs" not in installed_text
    assert "/Users/" not in installed_text
    assert target.joinpath("run.sh").exists()
    assert not target.joinpath("run").exists()
    assert not target.joinpath("run_2").exists()

    copy_preview = client.post(
        "/api/v1/god/packages/import-preview",
        files={"file": (zip_path.name, zip_path.read_bytes(), "application/zip")},
    ).json()
    assert copy_preview["conflict"]
    copied = client.post(
        "/api/v1/god/packages/install", json={"preview_token": copy_preview["preview_token"]},
    )
    assert copied.status_code == 200
    assert copied.json()["resource_id"] == f'{install.json()["resource_id"]}_2'


def _preview_town(client, tmp_path, prefix="", with_context=True):
    path = tmp_path / "town-experiment-pack.zip"
    with ZipFile(path, "w") as archive:
        archive.writestr(
            f"{prefix}init/init_config.json",
            '{"env_modules":[{"module_type":"PixelTownSocialEnv","kwargs":{"map_id":"the_ville"}}],'
            '"agents":[{"agent_id":1,"agent_type":"ScriptedPixelTownAgent","kwargs":{"id":1}}]}',
        )
        archive.writestr(
            f"{prefix}init/steps.yaml",
            "start_t: '2026-05-11T08:20:00+08:00'\nsteps:\n- type: run\n  num_steps: 1\n  tick: 600\n",
        )
        if with_context:
            archive.writestr(f"{prefix}init/experiment_context.json", '{"hypothesis_id":"town"}')

    return client.post(
        "/api/v1/god/packages/import-preview",
        files={"file": (path.name, path.read_bytes(), "application/zip")},
    ).json()


@pytest.mark.parametrize(
    ("strategy", "with_context", "expected_hypothesis"),
    [("overwrite", True, "town"), ("overwrite", False, "town"), ("save_as", True, "town_2")],
)
def test_wrapped_experiment_keeps_its_number_through_install_and_start(
    monkeypatch, tmp_path, strategy, with_context, expected_hypothesis,
):
    client = _client(monkeypatch, tmp_path)
    workspace = tmp_path / "agentsociety/quick_experiments"
    first = workspace / "hypothesis_town/experiment_1/run/sqlite.db"
    second = workspace / "hypothesis_town/experiment_2"
    first.parent.mkdir(parents=True)
    first.write_bytes(b"keep this replay")
    second.mkdir()
    (second / "old.txt").write_bytes(b"old setup")
    preview = _preview_town(client, tmp_path, "experiment_2/", with_context)
    assert preview["conflict"] and Path(preview["install_path"]) == second.resolve()
    assert preview["display_name"] == "town"
    response = client.post(
        "/api/v1/god/packages/install",
        json={"preview_token": preview["preview_token"], "conflict_strategy": strategy, "start_immediately": True},
    )
    assert response.status_code == 200, response.text
    assert first.read_bytes() == b"keep this replay"
    installed = workspace / f"hypothesis_{expected_hypothesis}/experiment_2"
    assert Path(response.json()["install_path"]) == installed.resolve()
    assert (installed / "init/init_config.json").is_file()
    assert (second / "old.txt").exists() == (strategy == "save_as")
    start = json.loads((tmp_path / ".god/run/start-request.json").read_text(encoding="utf-8"))
    assert (start["hypothesis_id"], start["experiment_id"]) == (expected_hypothesis, "2")


@pytest.mark.parametrize("kind", ["map", "agent"])
def test_import_preview_checks_the_directory_the_installer_uses(monkeypatch, tmp_path, kind):
    client = _client(monkeypatch, tmp_path)
    path = tmp_path / "demo.zip"
    if kind == "map":
        with ZipFile(_write_map_pack_zip(tmp_path)) as source, ZipFile(path, "w") as archive:
            for name in source.namelist():
                archive.writestr(name, source.read(name).replace(b"demo_map", b"Demo Name"))
        registry = "maps"
    else:
        with ZipFile(path, "w") as archive:
            archive.writestr(
                "agent_pack.yaml",
                "schema_version: 1\npack_id: Demo Name\ndisplay_name: Demo\n"
                "agents:\n- id: alice\n  name: Alice\n  profile_path: profile.json\n",
            )
            archive.writestr("profile.json", '{"name":"Alice"}')
        registry = "agent_packs"
    target = tmp_path / "agentsociety/custom" / registry / "Demo-Name"
    target.mkdir(parents=True)
    preview = client.post(
        "/api/v1/god/packages/import-preview",
        files={"file": (path.name, path.read_bytes(), "application/zip")},
    ).json()
    assert preview["conflict"] and preview["resource_id"] == "Demo-Name"
    assert Path(preview["install_path"]) == target.resolve()
    response = client.post("/api/v1/god/packages/install", json={"preview_token": preview["preview_token"]})
    assert response.status_code == 200, response.text
    assert response.json()["resource_id"] == "Demo-Name_2"
    assert not list(target.iterdir())


@pytest.mark.parametrize("change", ["id", "root", "new_conflict", "replaced"])
def test_overwrite_cannot_replace_a_different_package_than_previewed(monkeypatch, tmp_path, change):
    client = _client(monkeypatch, tmp_path)
    path = _write_map_pack_zip(tmp_path)
    target = tmp_path / "agentsociety/custom/maps/demo_map"
    if change != "new_conflict":
        target.mkdir(parents=True)
    token = client.post(
        "/api/v1/god/packages/import-preview",
        files={"file": (path.name, path.read_bytes(), "application/zip")},
    ).json()["preview_token"]
    request = {"preview_token": token, "conflict_strategy": "overwrite"}
    if change == "id":
        target = target.with_name("another")
        request["requested_id"] = "another"
    if change == "replaced":
        target.rename(target.with_name("previous"))
    if change == "root":
        monkeypatch.setenv("GOD_ROOT", str(tmp_path / "other"))
        target = tmp_path / "other/agentsociety/custom/maps/demo_map"
    target.mkdir(parents=True, exist_ok=True)
    (target / "original.txt").write_bytes(b"preserve")
    response = client.post("/api/v1/god/packages/install", json=request)
    assert response.status_code == 400
    assert (target / "original.txt").read_bytes() == b"preserve"
    package_import_service.cancel_preview(token)


@pytest.mark.parametrize("change", ["config", "replay", "repack", "start"])
def test_stale_experiment_preview_can_only_be_saved_as(monkeypatch, tmp_path, change):
    client = _client(monkeypatch, tmp_path)
    workspace = tmp_path / "agentsociety/quick_experiments"
    target = workspace / "hypothesis_town/experiment_2"
    config = target / "init/init_config.json"
    db = target / "run/sqlite.db"
    config.parent.mkdir(parents=True)
    config.write_bytes(b'{"name":"original"}')
    db.parent.mkdir()
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("CREATE TABLE frames (step INTEGER)")
        conn.execute("INSERT INTO frames VALUES (1)")

    token = _preview_town(client, tmp_path, "experiment_2/")["preview_token"]
    with monkeypatch.context() as patch:
        if change == "config":
            draft = config.with_suffix(".tmp")
            draft.write_bytes(b'{"name":"edited"}')
            draft.replace(config)
        elif change == "replay":
            with closing(sqlite3.connect(db)) as conn, conn:
                conn.execute("INSERT INTO frames VALUES (2)")
        elif change == "repack":
            repack = package_import_service._zip_staged_package

            def swap(source):
                archive = repack(source)
                target.rename(target.with_name("old"))
                target.mkdir()
                (target / "replacement").write_text("another experiment")
                return archive

            patch.setattr(package_import_service, "_zip_staged_package", swap)
        else:
            packs = package_import_service.experiment_packs
            copy = packs._copy_experiment_without_run
            manager = live_experiments.LiveExperimentManager()
            patch.setattr(live_experiments, "manager", manager)

            def start_session(*args, **kwargs):
                copy(*args, **kwargs)
                session = live_experiments.LiveExperimentSession(
                    workspace_path=workspace, hypothesis_id="town", experiment_id="2"
                )
                session.status = "waiting"
                manager._sessions[manager._key(str(workspace), "town", "2")] = session

            patch.setattr(packs, "_copy_experiment_without_run", start_session)

        url = "/api/v1/god/packages/install"
        response = client.post(url, json={
            "preview_token": token, "conflict_strategy": "overwrite", "start_immediately": True,
        })
        assert response.status_code == 400
        assert not (tmp_path / ".god/run/start-request.json").exists()

    retry = client.post(url, json={"preview_token": token, "conflict_strategy": "save_as"})
    assert retry.status_code == 200, retry.text
    assert Path(retry.json()["install_path"]) == workspace.resolve() / "hypothesis_town_2/experiment_2"
    if change == "repack":
        assert (target / "replacement").read_text() == "another experiment"
    else:
        assert json.loads(config.read_bytes())["name"] == ("edited" if change == "config" else "original")
        with closing(sqlite3.connect(db)) as conn:
            assert conn.execute("SELECT MAX(step) FROM frames").fetchone()[0] == (2 if change == "replay" else 1)


@pytest.mark.parametrize("state", ["initializing", "waiting", "running_step", "closing"])
def test_overwrite_protects_the_live_experiment_and_allows_save_as(monkeypatch, tmp_path, state):
    client = _client(monkeypatch, tmp_path)
    workspace = tmp_path / "agentsociety/quick_experiments"
    manager = live_experiments.LiveExperimentManager()
    monkeypatch.setattr(live_experiments, "manager", manager)
    session = live_experiments.LiveExperimentSession(
        workspace_path=workspace, hypothesis_id="town", experiment_id="1",
    )
    session.status = "stopped" if state == "closing" else state
    if state == "closing":
        session.replay_writer = object()  # stop sets the status before it finishes closing the writer.
    manager._sessions[manager._key(str(workspace), "town", "1")] = session
    session.run_dir.mkdir(parents=True, exist_ok=True)
    replay = session.run_dir / "sqlite.db"
    replay.write_bytes(b"original run")

    preview = _preview_town(client, tmp_path)
    assert preview["validation"]["ok"] and preview["conflict"]
    token = preview["preview_token"]
    url = "/api/v1/god/packages/install"
    response = client.post(url, json={
        "preview_token": token, "conflict_strategy": "overwrite", "start_immediately": True,
    })
    assert response.status_code == 400
    assert "Save As" in response.json()["detail"]
    assert not (tmp_path / ".god/run/start-request.json").exists()
    assert not (tmp_path / ".god/current_experiment.json").exists()
    copied = client.post(url, json={"preview_token": token, "conflict_strategy": "save_as"})
    assert copied.status_code == 200, copied.text
    assert copied.json()["resource_id"] == "town_2"
    assert replay.read_bytes() == b"original run"


def test_experiment_import_can_set_current_and_start(monkeypatch, tmp_path: Path) -> None:
    client = _client(monkeypatch, tmp_path)
    zip_path = tmp_path / "moon-role-study-experiment-pack.zip"
    with ZipFile(zip_path, "w") as archive:
        archive.writestr(
            "init/init_config.json",
            json.dumps(
                {
                    "env_modules": [
                        {
                            "module_type": "PixelTownSocialEnv",
                            "kwargs": {"map_id": "moon_base"},
                        }
                    ],
                    "agents": [
                        {
                            "agent_id": 1,
                            "agent_type": "JiuwenClawAgent",
                            "kwargs": {"id": 1, "name": "Lin", "profile": {"name": "Lin"}},
                        }
                    ],
                }
            ),
        )
        archive.writestr(
            "init/steps.yaml",
            "start_t: '2026-05-11T08:20:00+08:00'\nsteps:\n- type: run\n  num_steps: 1\n  tick: 600\n",
        )
        archive.writestr(
            "init/experiment_context.json",
            json.dumps({"title": "Moon Role Study", "map_id": "moon_base"}),
        )

    with zip_path.open("rb") as file:
        preview = client.post(
            "/api/v1/god/packages/import-preview",
            files={"file": (zip_path.name, file, "application/zip")},
        )
    assert preview.status_code == 200
    payload = preview.json()

    install = client.post(
        "/api/v1/god/packages/install",
        json={
            "preview_token": payload["preview_token"],
            "conflict_strategy": "save_as",
            "start_immediately": True,
        },
    )

    assert install.status_code == 200
    result = install.json()
    assert result["package_type"] == "experiment"
    assert result["hypothesis_id"] == "moon-role-study"
    assert result["experiment_id"] == "1"
    current = json.loads((tmp_path / ".god" / "current_experiment.json").read_text(encoding="utf-8"))
    start_request = json.loads((tmp_path / ".god" / "run" / "start-request.json").read_text(encoding="utf-8"))
    assert current["hypothesis_id"] == "moon-role-study"
    assert current["map_id"] == "moon_base"
    assert current["label"] == "Moon Role Study"
    assert start_request["hypothesis_id"] == "moon-role-study"
