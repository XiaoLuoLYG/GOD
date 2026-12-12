"""Compare two situations as independent choices for each fictional resident."""

import argparse
import asyncio
import json
from datetime import datetime
from pathlib import Path


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="JSON with situations, residents and options")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        data = json.loads(args.input.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        parser.error(str(error))
    if args.input.resolve() == args.output.resolve():
        parser.error("Use a different file for the output.")
    for key, low, high in [("situations", 2, 2), ("residents", 1, 8), ("options", 2, 6)]:
        items = data.get(key) if isinstance(data, dict) else None
        if not isinstance(items, list) or not low <= len(items) <= high:
            parser.error(f"Give {low} to {high} entries for {key}.")
        if not all(isinstance(x, str) and 1 <= len(x.strip()) <= 300 for x in items):
            parser.error(f"Each entry in {key} must contain 1–300 characters.")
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
        for situation in data["situations"]:
            # Only this resident and one version of the notice enter the model.
            req = SkillChoiceRequest(0, datetime.fromisoformat("2026-12-10T12:00:00+08:00"),
                                     {"goal": resident}, {"inbox_messages": [{"content": situation}]}, [], "", [])
            pair = []
            for options in (data["options"], data["options"][::-1]):
                question = "Which option would this resident choose given their own constraints and the notice?"
                answer, = await KevBrain().answer_choices(req, [(question, options)])
                pair.append(answer)
            answers.append(pair)
        rows.append(answers)
    return {"situations": data["situations"], "residents": data["residents"], "options": data["options"],
            "answers": rows}


if __name__ == "__main__":
    import sys

    inputs, destination = parse_args(sys.argv[1:])
    report = asyncio.run(compare(inputs))
    destination.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
