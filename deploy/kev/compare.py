"""Measure each person's choice with and without a scheduling conflict."""

import argparse
import asyncio
import json
import sys
from datetime import datetime
from pathlib import Path


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="JSON with event, residents and options. Only option 1 needs attendance.")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        data = json.loads(args.input.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        parser.error(str(error))
    if args.input.resolve() == args.output.resolve():
        parser.error("Use a different file for the output.")

    def valid(x):
        return isinstance(x, str) and bool(x.strip()) and len(x) <= 300

    if not isinstance(data, dict) or not valid(data.get("event")):
        parser.error("Give an event of 1–300 characters.")
    for key, low, high in [("residents", 1, 8), ("options", 3, 6)]:
        items = data.get(key)
        if not isinstance(items, list) or not low <= len(items) <= high or not all(map(valid, items)):
            parser.error(f"Give {low} to {high} entries for {key}, each 1–300 characters.")
        data[key] = [x.strip() for x in items]
        if len(set(data[key])) != len(items):
            parser.error(f"Duplicate {key}.")
    return data, args.output


async def compare(data):
    from agentsociety2.agent.brains.base import SkillChoiceRequest
    from agentsociety2.agent.brains.kev import KevBrain

    rows = []
    for resident in data["residents"]:
        answers = []
        for busy in (False, True):
            # GOD handles availability. Kev sees only this person's feasible options.
            options = data["options"][1:] if busy else data["options"]
            status = "Unavailable during this event." if busy else "Free during this event."
            req = SkillChoiceRequest(0, datetime.fromisoformat("2026-12-10T12:00:00+08:00"),
                                     {"goal": resident}, {"action": status, "inbox_messages": [{"content": data["event"]}]},
                                     [], "", [])
            pair = []
            for order in (options, options[::-1]):
                text = "Choose the option best matching my personal preferences and the invitation."
                answer, = await KevBrain().answer_choices(req, [(text, order)])
                pair.append(data["options"].index(answer))
            answers.append(pair)
        rows.append(answers)
    return {"event": data["event"], "residents": data["residents"], "options": data["options"], "answers": rows}


if __name__ == "__main__":
    inputs, destination = parse_args(sys.argv[1:])
    report = asyncio.run(compare(inputs))
    destination.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
