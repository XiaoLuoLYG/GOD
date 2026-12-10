"""Summarize the four fictional residents' actual decisions and town receipts."""

import argparse
import json
import os
from urllib.request import Request, urlopen
from collections import Counter
from pathlib import Path


def report(run_dir: Path) -> dict:
    calls = Counter()
    turns = Counter()
    choices = []
    messages = []
    movements = []
    for log in sorted(run_dir.glob("agents/agent_*/.runtime/logs/tool_calls.jsonl")):
        resident = int(log.parents[2].name.split("_")[-1])
        for line in log.read_text(encoding="utf-8").splitlines():
            entry = json.loads(line)
            action = entry.get("decision", {}).get("action_decision")
            if not action:
                continue
            turns[resident] += 1
            when = entry["time"]
            calls["kev"] += action["kev_requests"]
            calls["llm"] += action["llm_requests"]
            calls["errors"] += int("error" in action)
            choice = {"time": when, "resident": resident, "action": action["id"], "route": action["route"]}
            if "act_now_probability" in action:
                choice.update(act_now_probability=action["act_now_probability"], if_acting=action["if_acting"])
            choices.append(choice)
            for effect in entry.get("environment_effects", []):
                receipt = effect.get("result") or {}
                if not receipt.get("ok"):
                    continue
                if effect["effect"] == "speech_effect" and "receiver_id" in receipt:
                    messages.append({"time": when, "from": resident, "to": receipt["receiver_id"], "text": receipt["content"]})
                if effect["effect"] == "world_effect" and effect["request"].get("type") == "move":
                    movements.append({"time": when, "resident": resident, "to": effect["request"]["location_id"]})
    by_time = lambda event: event["time"]
    return {"turns_per_resident": dict(turns), "requests": dict(calls),
            "decisions": sorted(choices, key=by_time), "delivered_messages": sorted(messages, key=by_time),
            "started_trips": sorted(movements, key=by_time)}


def recheck_planner(run_dir: Path) -> dict:
    """Offer the planner on identical recorded states, without executing the counterfactual action."""
    from agentsociety2.agent.brains.kev import PLAN, PLAN_LABEL, WAIT, decision_questions, selected_action

    url = os.getenv("GOD_KEV_URL", "http://127.0.0.1:8009/v1/systemone")
    model = os.getenv("GOD_KEV_MODEL", "kev-latest")
    headers = {"Content-Type": "application/json"}
    if key := os.getenv("GOD_KEV_KEY"):
        headers["Authorization"] = f"Bearer {key}"
    checked = []
    for log in sorted(run_dir.glob("agents/agent_*/.runtime/logs/thread_messages.jsonl")):
        resident = int(log.parents[2].name.split("_")[-1])
        for line in log.read_text(encoding="utf-8").splitlines():
            message = json.loads(line)
            if message["role"] != "user":
                continue
            payload = json.loads(message["content"])
            original = payload["questions"]["action"]["criteria"]
            options = {WAIT: "继续当前安排，或等待新消息", PLAN: PLAN_LABEL}
            options.update({key: label for key, label in original.items() if key != WAIT})
            payload["questions"] = decision_questions(options)
            payload["model"] = model
            req = Request(url, data=json.dumps(payload).encode(), headers=headers)
            with urlopen(req, timeout=60) as response:
                choice = selected_action(json.load(response), payload["questions"])
            checked.append({"resident": resident, "time": message["time"], "choice": choice})
    return {"states": len(checked), "planner_choices": sum(item["choice"] == PLAN for item in checked),
            "choices": checked}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_dir", type=Path)
    parser.add_argument("--recheck-planner", action="store_true",
                        help="Ask the same Kev service whether it wants a planner on each recorded state")
    args = parser.parse_args()
    results = report(args.run_dir)
    valid = results["turns_per_resident"] == {1: 5, 2: 5, 3: 5, 4: 5} and results["requests"].get("errors") == 0
    if args.recheck_planner and valid:
        results["same_state_planner_probe"] = recheck_planner(args.run_dir)
        valid = results["same_state_planner_probe"]["states"] == 20
    print(json.dumps(results, ensure_ascii=False, indent=2))
    raise SystemExit(0 if valid else 1)
