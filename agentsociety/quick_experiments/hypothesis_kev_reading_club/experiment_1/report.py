"""Summarize the four fictional residents' actual decisions and town receipts."""

import argparse
import json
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
            choices.append({"time": when, "resident": resident, "action": action["id"], "route": action["route"]})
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_dir", type=Path)
    args = parser.parse_args()
    results = report(args.run_dir)
    print(json.dumps(results, ensure_ascii=False, indent=2))
    valid = results["turns_per_resident"] == {1: 5, 2: 5, 3: 5, 4: 5} and results["requests"].get("errors") == 0
    raise SystemExit(0 if valid else 1)
