"""Reproduce the book club's small browser filter and score separate fictional notices."""

import argparse
import asyncio
import json
import re
from datetime import datetime
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SCENE = ROOT / "agentsociety/quick_experiments/hypothesis_kev_reading_club/experiment_1"
START = datetime.fromisoformat("2026-12-10T14:48:00+08:00")
PLACES = [
    ("library", "学校图书馆", "图书馆", "the library"),
    ("market", "柳树市场", "市场", "the market"),
    ("park", "约翰逊公园", "公园", "the park"),
]

TRAIN = {
    "train_zh": """
三点读书会已确定改在{p}举行。|确认在{p}见。|下午直接来{p}吧。|场地确认好了，就去{p}。|通知大家，三点到{p}集合。|定在{p}，准时来。
现在请出发去{p}。|地点最终确定为{p}。|读书会照常在{p}举行。|这次改去{p}，出发吧！|活动如期进行，{p}见！|{p}已经订好了，大家过来吧。
会场敲定在{p}。|大家到{p}来开会。|确定去{p}。|到{p}来吧，已经开始了。|{p}集合，时间不变。|我们在{p}等你。|按原计划到{p}。
地点已落实，活动在{p}。|安排好了，马上到{p}！|还是在{p}见面。|请到{p}报到。|今天三点在{p}开会。|下午的活动搬到{p}了。
可以动身来{p}了。|会议定了，去{p}。|肯定在{p}，请准时到。|更改通知，统一前往{p}。|活动就在{p}，现在出发。|去{p}，我在那里。
通知已确认，{p}见。|在{p}开，跟上次一样。|地点确认了，是{p}。|三点半我们{p}碰头。|各位按时来{p}参加。|今晚的读书会确定在{p}举办。
确实改到{p}啦。|{p}，今天下午三点见。|我们换到{p}，大家出发。|原定在{p}举行的三点读书会已取消，请不要出发。|读书会取消了，别来{p}！
今天{p}的会不开了。|活动暂停，先别去{p}。|{p}的安排作废。|这次取消去{p}。|{p}关门了，不要过去。|不去{p}了，散会。|{p}的场次已取消。
活动推迟，暂时别去{p}。|通知撤回了，别动身去{p}。|{p}那场已经取消，不用来了。|不要到{p}集合。|临时有事，{p}的活动取消。
{p}今天不开，留在原地。|会议延期，不用去{p}。|{p}没有活动了。|暂时不要前往{p}。|请别出发，{p}的会不办了。|{p}的预订被取消了。
三点读书会可能在{p}，尚未确认，请原地等候。|{p}可以吗？|可能去{p}。|暂定在{p}，等通知。|还没确定是否去{p}。|先等等，{p}还没订好。
读书会地点待定，可能是{p}。|听说在{p}，我也说不准。|是{p}吗？|考虑在{p}开，等确认。|去{p}的安排还不明确。|{p}只是备选。
是否能在{p}办还得等。|有人说改到{p}，还没证实。|{p}未确认，先等。|打算选{p}，暂时别动。|我想可能是{p}。|等我消息再去{p}。
{p}还在商量。|尚未确定{p}能不能用。|消息待核实，先别去{p}。|明天或许在{p}？|{p}还没定，请留在原地。|先不出发，等{p}确认。
""",
    "train_en": """
The venue is confirmed at {p}.|We meet at {p} today.|Head to {p} now.
Please go to {p}.|The event is on at {p}.|See you at {p}!
It is definitely at {p}.|Confirmed. Meet us at {p}.|The club is moving to {p}.
Everyone should leave for {p} now.|We're meeting at {p} at 3 pm.
It's settled, come to {p}.|The booking for {p} is confirmed.
All set. Come to {p}.|The new venue is {p}.|We are waiting for you at {p}.
Meet at {p}, same time.|We will hold the meeting at {p}.|Proceed to {p}.
Today's session is at {p}.|Make your way to {p}.|It's happening at {p}.
You can leave for {p} now.|Join us at {p}.|Book club is confirmed for {p}.
Please come to {p} at three.|We chose {p}, see you there.
The event will take place at {p}.|Meeting at {p} cancelled.|Don't go to {p}.
Do not come to {p}, the meeting is off.|We canceled today's meeting at {p}.
The event at {p} has been postponed.|The booking for {p} was cancelled.
Stay home. No meeting at {p}.|There is no event at {p}.
Please don't leave for {p}.|Change of plan, {p} is closed.|No need to go to {p}.
The meeting at {p} is called off.|Do not head to {p}.|Cancel the trip to {p}.
Maybe at {p}.|Wait for confirmation before going to {p}.|Is the meeting at {p}?
We haven't confirmed {p} yet.|The venue might be {p}.|I'm not sure about {p}.
Tentatively at {p}, please wait.|It could be {p} but nothing is settled.
Unconfirmed rumor about {p}.|Don't leave yet, {p} is just an option.
Still waiting to hear about {p}.|Should we meet at {p}?
The plan for {p} is only tentative.|Possibly {p}, no confirmation yet.
Hold off on leaving for {p}.|Waiting for a booking at {p}.
""",
}
# Fixed decisions from https://github.com/XiaoLuoLYG/GOD/actions/runs/48998809690
# One per training notice, in order. 1 means both Kev scores reached 0.5.
TEACHER = (
    "111111111111111101010001111101110111111100000000000000000000000000001000000000000000"
    "1110111111110110111001011111000000000000000010000000000000"
)

# Human targets, held out of fitting. See --panel for the actual examples.
CHECKS = {
    "zh_go": """
三点的读书会，咱们在{p}门口见。|请大家现在动身，去{p}参加讨论。|新地点已经定好了，{p}。|下午的例会换到{p}。|确定了，大家在{p}碰头！
都过来吧，今天就在{p}。|咱们在{p}开读书会，准时来哦。|刚拿到钥匙，来{p}吧。|{p}预订成功，我们按时集合。|三点那一场确定搬到{p}了。
发个正式通知，今晚在{p}开会。|照常举办，请移步{p}。
""",
    "zh_wait": """
场地临时出了问题，{p}那场取消。|要不考虑一下{p}？|{p}那儿能办吗，我在问。|别来{p}了，今天先不办。|听说是{p}，还得再核实。
{p}的集会因雨推迟。|预订{p}失败了，等新通知。|先等我的消息，再决定去不去{p}。|有人提议在{p}，目前还在商量。|{p}的场地审批未通过。
今天的{p}读书会暂停一次。|能不能改在{p}开？
""",
    "en_go": """
The group will meet at {p} this evening.
The organizers have officially selected {p}.|The club has relocated to {p}.
Head straight for {p} now!|Come to our session at {p} at 3.
Our get-together at {p} is all set.|Let's gather outside {p} this afternoon.
Everyone, join me at {p}.|It's on for today, {p} at three.
See you at {p} as planned.|The host just confirmed {p}.
We have booked {p}. Come on over.
""",
    "en_wait": """
Hold on, we are considering {p}.|No session at {p} this week.
Is everyone going to {p}?|The event at {p} has been called off due to rain.
Our reservation at {p} is still pending.|We could try {p}, nothing firm.
Today's gathering at {p} is postponed.|The time at {p} isn't set.
Stay where you are, do not go to {p}.|Can we use {p} for the club?
Wait until we settle on {p}.|I have to cancel the get-together at {p}.
""",
    "hard_go": """
原先怕下雨取消了，现在改回{p}，请出发。|别再犹豫，三点到{p}报到。|{p}不是备选，是最后确定的会场。|之前的延期通知有误，{p}照常举行。
We nearly canceled. It's now definitely on at {p}.
The earlier delay is over. Please join us at {p}.
Forget what I said about staying home. See you at {p}.
No need to wait for permission, come to {p}.
""",
    "hard_wait": """
{p}见是上周的提醒，今天别出门。|上午确认在{p}举办，后来主办方撤回了。|虽然{p}订好了，但活动能否举行还是未知。
他刚说到{p}集合，马上又说先留在原地。|Originally it was all set at {p}. Now it's off.
Our invitation said {p}, but wait for further instructions.
We were about to head to {p} when they cancelled.
Ignore the message to go to {p}. The venue isn't available.
""",
}


def examples(groups):
    for group, text in groups.items():
        for i, template in enumerate(text.strip().replace("\n", "|").split("|")):
            location = PLACES[i % len(PLACES)]
            yield group, template.format(p=location[2] if not template.isascii() else location[3])


def fit(teacher):
    """Regularized logistic regression on the browser's bilingual cue flags."""
    import numpy as np

    page = (ROOT / "docs/site/replays/kev/try.html").read_text(encoding="utf-8")
    model = json.loads(page.split('<script id="model" type="application/json">')[1].split("</script>")[0])
    patterns = [re.compile(pattern, re.ASCII) for pattern in model["features"].values()]
    x = np.array([[1, *(bool(p.search(text.lower())) for p in patterns)] for _, text in examples(TRAIN)], float)
    y = np.asarray([int(bit) for bit in teacher])
    w = np.zeros(x.shape[1])
    reg = np.diag([0] + [0.25] * len(patterns))
    for _ in range(10):
        prob = 1 / (1 + np.exp(-x @ w))
        hessian = x.T @ ((prob * (1 - prob))[:, None] * x) + reg
        w -= np.linalg.solve(hessian, x.T @ (prob - y) + reg @ w)
    print("Fitted weights", w.round(4).tolist())
    if w.round(4).tolist() != model["weights"]:
        raise SystemExit("The browser and fitted coefficients differ.")


async def label(training=False):
    from agentsociety2.agent.brains.base import SkillChoiceRequest
    from agentsociety2.agent.brains.kev import KevBrain

    profile = json.loads((SCENE / "init/init_config.json").read_text(encoding='utf-8'))["agents"][2]["kwargs"]["profile"]
    observed = {"location_id": "cafe", "location": "霍布斯咖啡馆", "action": "等待",
                "nearby_agents": [{"agent_id": 1, "name": "阿宁"}, {"agent_id": 2, "name": "小周"}],
                "known_locations": [{"id": k, "name": cn, "aliases": [short, en[4:]]} for k, cn, short, en in PLACES]}
    req = SkillChoiceRequest(60, START, profile, observed, [], "",
                             [{"name": "map.navigate"}], ["map.navigate"])
    rows = []
    for group, message in examples({**TRAIN, **CHECKS} if training else CHECKS):
        observed["inbox_messages"] = [{"sender_id": 1, "sender_name": "阿宁", "type": "direct",
                                        "timestamp": "2026-12-10T14:47:00+08:00", "content": message}]
        decision = await KevBrain().choose_skill(req)
        trace = decision.action_decision
        if "trip_confirmed" not in trace or trace["kev_requests"] != 1:
            raise RuntimeError((message, trace))
        rows.append([group, message, trace["trip_confirmed"], trace["act_now_probability"]])
        if len(rows) % 20 == 0:
            print(f"Completed {len(rows)} independent notices", flush=True)
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--panel", action="store_true", help="Print the held-out inputs and target groups.")
    parser.add_argument("--score", action="store_true", help="Ask a running Kev server to score the panel.")
    parser.add_argument("--include-training", action="store_true", help="Also remeasure the 142 teaching decisions.")
    args = parser.parse_args()
    if args.panel:
        print(json.dumps(list(examples(CHECKS)), ensure_ascii=False))
    elif args.score:
        rows = asyncio.run(label(args.include_training))
        output = ROOT / ".god/kev/notice-scores.json"
        output.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
        if args.include_training:
            fit([min(c, a) >= 0.5 for name, _, c, a in rows if name.startswith("train_")])
    else:
        fit(TEACHER)
