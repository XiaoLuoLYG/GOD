from __future__ import annotations

import asyncio
import sqlite3
from datetime import datetime
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from agentsociety2.backend.routers.live_experiments import (
    AskRequest,
    AskTarget,
    InterveneRequest,
    LiveExperimentSession,
    _read_replay_tail,
)
from agentsociety2.backend.services.public_replay_export import load_operator_commands
from agentsociety2.storage import ReplayWriter


class FakeAgent:
    def __init__(self) -> None:
        self.id = 1
        self.name = "Alice"
        self.ask_calls: list[tuple[str, bool]] = []
        self.external_question_calls: list[tuple[str, datetime, str]] = []

    async def ask(self, question: str, readonly: bool = True) -> str:
        self.ask_calls.append((question, readonly))
        return "environment-routed answer"

    async def answer_external_question(
        self,
        prompt: str,
        *,
        t: datetime,
        response_type: str = "text",
        choices: list[str] | None = None,
    ) -> str:
        self.external_question_calls.append((prompt, t, response_type))
        return "direct agent answer"


class FakeInterventionAgent:
    def __init__(self, agent_id: int, name: str) -> None:
        self.id = agent_id
        self.name = name
        self.queued: list[str] = []

    def queue_intervention(self, instruction: str) -> str:
        self.queued.append(instruction)
        return "queued"


class FakeMoveEnv:
    def __init__(self) -> None:
        self.calls: list[tuple[int, str]] = []

    async def move_agent(self, agent_id: int, location: str):
        self.calls.append((agent_id, location))
        return {
            "ok": True,
            "agent_id": agent_id,
            "location_id": "park",
            "location": "Johnson Park 公园",
            "path_length": 4,
        }


def test_session_resident_receives_the_whole_movement_instruction(tmp_path):
    agent = FakeInterventionAgent(1, "Alice")
    agent.uses_resident_session = True
    env = FakeMoveEnv()
    society = SimpleNamespace(_agents=[agent], _env_router=SimpleNamespace(env_modules=[env]))
    session = LiveExperimentSession(workspace_path=tmp_path, hypothesis_id="demo", experiment_id="1")
    instruction = "去公园集合，并告诉我到了以后看到什么。"

    asyncio.run(session._intervene_with_target(society, instruction, AskTarget(type="agent", agent_id=1)))

    assert agent.queued == [instruction]
    assert env.calls == []


class FakeReplayWriter:
    def __init__(self) -> None:
        self.rows: list[dict] = []


async def fake_write_operator_command(writer, **kwargs):
    writer.rows.append(kwargs)


def test_two_initial_frame_requests_advance_only_one_step(tmp_path):
    async def run_case():
        session = LiveExperimentSession(
            workspace_path=tmp_path,
            hypothesis_id="demo",
            experiment_id="1",
            default_tick=1,
        )
        session.status = "waiting"
        session.society = SimpleNamespace(step_count=0, current_time=datetime(2026, 5, 31))

        async def step(tick):
            await asyncio.sleep(0)
            session.society.step_count += 1

        session.society.step = step
        statuses = await asyncio.gather(
            session.run_step(initial_only=True),
            session.run_step(initial_only=True),
        )
        assert [status.step_count for status in statuses] == [1, 1]
        assert (await session.run_step()).step_count == 2

    asyncio.run(run_case())


def test_targeted_live_ask_uses_external_question_api(tmp_path):
    asyncio.run(_targeted_live_ask_uses_external_question_api(tmp_path))


def test_targeted_live_ask_uses_english_response_language(tmp_path):
    asyncio.run(_targeted_live_ask_uses_english_response_language(tmp_path))


async def _targeted_live_ask_uses_external_question_api(tmp_path):
    agent = FakeAgent()
    current_time = datetime(2026, 5, 8, 9, 30)
    society = SimpleNamespace(
        _agents=[agent],
        current_time=current_time,
        step_count=3,
        ask=None,
    )
    session = LiveExperimentSession(
        workspace_path=tmp_path,
        hypothesis_id="1",
        experiment_id="1",
    )

    result = await session._ask_with_target(
        society,
        "你今天做了什么",
        AskTarget(type="agent", agent_id=1),
    )

    assert "direct agent answer" in result
    assert agent.ask_calls == []
    [(prompt, time, response_type)] = agent.external_question_calls
    assert prompt.startswith("你今天做了什么\n\n")
    assert "请使用简体中文回答" in prompt
    assert (time, response_type) == (current_time, "text")


async def _targeted_live_ask_uses_english_response_language(tmp_path):
    agent = FakeAgent()
    current_time = datetime(2026, 5, 8, 9, 30)
    society = SimpleNamespace(
        _agents=[agent],
        current_time=current_time,
        step_count=3,
        ask=None,
    )
    session = LiveExperimentSession(
        workspace_path=tmp_path,
        hypothesis_id="1",
        experiment_id="1",
    )

    result = await session._ask_with_target(
        society,
        "What did you do today?",
        AskTarget(type="agent", agent_id=1),
        response_language="en",
    )

    assert agent.external_question_calls == [
        (
            "What did you do today?\n\n"
            "Answer in English only. Preserve the simulation facts and keep "
            "proper names unchanged unless an established English name is available.",
            current_time,
            "text",
        )
    ]
    assert "Target: Alice (agent_id=1)" in result
    assert "Simulation time: 2026-05-08T09:30:00" in result
    assert "Completed steps: 3" in result
    assert "目标：" not in result


def test_system_ask_keeps_response_language_through_planning_and_summary(tmp_path):
    from agentsociety2.society.helper import AgentSocietyHelper

    now = datetime(2026, 5, 8, 8)
    helper = AgentSocietyHelper(SimpleNamespace(t=now), [])
    prompts = []

    async def complete(*, messages, **_):
        prompt = messages[0]["content"]
        prompts.append(prompt)
        if "Task Planning" in prompt:
            content = ('{"direct_answer":false,"steps":[{"description":"Read the clock",'
                       '"tool":"get_current_time","args":{},"expected_output":"time"}]}')
        else:
            content = '{"answer":"08:00"}'
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])

    helper._router = SimpleNamespace(acompletion=complete)
    live = LiveExperimentSession(workspace_path=tmp_path, hypothesis_id="town", experiment_id="1", default_tick=60)
    live.society = SimpleNamespace(current_time=now, step_count=1, ask=helper.ask)
    live.status = "waiting"
    for request, instruction in [
        (AskRequest(question="现在几点？", response_language="en"), "Answer in English only."),
        (AskRequest(question="What time is it?"), "请使用简体中文回答"),
    ]:
        prompts.clear()
        assert asyncio.run(live.ask(request)).result == "08:00"
        planning, summary = prompts
        assert instruction in planning and instruction in summary
        assert "respond in the same language as the task" not in summary


def test_live_intervene_directly_moves_agents_for_gather_instruction(tmp_path):
    asyncio.run(_live_intervene_directly_moves_agents_for_gather_instruction(tmp_path))


def test_event_notices_do_not_trigger_movement_parser(tmp_path):
    session = LiveExperimentSession(
        workspace_path=tmp_path,
        hypothesis_id="1",
        experiment_id="1",
    )

    assert session._extract_movement_location(
        "校内通知：某国领导即将到访校园，并在百周年纪念讲堂进行公开交流。"
    ) == ""
    assert session._extract_movement_location(
        "公共安全通知：校园收到地震预警，请各角色确认人员安全。"
    ) == ""


def test_live_intervene_directly_moves_agents_for_english_gather_instruction(tmp_path):
    asyncio.run(_live_intervene_directly_moves_agents_for_english_gather_instruction(tmp_path))


def test_system_intervene_hides_non_english_model_result_in_english_ui(tmp_path):
    asyncio.run(_system_intervene_hides_non_english_model_result_in_english_ui(tmp_path))


async def _live_intervene_directly_moves_agents_for_gather_instruction(tmp_path):
    agents = [
        FakeInterventionAgent(1, "Alice"),
        FakeInterventionAgent(2, "Bob"),
    ]
    env = FakeMoveEnv()
    society = SimpleNamespace(
        _agents=agents,
        _env_router=SimpleNamespace(env_modules=[env]),
        current_time=datetime(2026, 5, 8, 19, 20),
        step_count=52,
    )
    session = LiveExperimentSession(
        workspace_path=tmp_path,
        hypothesis_id="1",
        experiment_id="1",
    )

    result = await session._intervene_with_target(
        society,
        "所有人到公园集合准备社区碰头",
        AskTarget(type="all_agents"),
    )

    assert env.calls == [(1, "公园"), (2, "公园")]
    assert agents[0].queued == []
    assert agents[1].queued == []
    assert "直接调用环境寻路" in result
    assert "path_length=4" in result


async def _live_intervene_directly_moves_agents_for_english_gather_instruction(tmp_path):
    agents = [
        FakeInterventionAgent(1, "Alice"),
        FakeInterventionAgent(2, "Bob"),
    ]
    env = FakeMoveEnv()
    society = SimpleNamespace(
        _agents=agents,
        _env_router=SimpleNamespace(env_modules=[env]),
        current_time=datetime(2026, 5, 8, 19, 20),
        step_count=52,
    )
    session = LiveExperimentSession(
        workspace_path=tmp_path,
        hypothesis_id="1",
        experiment_id="1",
    )

    result = await session._intervene_with_target(
        society,
        "Gather around library and introduce yourself to each other.",
        AskTarget(type="all_agents"),
        response_language="en",
    )

    assert env.calls == [(1, "library"), (2, "library")]
    assert agents[0].queued == []
    assert agents[1].queued == []
    assert "Started environment pathfinding to: library" in result
    assert "Alice (agent_id=1): moving -> park, path_length=4" in result
    assert not any("\u4e00" <= char <= "\u9fff" for char in result)

    env.calls.clear()
    result = await session._intervene_with_target(
        society,
        "Please gather at Hobbs Cafe.",
        AskTarget(type="agent", agent_id=1),
        response_language="en",
    )
    assert env.calls == [(1, "Hobbs Cafe")]
    assert "Started environment pathfinding to: Hobbs Cafe" in result


async def _system_intervene_hides_non_english_model_result_in_english_ui(tmp_path):
    prompts: list[str] = []

    async def intervene(prompt: str) -> str:
        prompts.append(prompt)
        return "模型已处理干预"

    society = SimpleNamespace(
        _agents=[],
        _env_router=SimpleNamespace(env_modules=[]),
        intervene=intervene,
    )
    session = LiveExperimentSession(
        workspace_path=tmp_path,
        hypothesis_id="1",
        experiment_id="1",
    )

    result = await session._intervene_with_target(
        society,
        "Record this operator check.",
        AskTarget(type="society"),
        response_language="en",
    )

    assert result == "Intervention accepted and processed by the simulation system."
    assert prompts == [
        "Record this operator check.\n\n"
        "Process this intervention and respond in English only. Preserve "
        "the simulation facts and proper names."
    ]


def _intervention_session(tmp_path, agents, *modules):
    session = LiveExperimentSession(
        workspace_path=tmp_path, hypothesis_id="demo", experiment_id="1", default_tick=1
    )
    session.status = "waiting"
    session.society = SimpleNamespace(
        step_count=1,
        current_time=datetime(2026, 5, 31, 9, 30),
        _agents=agents,
        _env_router=SimpleNamespace(env_modules=list(modules)),
    )
    return session


@pytest.mark.parametrize(
    "instruction",
    ["Move to library.", "Move to library. A---B", "Move to library.\n---\nReport on arrival."],
)
@pytest.mark.parametrize(
    "mode,operation,outcome",
    [
        ("direct_environment", "move_agent", "accepted"),
        ("agent_mediated", "queue_intervention", "queued"),
    ],
)
def test_intervention_receipts_survive_replay_and_artifact_reads(
    tmp_path, mode, operation, outcome, instruction
):
    agent = FakeInterventionAgent(1, "Alice")
    env = FakeMoveEnv()
    session = _intervention_session(tmp_path, [agent], env)
    request = InterveneRequest(
        instruction=instruction,
        target=AskTarget(type="agent", agent_id=1),
        execution_mode=mode,
        response_language="en",
    )
    db = session.run_dir / "sqlite.db"

    async def run():
        session.run_dir.mkdir(parents=True, exist_ok=True)
        session.replay_writer = ReplayWriter(db)
        await session.replay_writer.init()
        try:
            return await session.intervene(request)
        finally:
            await session.replay_writer.close()

    response = asyncio.run(run())
    assert env.calls == ([(1, "library")] if mode == "direct_environment" else [])
    assert agent.queued == ([request.instruction] if mode == "agent_mediated" else [])
    assert response.target == {
        "type": "agent",
        "agent_id": 1,
        "requested_mode": mode,
        "receipts": [
            {"agent_id": 1, "execution_mode": mode, "operation": operation, "outcome": outcome}
        ],
    }
    [row] = load_operator_commands(session.run_dir)
    assert row["command_id"] == response.command_id
    assert row["target"] == response.target
    db.rename(db.with_suffix(".bak"))
    [artifact] = load_operator_commands(session.run_dir)
    assert artifact["prompt"] == row["prompt"] == instruction
    assert artifact["result"] == row["result"].strip()
    assert artifact["target"] == response.target


def test_auto_intervention_records_each_route_and_a_rejected_move(tmp_path):
    agent = FakeInterventionAgent(1, "Alice")
    resident = FakeInterventionAgent(2, "Bob")
    resident.uses_resident_session = True
    calls = []

    async def move_agent(agent_id, location):
        calls.append((agent_id, location))
        return {"ok": False, "error": "unreachable", "extra": "internal state"}

    session = _intervention_session(
        tmp_path, [agent, resident], SimpleNamespace(move_agent=move_agent)
    )
    response = asyncio.run(
        session.intervene(
            InterveneRequest(
                instruction="Move to library.",
                response_language="en",
            )
        )
    )
    assert calls == [(1, "library")]
    assert agent.queued == [] and resident.queued == ["Move to library."]
    assert response.target["requested_mode"] == "auto"
    assert response.target["receipts"] == [
        {
            "agent_id": 1,
            "execution_mode": "direct_environment",
            "operation": "move_agent",
            "outcome": "rejected",
        },
        {
            "agent_id": 2,
            "execution_mode": "agent_mediated",
            "operation": "queue_intervention",
            "outcome": "queued",
        },
    ]
    assert "Started environment pathfinding" not in response.result


@pytest.mark.parametrize(
    "mode,instruction,target,has_env",
    [
        ("direct_environment", "Record a note.", "all_agents", True),
        ("direct_environment", "Move to library.", "all_agents", False),
        ("agent_mediated", "Move to library.", "all_agents", True),
        ("agent_mediated", "Move to library.", "society", True),
        ("direct_environment", "Move to library.", "society", True),
    ],
)
def test_explicit_intervention_never_falls_back_to_another_route(
    tmp_path, mode, instruction, target, has_env
):
    queue = FakeInterventionAgent(2, "Bob")
    immediate = FakeAgent()
    env = FakeMoveEnv()
    modules = [env] if has_env else []
    session = _intervention_session(tmp_path, [queue, immediate], *modules)
    with pytest.raises(HTTPException) as error:
        asyncio.run(
            session.intervene(
                InterveneRequest(
                    instruction=instruction,
                    target=AskTarget(type=target),
                    execution_mode=mode,
                )
            )
        )
    assert error.value.status_code == 400
    assert session.status == "waiting"
    assert not env.calls and not queue.queued and not immediate.ask_calls


def test_auto_intervention_distinguishes_immediate_calls_from_queueing(tmp_path):
    session = _intervention_session(tmp_path, [FakeAgent()])
    response = asyncio.run(session.intervene(InterveneRequest(instruction="Check in.")))
    assert response.target["receipts"] == [
        {
            "agent_id": 1,
            "execution_mode": "agent_mediated",
            "operation": "ask",
            "outcome": "returned",
        }
    ]


def test_auto_intervention_does_not_guess_an_unknown_move_result(tmp_path):
    agent = FakeInterventionAgent(1, "Alice")
    env = SimpleNamespace(move_agent=lambda **kwargs: None)
    session = _intervention_session(tmp_path, [agent], env)
    request = InterveneRequest(instruction="前往图书馆", target=AskTarget(type="society"))
    response = asyncio.run(session.intervene(request))
    assert response.target["receipts"] == [
        {
            "agent_id": 1,
            "execution_mode": "direct_environment",
            "operation": "move_agent",
            "outcome": "unknown",
        }
    ]
    assert not agent.queued
    assert "move failed" not in response.result


@pytest.mark.parametrize("publisher", ["publish_operator_event", "publish_event"])
def test_auto_society_intervention_records_only_the_observed_call(tmp_path, publisher):
    module = SimpleNamespace(**{publisher: lambda **kw: {}})
    session = _intervention_session(tmp_path, [], module)
    request = InterveneRequest(instruction="Record a note.", target=AskTarget(type="society"))
    event = asyncio.run(session.intervene(request))
    assert event.target["receipts"] == [
        {"execution_mode": "direct_environment", "operation": publisher, "outcome": "returned"}
    ]

    async def delegate(prompt):
        return "ok"

    session.society._env_router.env_modules.clear()
    session.society.intervene = delegate
    delegated = asyncio.run(session.intervene(request))
    assert delegated.target["receipts"] == [
        {"execution_mode": "society", "operation": "intervene", "outcome": "returned"}
    ]


def test_live_interaction_records_operator_command(monkeypatch, tmp_path):
    asyncio.run(_live_interaction_records_operator_command(monkeypatch, tmp_path))


async def _live_interaction_records_operator_command(monkeypatch, tmp_path):
    from agentsociety2.backend.routers import live_experiments

    fake_writer = FakeReplayWriter()
    monkeypatch.setattr(
        live_experiments,
        "write_operator_command",
        fake_write_operator_command,
    )
    session = LiveExperimentSession(
        workspace_path=tmp_path,
        hypothesis_id="demo",
        experiment_id="1",
    )
    session.replay_writer = fake_writer
    session.status = "waiting"
    session.default_tick = 1
    session.society = SimpleNamespace(
        step_count=7,
        current_time=datetime(2026, 5, 31, 9, 30),
    )

    async def run_answer(society):
        return "A public event happened."

    response = await session._run_interaction(
        command_type="ask",
        busy_status="asking",
        prompt="What happened?",
        runner=run_answer,
        metadata={"target": {"type": "society"}},
    )

    assert response.type == "ask"
    assert fake_writer.rows[0]["command_type"] == "ask"
    assert fake_writer.rows[0]["step"] == 7
    assert fake_writer.rows[0]["prompt"] == "What happened?"
    assert fake_writer.rows[0]["target"] == {"type": "society"}
    assert fake_writer.rows[0]["status"] == "completed"


def test_read_replay_tail_quotes_catalog_identifiers(tmp_path):
    db_path = tmp_path / "sqlite.db"
    table_name = 'agent "snapshot"'
    step_key = 'step "num"'
    time_key = 'time "value"'
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(
            """
            CREATE TABLE replay_dataset_catalog (
                table_name TEXT,
                step_key TEXT,
                time_key TEXT,
                capabilities_json TEXT
            )
            """
        )
        conn.execute(
            f'CREATE TABLE "{table_name.replace(chr(34), chr(34) + chr(34))}" '
            f'("{step_key.replace(chr(34), chr(34) + chr(34))}" INTEGER, '
            f'"{time_key.replace(chr(34), chr(34) + chr(34))}" TEXT)'
        )
        conn.execute(
            "INSERT INTO replay_dataset_catalog VALUES (?, ?, ?, ?)",
            (table_name, step_key, time_key, '["agent_snapshot"]'),
        )
        conn.execute(
            f'INSERT INTO "{table_name.replace(chr(34), chr(34) + chr(34))}" VALUES (?, ?)',
            (7, "2026-05-31T09:30:00+08:00"),
        )
        conn.commit()
    finally:
        conn.close()

    tail = _read_replay_tail(db_path)

    assert tail is not None
    assert tail[0] == 7
    assert tail[1].isoformat() == "2026-05-31T09:30:00+08:00"
