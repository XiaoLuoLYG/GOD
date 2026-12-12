"""Exercise the Kev action loop against the real town and independent model transports."""

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import anyio
import pytest

from agentsociety2.agent.brains import kev, openai_compat
from agentsociety2.agent.brains.base import BrainContext, SkillChoiceRequest
from test_agent_brains import _agent
from test_pixel_town_social_env import PixelTownSocialEnv


WORKSPACE = Path(__file__).resolve().parents[3]
SCENE = WORKSPACE / "quick_experiments/hypothesis_kev_reading_club/experiment_1/init/init_config.json"
START = datetime(2026, 12, 10, 14, 45, tzinfo=timezone(timedelta(hours=8)))


def _answer(key, options=None):
    ranked = next(iter(options)) if options and key == "continue" and key not in options else key
    return {"model": "kev-0.8b", "answers": {
        "action": {"type": "choice", "choice": ranked, "confidence": 0.85},
        "act_now": {"type": "noul", "noul": 0.1 if key == "continue" else 0.9},
        "trip_confirmed": {"type": "noul", "noul": 0.91},
    }}


@pytest.mark.parametrize("notice", ["三点读书会已确定改在图书馆举行。", "Confirmed. Meet at the Library at 3pm."])
def test_reading_club_advances_on_private_receipts_and_survives_resume(tmp_path, monkeypatch, notice):
    requests = []

    async def choose(_url, _key, payload, timeout_s):
        state, options = payload["state"], payload["questions"]["action"]["criteria"]
        requests.append((state, options))
        if "commitment_0" in options:
            return _answer("commitment_0")
        if "commitment_1" in options:
            return _answer("commitment_1")
        if state["resident"]["name"] == "小林" and state["inbox"] and not state["moving_to"]:
            return _answer("move_library" if "move_library" in options else "continue", options)
        return _answer("continue", options)

    monkeypatch.setattr(kev, "post_json", choose)

    async def run():
        config = json.loads(SCENE.read_text(encoding='utf-8'))
        config["agents"][1]["kwargs"]["profile"]["commitments"][0]["message"] = notice
        env = PixelTownSocialEnv(**config["env_modules"][0]["kwargs"])
        await env.init(START)
        host = SimpleNamespace(run_dir=tmp_path, env_modules=[env])
        agents = [_agent(**row["kwargs"], agent_backend=config["agent_backend"]) for row in config["agents"]]
        for agent in agents:
            await agent.init(host)
        organizer, keeper, reader, passerby = agents
        for agent in [reader, passerby, organizer, keeper, organizer]:
            await agent.step(60, START)
        # The direct message was committed by the environment before removing the task.
        assert [m["content"] for m in (await env.observe_agent_with_inbox(3))["inbox_messages"]] == [notice]
        assert keeper._brain.delivered["commitment_0"]["content"] == notice
        assert [m["content"] for m in env._step_communications if m["sender_id"] == 2] == [notice]
        assert (await env.observe_agent_with_inbox(4))["inbox_messages"] == []
        assert organizer._brain.calls == {"kev": 2, "llm": 0}
        saved = await organizer.dump()
        restored = _agent(**config["agents"][0]["kwargs"], agent_backend=config["agent_backend"])
        await restored.init(host)
        await restored.load(saved)
        await restored.step(60, START + timedelta(minutes=1))
        assert restored._last_skill_decision["action_decision"]["route"] == "idle"
        assert restored._brain.calls == {"kev": 2, "llm": 0}
        await reader.step(60, START + timedelta(minutes=1))
        assert reader._last_environment_effects[0]["request"]["location_id"] == "library"
        assert reader._last_environment_effects[0]["result"]["ok"]
        assert requests[0][0]["inbox"] == []
        assert requests[1][0]["inbox"] == []
        assert len(requests) == 5
        assert requests[0][0]["places_mentioned_to_me"] == []
        assert any("图书馆" in place for place in requests[-1][0]["places_mentioned_to_me"])
        assert any("图书馆" in task for task in requests[-1][0]["ready_commitments"])
        assert any(notice in task for task in requests[3][0]["ready_commitments"])
        assert notice not in json.dumps(requests[:2], ensure_ascii=False)
        assert restored._last_activated_skills == set()
        for agent in [*agents, restored]:
            await agent.close()
        await env.close()

    anyio.run(run)


def test_towns_keep_chinese_defaults_without_the_verbatim_notice_setting():
    async def run():
        kwargs = json.loads(SCENE.read_text(encoding='utf-8'))["env_modules"][0]["kwargs"]
        kwargs.pop("preserve_direct_messages", None)
        env = PixelTownSocialEnv(**kwargs)
        await env.init(START)
        result = await env.send_message(1, 3, "See you at the library")
        assert result["content"] == "我会用中文继续处理。"
        assert (await env.observe_agent_with_inbox(3))["inbox_messages"][0]["content"] == result["content"]
        await env.close()

    anyio.run(run)


def _request():
    return SkillChoiceRequest(60, START, {"goal": "记录约定"}, {}, [], "", [{"name": "memory.record"}], ["memory.record"])


def test_explicit_planner_counts_real_requests_including_correction(monkeypatch):
    requests = []

    async def choose(_url, _key, payload, timeout_s):
        assert "plan" in payload["questions"]["action"]["criteria"]
        return _answer("plan")

    async def completion(url, key, payload, timeout_s):
        requests.append(payload)
        skill = "unmounted" if len(requests) == 1 else "memory.record"
        return {"choices": [{"message": {"content": json.dumps({"selected_skill_id": skill, "args": {"content": "约定"}})}}]}

    monkeypatch.setenv("GOD_LLM_API_KEY", "test")
    monkeypatch.setenv("GOD_LLM_MODEL", "fixture")
    monkeypatch.setattr(kev, "post_json", choose)
    monkeypatch.setattr(openai_compat, "_post_json", completion)
    brain = kev.KevBrain({"planner": "openai_compat"})
    req = _request()
    req.pending_interventions = ["请另拟方案"]
    result = anyio.run(brain.choose_skill, req)
    assert result.selected_skill_id == "memory.record"
    assert result.action_decision["route"] == "planner"
    assert result.action_decision["llm_requests"] == len(requests) == 2
    assert result.action_decision["kev_requests"] == 1


@pytest.mark.parametrize("failure", ["offline", "unknown_choice"])
def test_failed_kev_turn_never_sends_to_a_planner_or_executes_an_arbitrary_skill(monkeypatch, failure):
    async def choose(*args, **kwargs):
        if failure == "offline":
            raise RuntimeError("offline")
        return _answer("unknown")

    monkeypatch.setattr(kev, "post_json", choose)
    result = anyio.run(kev.KevBrain({"planner": "openai_compat"}).choose_skill, _request())
    assert result.selected_skill_id == ""
    assert result.action_decision["route"] == "kev_error"
    assert result.action_decision["llm_requests"] == 0


def test_failed_delivery_stays_pending_and_is_private_to_one_resident():
    brain = kev.KevBrain()
    ctx = BrainContext(1, None, None)
    anyio.run(brain.start, ctx)
    req = _request()
    req.profile = {"commitments": [{"to": 7, "message": "集合地点改了"}]}
    req.catalog = [{"name": "social.reply"}]
    req.mounted_skill_ids = ["social.reply"]
    req.observation = {"nearby_agents": [{"agent_id": 7, "name": "小林"}]}
    action = kev._action_menu(req, {}, False)["commitment_0"]
    decision = {"selected_skill_id": action.skill, "args": action.args, "action_decision": {
        "id": "commitment_0", "label": action.label, "kev_requests": 1, "llm_requests": 0}}
    brain.record_action_result(decision, [{"effect": "speech_effect", "result": {"ok": False, "error": "receiver_not_nearby"}}], False)
    assert "commitment_0" in kev._action_menu(req, brain.delivered, False)
    brain.record_action_result(decision, [{"effect": "speech_effect", "result": {"ok": True, "receiver_id": 7, "content": action.args["content"]}}], True)
    assert "commitment_0" not in kev._action_menu(req, brain.delivered, False)
    assert kev.KevBrain().delivered == {}


def test_each_role_can_select_its_own_server_and_only_sends_private_state(monkeypatch):
    sent = []

    async def transport(url, key, payload, timeout_s):
        sent.append((url, key, payload))
        return _answer("continue", payload["questions"]["action"]["criteria"])

    monkeypatch.setenv("GOD_KEV_ORGANIZER_URL", "http://role-service:8009/v1/systemone")
    monkeypatch.setenv("GOD_KEV_ORGANIZER_KEY", "fixture")
    monkeypatch.setattr(kev, "post_json", transport)
    req = _request()
    req.observation = {"latest_event": "另一位居民收到了一份私信", "inbox_messages": []}
    result = anyio.run(kev.KevBrain({"server": "organizer"}).choose_skill, req)
    url, key, payload = sent[0]
    assert url == "http://role-service:8009/v1/systemone" and key == "fixture"
    assert payload["model"] == "kev-latest"
    assert "另一位居民" not in json.dumps(payload, ensure_ascii=False)
    assert json.loads(result.prompt)["state"] == payload["state"]


def test_only_direct_town_runs_can_start_without_a_general_model_key(tmp_path, monkeypatch):
    from agentsociety2.society.cli import ExperimentRunner
    from agentsociety2.society.models import AskStep, InitConfig, StepsConfig

    runner = ExperimentRunner(tmp_path)
    cfg = InitConfig.model_validate_json(SCENE.read_text(encoding='utf-8'))
    steps = runner._load_steps(SCENE.with_name("steps.yaml"))
    monkeypatch.delenv("AGENTSOCIETY_LLM_API_KEY", raising=False)
    runner._validate_environment(cfg, steps)
    with pytest.raises(SystemExit):
        runner._validate_environment(cfg, StepsConfig(start_t=steps.start_t, steps=[AskStep(question="大家在哪里？")]))
    cfg.agents[-1].kwargs["brain"] = {"type": "openai_compat"}
    with pytest.raises(SystemExit):
        runner._validate_environment(cfg, steps)


def test_wait_gate_can_keep_a_resident_in_place_when_navigation_is_available():
    questions = kev.decision_questions({"continue": "等候", "move_library": "前往图书馆"})
    response = _answer("move_library")
    response["answers"]["act_now"]["noul"] = 0.2
    assert kev.selected_action(response, questions) == "continue"
    response["answers"]["act_now"]["noul"] = 0.8
    assert kev.selected_action(response, questions) == "move_library"
    response["answers"]["act_now"]["noul"] = 2.0
    with pytest.raises(ValueError):
        kev.selected_action(response, questions)


def test_travel_commitment_uses_only_the_named_senders_latest_direct_notice():
    req = _request()
    req.profile = {"travel_notice_from": 1}
    req.catalog = [{"name": "map.navigate"}]
    req.mounted_skill_ids = ["map.navigate"]
    inbox = [{"sender_id": 7, "type": "direct", "content": "去图书馆"},
             {"sender_id": 1, "type": "group", "content": "去图书馆"}]
    req.observation = {"inbox_messages": inbox, "known_locations": [
        {"id": "library", "name": "学院图书馆", "aliases": ["图书馆"]},
        {"id": "market", "name": "柳树市场", "aliases": ["市场"]},
    ]}

    def moves():
        return {key for key in kev._action_menu(req, {}, False) if key.startswith("move_")}

    assert moves() == set()
    inbox.append({"sender_id": 1, "type": "direct", "content": "约在图书馆"})
    assert moves() == {"move_library"}
    inbox.append({"sender_id": 1, "type": "direct", "content": "确认改到市场"})
    assert moves() == {"move_market"}
    req.observation["target_location_id"] = "market"
    assert moves() == set()
    req.observation.update(target_location_id=None, location_id="market")
    assert moves() == set()


def test_english_venue_ids_work_even_when_the_map_omits_latin_aliases():
    req = _request()
    req.profile = {"travel_notice_from": 1}
    req.catalog = [{"name": "map.navigate"}]
    req.mounted_skill_ids = ["map.navigate"]
    notice = {"sender_id": 1, "type": "direct"}
    req.observation = {"inbox_messages": [notice], "known_locations": [
        {"id": "library", "name": "学校图书馆", "aliases": ["图书馆"]},
        {"id": "park", "name": "约翰逊公园", "aliases": ["公园"]},
        {"id": "market", "name": "柳树市场", "aliases": ["市场"]},
    ]}
    for message, expected in [
        ("Confirmed. Meet at the Library. No parking available.", {"move_library"}),
        ("See you at Willow Market!", {"move_market"}),
        ("三点在Park见。", {"move_park"}),
        ("Marketing team please confirm parking.", set()),
    ]:
        notice["content"] = message
        assert {key for key in kev._action_menu(req, {}, False) if key.startswith("move_")} == expected


def test_no_call_for_empty_menu_and_no_planner_for_routine_turns(monkeypatch):
    requests = []

    async def choose(url, key, payload, timeout_s):
        requests.append(payload)
        return _answer("continue", payload["questions"]["action"]["criteria"])

    monkeypatch.setattr(kev, "post_json", choose)
    brain = kev.KevBrain({"planner": "openai_compat"})
    req = _request()
    req.mounted_skill_ids = []
    result = anyio.run(brain.choose_skill, req)
    assert result.action_decision["route"] == "idle"
    assert result.action_decision["kev_requests"] == result.action_decision["llm_requests"] == 0
    assert not requests
    req.mounted_skill_ids = ["memory.record"]
    anyio.run(brain.choose_skill, req)
    assert "plan" not in requests[0]["questions"]["action"]["criteria"]
    req.pending_interventions = ["请另外规划"]
    anyio.run(brain.choose_skill, req)
    assert "plan" in requests[1]["questions"]["action"]["criteria"]


def test_only_unchanged_waits_survive_resume_and_expire_on_simulation_time(monkeypatch):
    calls = []

    async def choose(url, key, payload, timeout_s):
        calls.append(payload)
        return _answer("continue", payload["questions"]["action"]["criteria"])

    monkeypatch.setattr(kev, "post_json", choose)
    req = _request()
    brain = kev.KevBrain()

    def turn(minutes):
        req.time = START + timedelta(minutes=minutes)
        return anyio.run(brain.choose_skill, req).action_decision["route"]

    assert turn(0) == "kev"
    saved = brain.dump()
    brain = kev.KevBrain()
    brain.load(saved)
    assert turn(1) == turn(4) == "waiting"
    assert len(calls) == 1
    assert turn(5) == "kev"
    req.observation["inbox_messages"] = [{"type": "direct", "sender_id": 8, "content": "更新"}]
    assert turn(6) == "kev"
    req.observation["nearby_agents"] = [{"agent_id": 7, "name": "新邻居"}]
    assert turn(7) == "kev"
    assert turn(8) == "waiting"
    req.pending_interventions = ["改变任务"]
    assert turn(9) == turn(10) == "kev"
    assert len(calls) == 6
    req.pending_interventions = []
    assert turn(11) == turn(0) == "kev"
    assert turn(1) == "waiting"
    brain = kev.KevBrain({"reconsider_after_s": 0})
    assert turn(1) == turn(2) == "kev"


@pytest.mark.parametrize("probability,threshold,expected", [
    (0.8, 0.5, "map.navigate"), (0.1, 0.5, ""), (0.8, 0.95, "")
])
def test_same_message_requires_both_travel_confirmation_and_individual_readiness(
    monkeypatch, probability, threshold, expected
):
    sent = []

    async def choose(url, key, payload, timeout_s):
        sent.append(payload)
        answer = _answer("move_library")
        answer["answers"]["trip_confirmed"]["noul"] = probability
        return answer

    monkeypatch.setattr(kev, "post_json", choose)
    req = _request()
    req.profile = {"travel_notice_from": 1}
    req.catalog = [{"name": "map.navigate"}]
    req.mounted_skill_ids = ["map.navigate"]
    req.observation = {"inbox_messages": [{"type": "direct", "sender_id": 1, "content": "图书馆见"}],
                       "known_locations": [{"id": "library", "name": "图书馆"}]}
    brain = kev.KevBrain({"act_threshold": threshold})
    result = anyio.run(brain.choose_skill, req)
    assert len(sent) == 1 and set(sent[0]["questions"]) == {"act_now", "action", "trip_confirmed"}
    assert result.action_decision["trip_confirmed"] == probability
    assert result.selected_skill_id == expected


def test_observation_error_never_triggers_a_skill_or_a_request(monkeypatch):
    async def impossible(*args, **kwargs):
        pytest.fail("no model can decide without a valid observation")

    monkeypatch.setattr(kev, "post_json", impossible)
    req = _request()
    req.observation = {"observation_error": "offline"}
    result = anyio.run(kev.KevBrain().choose_skill, req)
    assert result.action_decision["route"] == "kev_error"
    assert result.action_decision["kev_requests"] == 0
    assert not result.selected_skill_id


def test_closed_survey_batches_questions_for_each_resident_without_crossing_inboxes(tmp_path, monkeypatch):
    from agentsociety2.society.questionnaire import Questionnaire, QuestionnaireRunner

    seen = []

    async def choose(url, key, payload, timeout_s):
        seen.append(payload)
        assert set(payload["questions"]) == {"q0", "q1"}
        return {"answers": {"q0": {"type": "choice", "choice": "opt1"},
                            "q1": {"type": "choice", "choice": "opt0"}}}

    monkeypatch.setattr(kev, "post_json", choose)
    questions = Questionnaire(questionnaire_id="club", questions=[
        {"id": "know", "prompt": "收到确认吗", "response_type": "choice", "choices": ["收到", "没收到"]},
        {"id": "plan", "prompt": "去哪里", "response_type": "choice", "choices": ["等候", "出发"]},
    ])

    async def run():
        cfg = json.loads(SCENE.read_text(encoding='utf-8'))
        env = PixelTownSocialEnv(**cfg["env_modules"][0]["kwargs"])
        await env.init(START)
        host = SimpleNamespace(run_dir=tmp_path, env_modules=[env])
        reader, guard = [_agent(**a["kwargs"], agent_backend={"type": "kev"}) for a in cfg["agents"][2:]]
        for agent in (reader, guard):
            await agent.init(host)
        await env.send_message(1, 3, "蓝色书签")
        before = await env.observe_agent_with_inbox(3)
        result = await QuestionnaireRunner().run(questions, [reader, guard], t=START, step_count=0)
        assert len(seen) == 2
        assert {r.agent_id for r in result.responses} == {3, 4}
        assert all([a.parsed_value for a in r.answers] == ["没收到", "等候"] for r in result.responses)
        assert all(a.reason is None and a.parse_success for r in result.responses for a in r.answers)
        private = {p["state"]["resident"]["name"]: p["state"] for p in seen}
        assert "蓝色书签" in str(private["小林"]["inbox"])
        assert "蓝色书签" not in str(private["小陈"])
        assert await env.observe_agent_with_inbox(3) == before
        assert not reader._brain.history and not reader._brain.delivered
        await reader.close()
        await guard.close()
        await env.close()

    anyio.run(run)


def test_damaged_kev_configuration_cannot_run_an_arbitrary_skill():
    from agentsociety2.agent.brains import create_agent_brains

    for config in ({"act_threshold": 2}, {"reconsider_after_s": -1}, {"timeout_s": 0}, {"server": "../other"}):
        with pytest.raises(ValueError):
            create_agent_brains(brain={"type": "kev", **config})
    agent = _agent(brain="kev")
    decision = agent._fallback_skill_decision(
        mounted_skill_ids=["map.navigate"], observation={}, pending_interventions=[], reason="bad input"
    )
    assert not decision["selected_skill_id"] and decision["action_decision"]["id"] == "continue"


def test_invalid_survey_answer_cannot_create_a_false_result(monkeypatch):
    async def choose(*args, **kwargs):
        return {"answers": {"q0": {"type": "choice", "choice": "opt7"}}}

    monkeypatch.setattr(kev, "post_json", choose)
    with pytest.raises(ValueError, match="survey"):
        anyio.run(kev.KevBrain().answer_choices, _request(), [("出发吗", ["是", "否"])])
