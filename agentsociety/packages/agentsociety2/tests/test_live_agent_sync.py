"""Verify resident hot-load retry against the town and its SQLite profile table."""

import asyncio
import json
import runpy
import sqlite3
from contextlib import closing
from copy import deepcopy
from datetime import datetime
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from agentsociety2.backend.routers import live_experiments as live
from agentsociety2.env import RouterBase
from agentsociety2.society import cli
from agentsociety2.society.society import AgentSociety

CUSTOM = Path(__file__).resolve().parents[3] / "custom"
Town = runpy.run_path(str(CUSTOM / "envs/pixel_town_social_env.py"))["PixelTownSocialEnv"]
Resident = runpy.run_path(str(CUSTOM / "agents/scripted_pixel_town_agent.py"))[
    "ScriptedPixelTownAgent"
]


class OfflineRouter(RouterBase):
    async def ask(self, *args, **kwargs):
        raise AssertionError("No model calls expected")


def resident(number):
    return Resident(id=number, profile={"name": f"Resident {number}"})


@pytest.mark.parametrize(
    "failure", ["constructor", "town", "resident", "profiles", "cancel", "duplicate", "existing"]
)
def test_hot_load_failure_keeps_existing_town_and_allows_full_retry(tmp_path, monkeypatch, failure):
    async def scenario():
        session = live.LiveExperimentSession(
            workspace_path=tmp_path, hypothesis_id="demo", experiment_id="1", default_tick=60
        )
        config = session.experiment_path / "init" / "init_config.json"
        config.parent.mkdir(parents=True)
        config.write_text(
            json.dumps(
                {
                    "env_modules": [{"module_type": "PixelTownSocialEnv"}],
                    "agents": [
                        {
                            "agent_id": i,
                            "agent_type": "ScriptedPixelTownAgent",
                            "kwargs": {"id": i, "profile": {"name": f"Resident {i}"}},
                        }
                        for i in (1, 2, 3)
                    ],
                }
            )
        )
        original = config.read_bytes()
        town = Town(agent_id_name_pairs=[[1, "Alice"]])
        society = AgentSociety(
            agents=[resident(1)],
            env_router=OfflineRouter([town]),
            start_t=datetime(2026, 5, 31, 8, 20),
            run_dir=session.run_dir,
        )
        session.society = society
        await society.init()
        await session.init()

        def profiles():
            with closing(sqlite3.connect(session.run_dir / "sqlite.db")) as db:
                return [
                    row[0] for row in db.execute("SELECT id FROM core_agent_profile ORDER BY id")
                ]

        try:
            await town.send_group_message(1, 1, "保留这条消息")
            before = deepcopy(await town.dump())
            last_id = {"duplicate": 2, "existing": 1}.get(failure, 3)
            candidates = [resident(2), resident(last_id)]
            for agent in candidates:
                agent.close = AsyncMock()

            def make_resident(id, **kwargs):
                if failure == "constructor" and id == 3:
                    raise RuntimeError("constructor failed")
                return candidates[id - 2]

            with monkeypatch.context() as patch:
                patch.setattr(cli, "get_registered_agent_modules", lambda: [("ScriptedPixelTownAgent", make_resident)])
                if failure == "town":
                    register = town.add_agent

                    async def fail_second(**kwargs):
                        if kwargs["agent_id"] == 3:
                            raise RuntimeError("town")
                        return await register(**kwargs)

                    patch.setattr(town, "add_agent", fail_second)
                elif failure == "profiles":
                    patch.setattr(
                        society._replay_writer,
                        "write_batch",
                        AsyncMock(side_effect=RuntimeError("profiles")),
                    )
                elif failure in ("resident", "cancel"):
                    error = (
                        asyncio.CancelledError()
                        if failure == "cancel"
                        else RuntimeError("resident")
                    )
                    candidates[1].init = AsyncMock(side_effect=error)
                expected = {
                    "cancel": asyncio.CancelledError,
                    "duplicate": HTTPException,
                    "existing": HTTPException,
                }
                with pytest.raises(expected.get(failure, RuntimeError)):
                    await session.sync_agents_from_config()
            assert [a.id for a in society._agents] == profiles() == [1]
            assert (await town.dump()) == before
            assert config.read_bytes() == original
            assert session.status == "waiting"
            candidates[0].close.assert_awaited_once()
            if failure == "constructor":
                candidates[1].close.assert_not_called()
            else:
                candidates[1].close.assert_awaited_once()

            monkeypatch.setattr(
                cli, "get_registered_agent_modules", lambda: [("ScriptedPixelTownAgent", Resident)]
            )
            result = await session.sync_agents_from_config()
            assert result.added_agent_ids == [2, 3]
            assert result.skipped_agent_ids == [1]
            again = await session.sync_agents_from_config()
            assert again.added_agent_ids == []
            assert [a.id for a in society._agents] == profiles() == [1, 2, 3]
            assert (await town.dump())["state"]["groups"][1]["members"] == [1, 2, 3]
        finally:
            await session.stop()

    asyncio.run(scenario())


def test_sync_endpoint_suggests_recovery_without_exposing_runtime_details(monkeypatch):
    session = AsyncMock()
    session.sync_agents_from_config.side_effect = RuntimeError("private diagnostic")
    monkeypatch.setattr(live.manager, "get", lambda **kwargs: session)
    with pytest.raises(HTTPException) as error:
        asyncio.run(live.sync_live_agents("demo", "1", "sample"))
    assert error.value.status_code == 500
    assert "launcher logs" in error.value.detail
    assert "private diagnostic" not in error.value.detail
