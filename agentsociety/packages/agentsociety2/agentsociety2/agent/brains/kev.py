"""Choose each resident's next executable action through Kev's System One endpoint."""

from __future__ import annotations

import json
import math
import os
import re
import time
from dataclasses import dataclass, field, replace
from typing import Any

from agentsociety2.agent.brains.base import AgentBrain, BrainContext, SkillChoiceRequest, SkillDecision
from agentsociety2.agent.brains.http import post_json
from agentsociety2.agent.brains.openai_compat import OpenAICompatBrain


@dataclass
class Action:
    label: str
    skill: str = ""
    args: dict[str, Any] = field(default_factory=dict)
    evidence: str = ""


WAIT = "continue"
PLAN = "plan"
PLAN_LABEL = "我有一件现在必须处理的事，现有行动都做不到，需要另拟方案"
QUESTION = (
    "Choose the next action for this resident. Carry out a ready commitment unless their situation "
    "gives a reason to defer it. Receiving a message does not yet fulfill a promise to tell someone else. "
    "Use inbox messages in light of the resident's own goal. Continue the current activity when nothing "
    "is due. Request planning only for work that is necessary now and missing from the available actions."
)


def _messages(observation: dict) -> list[dict]:
    inbox = observation.get("inbox_messages", observation.get("recent_messages", []))
    return [item for item in inbox or [] if isinstance(item, dict)]


def _communication_actions(profile: dict, observed: dict, delivered: dict) -> dict[str, Action]:
    nearby = {
        person["agent_id"]: person.get("name") or str(person["agent_id"])
        for person in observed.get("nearby_agents") or []
        if isinstance(person, dict) and type(person.get("agent_id")) is int
    }
    messages = _messages(observed)
    commitments = profile.get("commitments", [])
    actions = {}
    contacts = set()
    for index, task in enumerate(commitments if isinstance(commitments, list) else []):
        if not isinstance(task, dict) or type(task.get("to")) is not int:
            continue
        recipient = task["to"]
        contacts.add(recipient)
        key = f"commitment_{index}"
        if recipient not in nearby or key in delivered:
            continue
        content = task.get("message")
        evidence = "这是我尚未履行的约定，收件人就在现场。"
        if "after_message_from" in task:
            sender = task["after_message_from"]
            source = next((m for m in reversed(messages) if m.get("sender_id") == sender), None)
            if source is None:
                continue
            content = content or source.get("content")
            evidence = f"我已收到{source.get('sender_name') or sender}的消息「{source.get('content')}」，这项约定还没有送达回执。"
        if isinstance(content, str) and content.strip():
            args = {"receiver_id": recipient, "content": content.strip()}
            label = f"{task.get('when') or '履行约定'}，告诉{nearby[recipient]}「{args['content']}」"
            actions[key] = Action(label, "social.reply", args, evidence)

    if messages:
        latest = messages[-1]
        sender = latest.get("sender_id")
        # A specific commitment already describes how this resident addresses that contact.
        if latest.get("type", "direct") == "direct" and sender in nearby and sender not in contacts:
            key = f"reply_{sender}"
            if latest.get("content") != delivered.get(key, {}).get("content"):
                actions[key] = Action(f"向{nearby[sender]}确认收悉", "social.reply", {
                    "receiver_id": sender, "content": "收到了，谢谢。",
                })
    return actions


def _location_mentioned(place: dict, messages: list[dict]) -> str:
    names = [name.casefold() for name in [place.get("name"), *(place.get("aliases") or [])]
             if isinstance(name, str) and name]
    for message in reversed(messages[-5:]):
        content = str(message.get("content") or "")
        text = content.casefold()
        if any(text == name or (len(name) > 1 and name in text) for name in names):
            return f"我收到{message.get('sender_name') or '对方'}的消息「{content}」。"
    return ""


def _action_menu(req: SkillChoiceRequest, delivered: dict, planner: bool) -> dict[str, Action]:
    observed = req.observation if isinstance(req.observation, dict) else {}
    profile = req.profile if isinstance(req.profile, dict) else {}
    catalog = {item["name"]: item for item in req.catalog if item.get("name") in req.mounted_skill_ids}
    actions = {WAIT: Action("继续当前安排，或等待新消息")}
    if planner and catalog:
        actions[PLAN] = Action(PLAN_LABEL)
    if "social.reply" in catalog:
        actions.update(_communication_actions(profile, observed, delivered))
        if any(key.startswith("commitment_") for key in actions):
            actions[WAIT] = Action("推迟尚待送达的消息，这一轮继续等待")
    if "map.navigate" in catalog:
        messages = _messages(observed)
        for place in observed.get("known_locations") or []:
            if not isinstance(place, dict) or not place.get("id"):
                continue
            location = place["id"]
            if location in (observed.get("location_id"), observed.get("target_location_id")):
                continue
            actions[f"move_{location}"] = Action(
                f"前往{place.get('name') or location}", "map.navigate", {"location_id": location},
                _location_mentioned(place, messages),
            )
    for name, item in catalog.items():
        if name in ("map.navigate", "social.reply") or (item.get("args_schema") or {}).get("required"):
            continue
        actions[f"skill_{name}"] = Action(str(item.get("description") or name), name)
    return dict(list(actions.items())[:255])  # System One choice limit


class KevBrain(AgentBrain):
    name = "kev"
    capabilities = frozenset({"choose_skill", "resident_actions"})

    def __init__(self, config: dict[str, Any] | None = None) -> None:
        super().__init__(config)
        self.history: list[dict] = []
        self.delivered: dict[str, dict] = {}
        self.calls = {"kev": 0, "llm": 0}
        self.memory_enabled = True
        self.planner_enabled = self.config.get("planner") == "openai_compat"
        if self.config.get("planner") not in (None, "openai_compat"):
            raise ValueError("Kev planner must be openai_compat or omitted")
        server = self.config.get("server", "")
        if not isinstance(server, str) or (server and not re.fullmatch(r"[A-Za-z0-9_]+", server)):
            raise ValueError("invalid Kev server profile")
        self.env_prefix = f"GOD_KEV_{server.upper()}" if server else "GOD_KEV"
        self.timeout_s = float(self.config.get("timeout_s", 60))
        if not math.isfinite(self.timeout_s) or self.timeout_s <= 0:
            raise ValueError("Kev timeout_s must be a positive finite number")

    async def start(self, ctx: BrainContext) -> None:
        self.memory_enabled = ctx.enable_memory

    def _state(self, req: SkillChoiceRequest, menu: dict[str, Action]) -> dict:
        observation = req.observation if isinstance(req.observation, dict) else {}
        profile = req.profile
        if isinstance(profile, dict):
            profile = {k: v for k, v in profile.items() if k != "commitments"}
        return {
            "resident": profile, "time": req.time.isoformat(),
            "here": observation.get("location"), "activity": observation.get("action"),
            "moving_to": observation.get("target_location_id"),
            "nearby": [p.get("name") for p in observation.get("nearby_agents") or [] if isinstance(p, dict)],
            "inbox": [{k: m.get(k) for k in ("sender_name", "content", "timestamp")} for m in _messages(observation)[-5:]],
            "instructions_to_me": req.pending_interventions,
            "recent_actions": list(self.history) if self.memory_enabled else [],
            "ready_commitments": [f"{action.label}。{action.evidence}" for key, action in menu.items()
                                  if key.startswith("commitment_")],
            "places_mentioned_to_me": [f"{action.label}。{action.evidence}" for action in menu.values()
                                       if action.skill == "map.navigate" and action.evidence],
        }

    async def choose_skill(self, req: SkillChoiceRequest) -> SkillDecision:
        menu = _action_menu(req, self.delivered, self.planner_enabled)
        options = {key: action.label for key, action in menu.items()}
        state = self._state(req, menu)
        question = {"action": {"type": "choice", "instructions": QUESTION, "criteria": options}}
        trace = {"id": WAIT, "route": "kev", "options": options, "kev_requests": 0, "llm_requests": 0}
        started = time.monotonic()
        selected = WAIT
        try:
            default_url = "http://127.0.0.1:8009/v1/systemone" if self.env_prefix == "GOD_KEV" else ""
            url = os.getenv(self.env_prefix + "_URL", default_url).strip()
            if not url:
                raise ValueError(f"missing {self.env_prefix}_URL")
            model = os.getenv(self.env_prefix + "_MODEL", "kev-latest")
            trace["kev_requests"] = 1
            response = await post_json(url, os.getenv(self.env_prefix + "_KEY", ""), {
                "model": model, "state": state,
                "questions": question,
            }, timeout_s=self.timeout_s)
            answer = response["answers"]["action"]
            if answer.get("type") != "choice" or answer.get("choice") not in menu:
                raise ValueError("Kev returned an action outside this turn's options")
            selected = answer["choice"]
            trace["model"] = response.get("model", model)
            if selected == PLAN:
                trace["route"] = "planner"
                result = await self._plan(req, state, options, trace)
            else:
                action = menu[selected]
                result = SkillDecision(selected_skill_id=action.skill, args=action.args, public_summary=action.label,
                                       confidence=answer.get("confidence"), usage=response.get("usage"))
                if selected.startswith("reply_"):
                    trace["reply_to_content"] = _messages(req.observation)[-1].get("content")
        except Exception as exc:
            trace.update(route=trace["route"] + "_error", error=str(exc) or type(exc).__name__)
            selected = WAIT
            result = SkillDecision(reason=trace["error"], public_summary="本轮决策失败，保留当前安排。")
        trace.update(id=selected, label=menu[selected].label)
        result.action_decision = trace
        if not result.prompt:
            result.prompt = json.dumps({"state": state, "questions": question}, ensure_ascii=False)
        result.latency_ms = (time.monotonic() - started) * 1000
        return result

    async def _plan(self, req: SkillChoiceRequest, state: dict, options: dict, trace: dict) -> SkillDecision:
        prompt = (
            "为这位居民规划下一步。从已挂载技能中选一个，并填写具体参数。仅返回 JSON，"
            "包含 selected_skill_id、args、reason 和 public_summary。\n"
            + json.dumps({"state": state, "offered_actions": options, "skills": req.catalog}, ensure_ascii=False)
        )
        planner = OpenAICompatBrain()
        try:
            result = await planner.choose_skill(replace(req, prompt=prompt))
            if result.selected_skill_id not in req.mounted_skill_ids:
                raise ValueError("planner returned an unmounted skill")
            return result
        finally:
            trace["llm_requests"] = planner.completion_requests

    def record_action_result(self, decision: dict, effects: list[dict], ok: bool) -> None:
        trace = decision["action_decision"]
        self.calls["kev"] += trace["kev_requests"]
        self.calls["llm"] += trace["llm_requests"]
        key, args = trace["id"], decision.get("args", {})
        for effect in effects:
            receipt = effect.get("result")
            if effect.get("effect") != "speech_effect" or not isinstance(receipt, dict) or not receipt.get("ok"):
                continue
            if (key.startswith(("commitment_", "reply_")) and receipt.get("receiver_id") == args.get("receiver_id")
                    and receipt.get("content") == args.get("content")):
                self.delivered[key] = {"receiver_id": receipt["receiver_id"],
                                       "content": trace.get("reply_to_content", receipt["content"])}
        if self.memory_enabled:
            entry = {"action": trace["label"], "skill": decision["selected_skill_id"], "args": args, "ok": ok}
            if "error" in trace:
                entry["error"] = trace["error"]
            self.history = (self.history + [entry])[-6:]

    def dump(self) -> dict:
        return {"recent_actions": list(self.history), "delivered": dict(self.delivered), "decision_requests": dict(self.calls)}

    def load(self, data: dict) -> None:
        self.history = list(data.get("recent_actions", []))[-6:] if self.memory_enabled else []
        self.delivered = dict(data.get("delivered", {}))
        counts = data.get("decision_requests", {})
        self.calls = {key: int(counts.get(key, 0)) for key in ("kev", "llm")}
