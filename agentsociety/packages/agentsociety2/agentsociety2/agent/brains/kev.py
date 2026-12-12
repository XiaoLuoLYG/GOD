"""Choose each resident's next executable action through Kev's System One endpoint."""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import time
from dataclasses import dataclass, field, replace
from datetime import datetime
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
    due: bool = False


WAIT = "continue"
PLAN = "plan"
PLAN_LABEL = "我有一件现在必须处理的事，现有行动都做不到，需要另拟方案"
QUESTION = "If acting now, which concrete action best fulfills this resident's own goal and latest information?"
ACT_NOW = {
    "type": "noul",
    "instructions": "Does the resident have something to do now? Check their ready commitments, inbox and goal.",
    "criteria": {
        "true": "Act. A pending promise can be fulfilled now, an instruction needs attention, or a message calls for a change.",
        "false": "Wait. No task is due, needed information is missing, or the resident is already carrying out the plan.",
    },
}


TRIP_CONFIRMED = {
    "type": "noul",
    "instructions": "Does the latest travel notice confirm that the resident should travel?",
    "criteria": {
        "true": "The event is confirmed. The sender says to go to a specific location.",
        "false": "The event is cancelled, the location is tentative, or the sender says not to travel.",
    },
}


def decision_questions(options: dict[str, str], *, travel_notice: bool = False) -> dict:
    """Kev scores both questions in one forward pass over the same personal state."""
    active = {key: label for key, label in options.items() if key != WAIT}
    questions = {"action": {"type": "choice", "instructions": QUESTION, "criteria": active or options}}
    if active:
        questions["act_now"] = ACT_NOW
    if travel_notice:
        questions["trip_confirmed"] = TRIP_CONFIRMED
    return questions


def _probability(answers: dict, name: str) -> float:
    answer = answers[name]
    value = answer.get("noul")
    if answer.get("type") != "noul" or type(value) not in (int, float) or not 0 <= value <= 1:
        raise ValueError(f"Kev returned an invalid {name} answer")
    return value


def selected_action(response: dict, questions: dict, threshold: float = 0.5) -> str:
    answers = response["answers"]
    answer = answers["action"]
    if answer.get("type") != "choice" or answer.get("choice") not in questions["action"]["criteria"]:
        raise ValueError("Kev returned an action outside this turn's options")
    if "act_now" in questions and _probability(answers, "act_now") < threshold:
        return WAIT
    if "trip_confirmed" in questions and answer["choice"].startswith("move_"):
        if _probability(answers, "trip_confirmed") < 0.5:
            return WAIT
    return answer["choice"]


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
            source = next((m for m in reversed(messages) if m.get("sender_id") == sender and m.get("type") == "direct"), None)
            if source is None:
                continue
            content = content or source.get("content")
            evidence = f"我已收到{source.get('sender_name') or sender}的消息「{source.get('content')}」，这项约定还没有送达回执。"
        if isinstance(content, str) and content.strip():
            args = {"receiver_id": recipient, "content": content.strip()}
            label = f"{task.get('when') or '履行约定'}，告诉{nearby[recipient]}「{args['content']}」"
            actions[key] = Action(label, "social.reply", args, evidence, due=True)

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
    # Pixel Town exposes localized aliases and stable public IDs, e.g. "park".
    aliases = [place.get("name"), *(place.get("aliases") or [])]
    place_id = str(place.get("id", ""))
    if re.fullmatch(r"[a-zA-Z_]+", place_id):
        aliases.append(place_id.replace("_", " "))
    names = {s.casefold() for s in aliases if isinstance(s, str) and s}
    for message in reversed(messages[-5:]):
        content = str(message.get("content") or "")
        text = content.casefold()
        if any(text == name or (len(name) > 1 and (
            re.search(rf"(?a:\b{re.escape(name)}\b)", text) if name.isascii() else name in text
        )) for name in names):
            return f"我收到{message.get('sender_name') or '对方'}的消息「{content}」。"
    return ""


def _action_menu(req: SkillChoiceRequest, delivered: dict, planner: bool) -> dict[str, Action]:
    observed = req.observation if isinstance(req.observation, dict) else {}
    profile = req.profile if isinstance(req.profile, dict) else {}
    catalog = {item["name"]: item for item in req.catalog if item.get("name") in req.mounted_skill_ids}
    actions = {WAIT: Action("继续当前安排，或等待新消息")}
    # Idle turns should never compete with a generic "ask the planner" action.
    if planner and catalog and req.pending_interventions:
        actions[PLAN] = Action(PLAN_LABEL)
    if "social.reply" in catalog:
        actions.update(_communication_actions(profile, observed, delivered))
    if "map.navigate" in catalog:
        messages = _messages(observed)
        notice_sender = profile.get("travel_notice_from")
        if notice_sender is not None:
            notice = next((item for item in reversed(messages)
                           if item.get("sender_id") == notice_sender and item.get("type") == "direct"), None)
            messages = [notice] if notice else []
        for place in observed.get("known_locations") or []:
            if not isinstance(place, dict) or not place.get("id"):
                continue
            location = place["id"]
            if location in (observed.get("location_id"), observed.get("target_location_id")):
                continue
            evidence = _location_mentioned(place, messages)
            if notice_sender is not None and not evidence:
                continue
            actions[f"move_{location}"] = Action(
                f"前往{place.get('name') or location}", "map.navigate", {"location_id": location},
                evidence, due=notice_sender is not None,
            )
    for name, item in catalog.items():
        if name in ("map.navigate", "social.reply") or (item.get("args_schema") or {}).get("required"):
            continue
        actions[f"skill_{name}"] = Action(str(item.get("description") or name), name)
    return dict(list(actions.items())[:255])  # System One choice limit


class KevBrain(AgentBrain):
    name = "kev"
    capabilities = frozenset({"choose_skill", "resident_actions", "choice_survey"})

    def __init__(self, config: dict[str, Any] | None = None) -> None:
        super().__init__(config)
        self.history: list[dict] = []
        self.delivered: dict[str, dict] = {}
        self.calls = {"kev": 0, "llm": 0}
        self.memory_enabled = True
        self.waiting: dict[str, str] = {}
        self.act_threshold = float(self.config.get("act_threshold", 0.5))
        self.reconsider_after_s = float(self.config.get("reconsider_after_s", 300))
        if not 0 <= self.act_threshold <= 1:
            raise ValueError("act_threshold must be between 0 and 1")
        if not math.isfinite(self.reconsider_after_s) or self.reconsider_after_s < 0:
            raise ValueError("reconsider_after_s must be finite and non-negative")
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
            "ready_commitments": [f"{action.label}。{action.evidence}" for action in menu.values() if action.due],
            "places_mentioned_to_me": [f"{action.label}。{action.evidence}" for action in menu.values()
                                       if action.skill == "map.navigate" and action.evidence],
        }

    def _connection(self) -> tuple[str, str, str]:
        default = "http://127.0.0.1:8009/v1/systemone" if self.env_prefix == "GOD_KEV" else ""
        url = os.getenv(self.env_prefix + "_URL", default).strip()
        if not url:
            raise ValueError(f"missing {self.env_prefix}_URL")
        return url, os.getenv(self.env_prefix + "_KEY", ""), os.getenv(self.env_prefix + "_MODEL", "kev-latest")

    async def answer_choices(self, req: SkillChoiceRequest, items: list[tuple[str, list[str]]]) -> list[str]:
        """Score a choice-only survey in one request. Never send the world log or a different inbox."""
        if not items or any(not 1 <= len(choices) <= 255 for _, choices in items):
            raise ValueError("Kev needs 1 to 255 choices per question")
        url, key, model = self._connection()
        questions = {
            f"q{i}": {"type": "choice", "instructions": prompt,
                      "criteria": {f"opt{j}": label for j, label in enumerate(choices)}}
            for i, (prompt, choices) in enumerate(items)
        }
        result = await post_json(url, key, {
            "model": model, "state": self._state(req, {}), "questions": questions,
        }, timeout_s=self.timeout_s)
        output = []
        for name, question in questions.items():
            answer = result["answers"][name]
            if answer.get("type") != "choice" or answer.get("choice") not in question["criteria"]:
                raise ValueError(f"Invalid answer to Kev survey question {name}")
            output.append(question["criteria"][answer["choice"]])
        return output

    def _wait_key(self, req: SkillChoiceRequest, state: dict, options: dict) -> str:
        if not self.memory_enabled or not self.reconsider_after_s or req.pending_interventions:
            return ""
        # A clock tick or a record of our own wait isn't news. A new receipt, sender,
        # instruction, neighbour, available action or destination must wake this resident.
        observation = req.observation if isinstance(req.observation, dict) else {}
        inputs = {k: v for k, v in state.items() if k not in ("time", "recent_actions")}
        inputs.update(options=options, receipts=self.delivered, count=observation.get("message_count"),
                      senders=[m.get("sender_id") for m in _messages(observation)[-5:]],
                      contacts=[p.get("agent_id") for p in observation.get("nearby_agents") or [] if isinstance(p, dict)],
                      phase=observation.get("current_phase"), location=observation.get("location_id"))
        return hashlib.sha256(json.dumps(inputs, sort_keys=True, ensure_ascii=False).encode()).hexdigest()

    async def choose_skill(self, req: SkillChoiceRequest) -> SkillDecision:
        menu = _action_menu(req, self.delivered, self.planner_enabled)
        options = {key: action.label for key, action in menu.items()}
        state = self._state(req, menu)
        questions = decision_questions(options, travel_notice=any(
            a.due and a.skill == "map.navigate" for a in menu.values()
        ))
        trace = {"id": WAIT, "route": "kev", "options": options, "kev_requests": 0, "llm_requests": 0}
        started = time.monotonic()
        selected = WAIT
        try:
            if isinstance(req.observation, dict) and req.observation.get("observation_error"):
                raise ValueError("Resident observation is unavailable")
            key = self._wait_key(req, state, options)
            if len(menu) == 1:
                self.waiting = {}
                trace["route"] = "idle"
            elif key and key == self.waiting.get("key"):
                elapsed = (req.time - datetime.fromisoformat(self.waiting["since"])).total_seconds()
                if 0 <= elapsed < self.reconsider_after_s:
                    trace["route"] = "waiting"
            if trace["route"] in ("idle", "waiting"):
                trace["label"] = menu[WAIT].label
                return SkillDecision(public_summary=trace["label"], action_decision=trace,
                                     prompt=json.dumps({"route": trace["route"]}))
            self.waiting = {}
            url, api_key, model = self._connection()
            trace["kev_requests"] = 1
            response = await post_json(url, api_key, {
                "model": model, "state": state,
                "questions": questions,
            }, timeout_s=self.timeout_s)
            selected = selected_action(response, questions, self.act_threshold)
            if "trip_confirmed" in questions:
                trace["trip_confirmed"] = _probability(response["answers"], "trip_confirmed")
            if selected == WAIT and key:
                self.waiting = {"since": req.time.isoformat(), "key": key}
            if "act_now" in questions:
                trace["act_now_probability"] = response["answers"]["act_now"]["noul"]
                trace["if_acting"] = response["answers"]["action"]["choice"]
            trace["model"] = response.get("model", model)
            if selected == PLAN:
                trace["route"] = "planner"
                result = await self._plan(req, state, options, trace)
            else:
                action = menu[selected]
                result = SkillDecision(selected_skill_id=action.skill, args=action.args, public_summary=action.label,
                                       usage=response.get("usage"))
                if selected.startswith("reply_"):
                    trace["reply_to_content"] = _messages(req.observation)[-1].get("content")
        except Exception as exc:
            trace.update(route=trace["route"] + "_error", error=str(exc) or type(exc).__name__)
            selected = WAIT
            result = SkillDecision(reason=trace["error"], public_summary="本轮决策失败，保留当前安排。")
        trace.update(id=selected, label=menu[selected].label)
        result.action_decision = trace
        if not result.prompt:
            result.prompt = json.dumps({"state": state, "questions": questions}, ensure_ascii=False)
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
        trace["ok"] = bool(ok)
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
        if self.memory_enabled and trace.get("route") not in {"idle", "waiting"}:
            entry = {"action": trace["label"], "skill": decision["selected_skill_id"], "args": args, "ok": ok}
            if "error" in trace:
                entry["error"] = trace["error"]
            self.history = (self.history + [entry])[-6:]

    def dump(self) -> dict:
        return {"recent_actions": list(self.history), "delivered": dict(self.delivered), "decision_requests": dict(self.calls),
                "waiting": dict(self.waiting)}

    def load(self, data: dict) -> None:
        self.history = list(data.get("recent_actions", []))[-6:] if self.memory_enabled else []
        self.delivered = dict(data.get("delivered", {}))
        self.waiting = dict(data.get("waiting", {})) if self.memory_enabled else {}
        counts = data.get("decision_requests", {})
        self.calls = {key: int(counts.get(key, 0)) for key in ("kev", "llm")}
