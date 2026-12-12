"""Summarize the four fictional residents' actual decisions and town receipts."""

import argparse
import json
import sqlite3
from collections import Counter
from pathlib import Path


def report(run_dir: Path) -> dict:
    calls = Counter()
    turns = Counter()
    choices = []
    survey_requests = 0
    messages = []
    movements = []
    for key in ("kev", "llm", "errors", "idle", "waiting"):
        calls[key] = 0
    for log in sorted(run_dir.glob("agents/agent_*/.runtime/logs/tool_calls.jsonl")):
        resident = int(log.parents[2].name.split("_")[-1])
        for line in log.read_text(encoding="utf-8").splitlines():
            entry = json.loads(line)
            if entry.get("tool") == "choice_survey" and entry.get("decision_backend") == "kev":
                survey_requests += 1
            action = entry.get("decision", {}).get("action_decision")
            if not action:
                continue
            turns[resident] += 1
            when = entry["time"]
            calls["kev"] += action["kev_requests"]
            calls["llm"] += action["llm_requests"]
            calls["errors"] += int("error" in action or not action.get("ok", entry["result"].get("ok")))
            if action["route"] in ("waiting", "idle"):
                calls[action["route"]] += 1
            choice = {"time": when, "resident": resident, "action": action["id"], "route": action["route"]}
            if "act_now_probability" in action:
                choice.update(act_now_probability=action["act_now_probability"], if_acting=action["if_acting"])
            if "trip_confirmed" in action:
                choice["trip_confirmed"] = action["trip_confirmed"]
            if "error" in action:
                choice["error"] = action["error"]
            choices.append(choice)
            for effect in entry.get("environment_effects", []):
                receipt = effect.get("result") or {}
                if not receipt.get("ok"):
                    continue
                if effect["effect"] == "speech_effect" and "receiver_id" in receipt:
                    messages.append({"time": when, "from": resident, "to": receipt["receiver_id"], "text": receipt["content"]})
                if effect["effect"] == "world_effect" and effect["request"].get("type") == "move":
                    movements.append({"time": when, "resident": resident, "to": effect["request"]["location_id"]})
    def by_time(event):
        return event["time"]

    with sqlite3.connect(run_dir / "sqlite.db") as db:
        positions = db.execute(
            "SELECT step, agent_id, tile_x, tile_y, location_id, target_location_id "
            "FROM pixel_town_social_agent_state ORDER BY step, agent_id"
        ).fetchall()
    survey = {}
    for path in (run_dir / "artifacts").glob("questionnaire_step_*.json"):
        for response in json.loads(path.read_text(encoding="utf-8"))["responses"]:
            survey[response["agent_id"]] = {a["question_id"]: a["parsed_value"] for a in response["answers"]}
    return {"turns_per_resident": dict(turns), "requests": dict(calls), "positions": positions,
            "survey_requests": survey_requests, "survey": survey,
            "decisions": sorted(choices, key=by_time), "delivered_messages": sorted(messages, key=by_time),
            "started_trips": sorted(movements, key=by_time)}

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_dir", type=Path)
    args = parser.parse_args()
    results = report(args.run_dir)
    print(json.dumps(results, ensure_ascii=False, indent=2))
    raise SystemExit(0 if results["turns_per_resident"] == {1: 5, 2: 5, 3: 5, 4: 5} and not results["requests"]["errors"] else 1)
