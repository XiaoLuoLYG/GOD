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
    parser.add_argument("--page", type=Path, help="Also write a stand-alone schedule as an HTML file")
    args = parser.parse_args(argv)
    try:
        data = json.loads(args.input.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        parser.error(str(error))
    paths = [p.resolve() for p in (args.input, args.output, args.page) if p]
    if len(set(paths)) != len(paths):
        parser.error("Use different files for input and outputs.")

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
    return data, args.output, args.page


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


def save_page(report, path):
    # Reuse the public, self-contained schedule. No profile is sent to the public site.
    template = Path(__file__).resolve().parents[2] / "docs/site/replays/kev/meet.html"
    marker = '<script id="case" type="application/json">'
    before, rest = template.read_text(encoding="utf-8").split(marker, 1)
    _, after = rest.split("</script>", 1)
    payload = json.dumps(report, ensure_ascii=False).replace("<", r"\u003c")
    path.write_text(before + marker + payload + "</script>" + after, encoding="utf-8")


if __name__ == "__main__":
    inputs, destination, page = parse_args(sys.argv[1:])
    report = asyncio.run(compare(inputs))
    destination.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if page:
        save_page(report, page)
