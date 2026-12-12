"""Run the built-in reading club or substitute a private venue notice and a reader goal."""

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from report import report


SCENE = Path(__file__).resolve().parent
NOTICES = {
    "library": "",
    "market": "三点读书会已确定改在柳树市场举行。",
    "park": "The 3 pm book club is confirmed at the park. Please go there now.",
    "cancelled": "原定在图书馆举行的三点读书会已取消，请不要出发。",
    "tentative": "三点读书会可能在图书馆，尚未确认，请原地等候。",
}


def run(notice="", goal="", threshold=0.5, *, away=False, manager_threshold=0.45):
    config = json.loads((SCENE / "init/init_config.json").read_text(encoding="utf-8"))
    roles = {a["agent_id"]: a["kwargs"] for a in config["agents"]}
    reply = roles[2]["profile"]["commitments"][0]
    if notice:
        reply["message"] = notice
    if goal:
        roles[3]["profile"]["goal"] = goal
    roles[2]["brain"]["act_threshold"] = manager_threshold
    roles[3]["brain"] = {"type": "kev", "act_threshold": threshold}
    if away:
        config["env_modules"][0]["kwargs"]["initial_locations"]["3"] = "park"
    with tempfile.TemporaryDirectory(prefix="run_", dir=SCENE) as directory:
        root = Path(directory)
        source = root / "scene.json"
        source.write_text(json.dumps(config, ensure_ascii=False), encoding="utf-8")
        subprocess.run(
            [sys.executable, "-m", "agentsociety2.society.cli", "--config", str(source),
             "--steps", str(SCENE / "init/steps.yaml"), "--run-dir", str(root / "run")],
            check=True, cwd=SCENE.parents[2],
        )
        return {"notice": reply["message"], "goal": roles[3]["profile"]["goal"],
                "threshold": threshold, "manager_threshold": manager_threshold, **report(root / "run")}


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--notice", default=os.getenv("CLUB_NOTICE", ""))
    parser.add_argument("--goal", default=os.getenv("CLUB_GOAL", ""))
    parser.add_argument("--threshold", type=float, default=0.5)
    parser.add_argument("--manager-threshold", type=float, default=0.45)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--suite", action="store_true")
    args = parser.parse_args()
    if max(len(args.notice), len(args.goal)) > 300:
        parser.error("Use at most 300 characters per field.")
    if not (0 <= args.threshold <= 1 and 0 <= args.manager_threshold <= 1):
        parser.error("Both thresholds must be between 0 and 1.")
    return args


def main():
    args = parse_args()
    if args.suite:
        results = {name: run(text) for name, text in NOTICES.items()}
        results["away"] = run(away=True)
        results["cautious"] = run(threshold=0.65)
        results["hesitant"] = run(manager_threshold=0.5)
    else:
        results = {"custom": run(args.notice, args.goal, args.threshold, manager_threshold=args.manager_threshold)}
    data = json.dumps(results, ensure_ascii=False, separators=(",", ":"))
    if args.output:
        args.output.write_text(data + "\n", encoding="utf-8")
    for name, result in results.items():
        print(name, result["requests"], result["started_trips"])
        print("Survey", result["survey_requests"], result["survey"])
        if result["survey_requests"] != 4 or sum(len(x) for x in result["survey"].values()) != 8:
            raise SystemExit(f"{name} survey did not complete")
        print(json.dumps(result["delivered_messages"], ensure_ascii=False))
        for turn in result["decisions"]:
            if turn["route"] not in ("idle", "waiting"):
                print(turn)
        if result["turns_per_resident"] != {1: 5, 2: 5, 3: 5, 4: 5} or result["requests"]["errors"]:
            raise SystemExit(f"{name} did not complete cleanly")
        if args.suite:
            delivered = result["delivered_messages"]
            expected = [(1, 2), (2, 1)] + ([(1, 3)] if name != "away" else [])
            recipients = [(m["from"], m["to"]) for m in delivered]
            if name == "hesitant":
                assert recipients == [(1, 2)], name
            elif name == "tentative":
                # An unconfirmed venue may stall at the manager or the organizer.
                assert recipients and recipients == expected[:len(recipients)], name
            else:
                assert recipients == expected, name
            assert all(m["text"] == result["notice"] for m in delivered[1:]), name
            trips = result["started_trips"]
            assert [(t["resident"], t["to"]) for t in trips] == ([(3, name)] if name in ("library", "market", "park") else []), name
            assert not trips or trips[0]["time"] > delivered[-1]["time"], name
            calls = result["requests"]
            assert calls["kev"] + calls["idle"] + calls["waiting"] == 20, name
            assert calls["kev"] < 20 and calls["llm"] == 0, name
            if name == "cancelled":
                assert any(t["resident"] == 3 and t.get("trip_confirmed", 1) < 0.5
                           for t in result["decisions"]), name
            if name == "away":
                assert all(t["route"] == "idle" for t in result["decisions"] if t["resident"] == 3), name


if __name__ == "__main__":
    main()
