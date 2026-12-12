"""Exercise skill imports against a disposable workspace and the real API routes."""

from io import BytesIO
from pathlib import Path
from unittest.mock import Mock
from zipfile import ZipFile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agentsociety2.backend.routers import agent_skills


@pytest.mark.parametrize("method", ["upload", "import"])
def test_install_once_and_keep_local_edits(method, tmp_path: Path, monkeypatch):
    registry = Mock()
    monkeypatch.setattr(agent_skills, "get_skill_registry", lambda: registry)
    app = FastAPI()
    app.include_router(agent_skills.router)
    client = TestClient(app)

    source = tmp_path / "input" / "town.notes"
    source.mkdir(parents=True)
    (source / "SKILL.md").write_text("Notes for the town.", encoding="utf-8")
    workspace = tmp_path / "workspace"
    dest = workspace / "custom" / "skills" / source.name

    def install():
        if method == "import":
            return client.post("/api/v1/agent-skills/import", json={
                "source_path": str(source), "workspace_path": str(workspace),
            })
        data = BytesIO()
        with ZipFile(data, "w") as archive:
            archive.write(source / "SKILL.md", f"{source.name}/SKILL.md")
            archive.writestr("__MACOSX/._notes", b"metadata")
            archive.writestr(".DS_Store", b"metadata")
        return client.post("/api/v1/agent-skills/upload", params={"workspace_path": str(workspace)},
                           files={"file": ("notes.zip", data.getvalue())})

    result = install()
    assert result.status_code == 200 and result.json()["name"] == source.name
    assert (dest / "SKILL.md").read_text(encoding="utf-8") == "Notes for the town."
    (dest / "SKILL.md").write_text("Local version", encoding="utf-8")
    (dest / "notes.txt").write_text("Keep this file", encoding="utf-8")
    conflict = install()
    assert (dest / "notes.txt").is_file(), "a repeated import deleted an existing file"
    assert (dest / "SKILL.md").read_text(encoding="utf-8") == "Local version"
    assert conflict.status_code == 409
    registry.scan_custom.assert_called_once_with(str(workspace))


def test_incomplete_upload_does_not_create_a_skill(tmp_path: Path):
    app = FastAPI()
    app.include_router(agent_skills.router)
    data = BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr("town.notes/notes.txt", "missing the manifest")
    response = TestClient(app).post(
        "/api/v1/agent-skills/upload", params={"workspace_path": str(tmp_path)},
        files={"file": ("notes.zip", data.getvalue())},
    )
    assert response.status_code == 400
    assert not (tmp_path / "custom" / "skills" / "town.notes").exists()
