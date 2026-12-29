"""Exercise live retries with a real replay database and offline agents."""

import asyncio
import json
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from agentsociety2.backend.routers import live_experiments as live
from agentsociety2.env import RouterBase
from agentsociety2.society import cli


class OfflineRouter(RouterBase):
    async def ask(self, *args, **kwargs):
        raise AssertionError("No model calls expected")


@pytest.fixture
def experiment(tmp_path, monkeypatch):
    init = tmp_path / "hypothesis_demo" / "experiment_1" / "init"
    init.mkdir(parents=True)
    (init / "init_config.json").write_text(
        '{"env_modules":[{"module_type":"Offline"}],'
        '"agents":[{"agent_id":1,"agent_type":"Resident","kwargs":{"id":1}}]}'
    )
    (init / "steps.yaml").write_text(
        'start_t: "2026-05-31T08:20:00+08:00"\nsteps: [{type: run, num_steps: 3, tick: 60}]\n'
    )
    monkeypatch.setenv("AGENTSOCIETY_LLM_API_KEY", "offline-test")
    monkeypatch.setattr(live.ExperimentRunner, "_create_env_modules", lambda *args: [])
    monkeypatch.setattr(live, "CodeGenRouter", lambda **kwargs: OfflineRouter([]))
    return dict(workspace_path=str(tmp_path), hypothesis_id="demo", experiment_id="1")


def resident():
    agent = Mock(id=1, init=AsyncMock(), step=AsyncMock(), close=AsyncMock())
    agent.name = "Alice"
    agent.get_profile.return_value = {}
    return agent


def test_failed_init_is_closed_and_retry_initializes_a_new_resident(experiment, monkeypatch):
    first, second = resident(), resident()
    first.init.side_effect = RuntimeError("resident unavailable")
    create = Mock(side_effect=[[first], [second]])
    monkeypatch.setattr(live.ExperimentRunner, "_create_agents", create)

    async def scenario():
        manager = live.LiveExperimentManager()
        with pytest.raises(RuntimeError, match="resident unavailable"):
            await manager.get_or_create(**experiment)
        a, b = await asyncio.gather(
            manager.get_or_create(**experiment), manager.get_or_create(**experiment)
        )
        try:
            assert a is b and a.status == "waiting"
            second.init.assert_awaited_once()
            first.close.assert_awaited_once()
            assert create.call_count == 2
        finally:
            await a.stop()

    asyncio.run(scenario())


@pytest.mark.parametrize("auto", [False, True])
def test_timed_out_step_releases_runtime_before_retry(experiment, monkeypatch, auto):
    first, second = resident(), resident()

    async def stall(*args):
        await asyncio.Event().wait()

    monkeypatch.setattr(
        live.ExperimentRunner, "_create_agents", Mock(side_effect=[[first], [second]])
    )

    async def scenario():
        manager = live.LiveExperimentManager()
        old = await manager.get_or_create(**experiment)
        writer = old.replay_writer
        ready = await old.run_step()
        old._step_timeout = 0.1
        first.step.side_effect = stall
        if auto:
            await old.set_auto(live.AutoRequest(max_steps=1))
            await old._auto_task
        else:
            with pytest.raises(HTTPException) as error:
                await old.run_step()
            assert error.value.status_code == 504
        failed = old.to_status()
        assert failed.status == "failed"
        assert "timed out after 0.1s" in failed.error
        assert failed.step_count == 1 and failed.simulation_time == ready.simulation_time
        assert not failed.auto_running
        assert not json.loads(old.pid_file.read_text())["auto_running"]
        retry = await manager.get_or_create(**experiment)
        try:
            assert retry is not old and retry.status == "waiting"
            assert writer._engine is None
            first.close.assert_awaited_once()
            assert "end_time" not in json.loads(retry.pid_file.read_text())
        finally:
            await retry.stop()

    asyncio.run(scenario())


def test_invalid_live_environment_is_an_http_error(experiment, monkeypatch):
    for prefix in ("", "CODER_", "NANO_"):
        monkeypatch.delenv(f"AGENTSOCIETY_{prefix}LLM_API_KEY", raising=False)
    with pytest.raises(HTTPException) as error:
        asyncio.run(live.LiveExperimentManager().get_or_create(**experiment))
    assert error.value.status_code == 503


def test_cancelled_start_disposes_writer_even_before_society_exists(experiment, monkeypatch):
    writers = []

    def cancel_router(**kwargs):
        writers.append(kwargs["replay_writer"])
        raise asyncio.CancelledError

    monkeypatch.setattr(live, "CodeGenRouter", cancel_router)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(live.LiveExperimentManager().get_or_create(**experiment))
    assert writers[0]._engine is None


@pytest.mark.parametrize("partial", [False, True])
def test_missing_experiment_files_do_not_create_a_run_folder(tmp_path, partial):
    path = tmp_path / "hypothesis_missing" / "experiment_1"
    if partial:
        (path / "init").mkdir(parents=True)
    with pytest.raises(HTTPException) as error:
        asyncio.run(
            live.LiveExperimentManager().get_or_create(
                workspace_path=str(tmp_path), hypothesis_id="missing", experiment_id="1"
            )
        )
    assert error.value.status_code == 404
    assert not (path / "run").exists()


@pytest.mark.parametrize("failure", ["resident", "environment"])
def test_failure_cancels_peer_before_closing_even_if_cleanup_raises(
    experiment, monkeypatch, failure
):
    first, peer = resident(), resident()
    peer.id = 2
    started = asyncio.Event()
    events = []

    async def pending(*args):
        try:
            started.set()
            await asyncio.Event().wait()
        finally:
            events.append("peer exited")

    async def fail(*args):
        await started.wait()
        raise RuntimeError("step failed")

    first.step.side_effect = fail
    first.close.side_effect = RuntimeError("close failed")
    peer.step.side_effect = pending
    peer.close.side_effect = lambda: events.append("peer closed")
    if failure == "environment":
        monkeypatch.setattr(live, "CodeGenRouter", lambda **kwargs: OfflineRouter([first, peer]))
        agents = []
    else:
        agents = [first, peer]
    monkeypatch.setattr(live.ExperimentRunner, "_create_agents", Mock(return_value=agents))

    async def scenario():
        session = await live.LiveExperimentManager().get_or_create(**experiment)
        writer = session.replay_writer
        with pytest.raises(RuntimeError, match="step failed"):
            await session.run_step()
        assert events == ["peer exited", "peer closed"]
        assert writer._engine is None

    asyncio.run(scenario())


def test_cancelled_live_step_allows_a_clean_retry(experiment, monkeypatch):
    first, second = resident(), resident()
    first.step.side_effect = asyncio.CancelledError
    monkeypatch.setattr(
        live.ExperimentRunner, "_create_agents", Mock(side_effect=[[first], [second]])
    )

    async def scenario():
        manager = live.LiveExperimentManager()
        session = await manager.get_or_create(**experiment)
        with pytest.raises(asyncio.CancelledError):
            await session.run_step()
        assert session.to_status().status == "failed"
        first.close.assert_awaited_once()
        retry = await manager.get_or_create(**experiment)
        assert retry.status == "waiting"
        await retry.stop()

    asyncio.run(scenario())


@pytest.mark.parametrize("auto", [False, True])
def test_cancel_during_step_notification_releases_writer_and_allows_retry(experiment, monkeypatch, auto):
    first, second = resident(), resident()
    monkeypatch.setattr(live.ExperimentRunner, "_create_agents", Mock(side_effect=[[first], [second]]))

    async def scenario():
        started = asyncio.Event()

        async def slow_send(payload):
            if payload["type"] == "step_started":
                started.set()
                await asyncio.Event().wait()

        manager = live.LiveExperimentManager()
        old = await manager.get_or_create(**experiment)
        writer = old.replay_writer
        await old.add_subscriber(Mock(accept=AsyncMock(), send_json=slow_send))
        if auto:
            await old.set_auto(live.AutoRequest(max_steps=1))
            task = old._auto_task
        else:
            task = asyncio.create_task(old.run_step())
        await asyncio.wait_for(started.wait(), 3)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        try:
            first.step.assert_not_called()
            assert old.status == "failed" and old.to_status().step_count == 0
            assert writer._engine is None
            retry = await manager.get_or_create(**experiment)
            try:
                assert retry is not old
                assert (await retry.run_step()).step_count == 1
                second.step.assert_awaited_once()
            finally:
                await retry.stop()
        finally:
            if old.society is not None:
                await old.stop()

    asyncio.run(scenario())


def test_cancel_auto_between_steps_keeps_completed_work(experiment, monkeypatch):
    monkeypatch.setattr(live.ExperimentRunner, "_create_agents", Mock(return_value=[resident()]))

    async def scenario():
        done = asyncio.Event()

        async def notify(payload):
            if payload["type"] == "step_completed":
                done.set()

        session = await live.LiveExperimentManager().get_or_create(**experiment)
        try:
            await session.add_subscriber(Mock(accept=AsyncMock(), send_json=notify))
            await session.set_auto(live.AutoRequest(interval_ms=5000))
            await asyncio.wait_for(done.wait(), 3)
            task = session._auto_task
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert session.status == "waiting" and not session.auto_running
            assert not json.loads(session.pid_file.read_text())["auto_running"]
            assert (await session.run_step()).step_count == 2
        finally:
            await session.stop()

    asyncio.run(scenario())


def test_failed_constructor_closes_earlier_residents_and_router(experiment, tmp_path, monkeypatch):
    first = resident()
    router = OfflineRouter([])
    router.close = AsyncMock()
    config = tmp_path / "hypothesis_demo/experiment_1/init/init_config.json"
    payload = json.loads(config.read_text())
    payload["agents"].append({"agent_id": 2, "agent_type": "Resident", "kwargs": {"id": 2}})
    config.write_text(json.dumps(payload))

    def create(id, **kwargs):
        if id == 2:
            raise RuntimeError("constructor failed")
        return first

    monkeypatch.setattr(cli, "get_registered_agent_modules", lambda: [("Resident", create)])
    monkeypatch.setattr(live, "CodeGenRouter", lambda **kwargs: router)
    with pytest.raises(RuntimeError, match="constructor failed"):
        asyncio.run(live.LiveExperimentManager().get_or_create(**experiment))
    first.init.assert_not_called()
    first.close.assert_awaited_once()
    router.close.assert_awaited_once()
