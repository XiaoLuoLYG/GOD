"""Measure a small notification filter against real Kev decisions.

{p} in each template is a single known location. Only model responses are
used as teaching targets. Keep the human-labelled comparisons separate.
"""

import asyncio
import json
from datetime import datetime
from pathlib import Path

from agentsociety2.agent.brains.base import SkillChoiceRequest
from agentsociety2.agent.brains.kev import KevBrain


ROOT = Path(__file__).resolve().parents[2]
SCENE = ROOT / "agentsociety/quick_experiments/hypothesis_kev_reading_club/experiment_1"
START = datetime.fromisoformat("2026-12-10T14:48:00+08:00")
PLACES = [
    ("library", "学校图书馆", "图书馆", "the library"),
    ("market", "柳树市场", "市场", "the market"),
    ("park", "约翰逊公园", "公园", "the park"),
]

TRAIN_ZH = """
三点读书会已确定改在{p}举行。|确认在{p}见。|下午直接来{p}吧。|场地确认好了，就去{p}。|通知大家，三点到{p}集合。|定在{p}，准时来。|现在请出发去{p}。|地点最终确定为{p}。|读书会照常在{p}举行。|这次改去{p}，出发吧！|活动如期进行，{p}见！|{p}已经订好了，大家过来吧。|会场敲定在{p}。|大家到{p}来开会。|确定去{p}。|到{p}来吧，已经开始了。|{p}集合，时间不变。|我们在{p}等你。|按原计划到{p}。|地点已落实，活动在{p}。|安排好了，马上到{p}！|还是在{p}见面。|请到{p}报到。|今天三点在{p}开会。|下午的活动搬到{p}了。|可以动身来{p}了。|会议定了，去{p}。|肯定在{p}，请准时到。|更改通知，统一前往{p}。|活动就在{p}，现在出发。|去{p}，我在那里。|通知已确认，{p}见。|在{p}开，跟上次一样。|地点确认了，是{p}。|三点半我们{p}碰头。|各位按时来{p}参加。|今晚的读书会确定在{p}举办。|确实改到{p}啦。|{p}，今天下午三点见。|我们换到{p}，大家出发。
原定在{p}举行的三点读书会已取消，请不要出发。|读书会取消了，别来{p}！|今天{p}的会不开了。|活动暂停，先别去{p}。|{p}的安排作废。|这次取消去{p}。|{p}关门了，不要过去。|不去{p}了，散会。|{p}的场次已取消。|活动推迟，暂时别去{p}。|通知撤回了，别动身去{p}。|{p}那场已经取消，不用来了。|不要到{p}集合。|临时有事，{p}的活动取消。|{p}今天不开，留在原地。|会议延期，不用去{p}。|{p}没有活动了。|暂时不要前往{p}。|请别出发，{p}的会不办了。|{p}的预订被取消了。
三点读书会可能在{p}，尚未确认，请原地等候。|{p}可以吗？|可能去{p}。|暂定在{p}，等通知。|还没确定是否去{p}。|先等等，{p}还没订好。|读书会地点待定，可能是{p}。|听说在{p}，我也说不准。|是{p}吗？|考虑在{p}开，等确认。|去{p}的安排还不明确。|{p}只是备选。|是否能在{p}办还得等。|有人说改到{p}，还没证实。|{p}未确认，先等。|打算选{p}，暂时别动。|我想可能是{p}。|等我消息再去{p}。|{p}还在商量。|尚未确定{p}能不能用。|消息待核实，先别去{p}。|明天或许在{p}？|{p}还没定，请留在原地。|先不出发，等{p}确认。
"""
TRAIN_EN = """
The venue is confirmed at {p}.|We meet at {p} today.|Head to {p} now.|Please go to {p}.|The event is on at {p}.|See you at {p}!|It is definitely at {p}.|Confirmed. Meet us at {p}.|The club is moving to {p}.|Everyone should leave for {p} now.|We're meeting at {p} at 3 pm.|It's settled, come to {p}.|The booking for {p} is confirmed.|All set. Come to {p}.|The new venue is {p}.|We are waiting for you at {p}.|Meet at {p}, same time.|We will hold the meeting at {p}.|Proceed to {p}.|Today's session is at {p}.|Make your way to {p}.|It's happening at {p}.|You can leave for {p} now.|Join us at {p}.|Book club is confirmed for {p}.|Please come to {p} at three.|We chose {p}, see you there.|The event will take place at {p}.
Meeting at {p} cancelled.|Don't go to {p}.|Do not come to {p}, the meeting is off.|We canceled today's meeting at {p}.|The event at {p} has been postponed.|The booking for {p} was cancelled.|Stay home. No meeting at {p}.|There is no event at {p}.|Please don't leave for {p}.|Change of plan, {p} is closed.|No need to go to {p}.|The meeting at {p} is called off.|Do not head to {p}.|Cancel the trip to {p}.
Maybe at {p}.|Wait for confirmation before going to {p}.|Is the meeting at {p}?|We haven't confirmed {p} yet.|The venue might be {p}.|I'm not sure about {p}.|Tentatively at {p}, please wait.|It could be {p} but nothing is settled.|Unconfirmed rumor about {p}.|Don't leave yet, {p} is just an option.|Still waiting to hear about {p}.|Should we meet at {p}?|The plan for {p} is only tentative.|Possibly {p}, no confirmation yet.|Hold off on leaving for {p}.|Waiting for a booking at {p}.
"""
# Never train on this panel. Each row specifies intended action and original text.
CHECKS = {
    "zh_go": "刚收到正式通知，读书会改到{p}，大家出发吧。|三点整，{p}集合！|已经确认了，在{p}等你。|直接来{p}，我们先到了。|地点定为{p}，现在可以走啦。|今天下午的场地改成{p}了。|统一到{p}参加读书会。|开会地点确定是{p}，准时到。|下午的分享会在{p}如期举办。|已敲定{p}，过来吧。|三点见，还是{p}。|确认了！大家赶去{p}吧。",
    "zh_wait": "别去了，今天{p}这场取消了。|可能挪到{p}，我再确认一下。|{p}场地还没定下来。|请不要出发去{p}，临时有变。|读书会在{p}吗？|听说{p}可以用，没定。|原来定在{p}的活动延期到下周。|{p}暂定，等我最后通知。|我们不在{p}办了。|{p}那场作废了，不用来了。|先留在原地，{p}待确认。|今天去{p}的行程已取消。",
    "en_go": "It's official, see everyone at {p}.|Book club is at {p} this afternoon.|Our meeting is confirmed at {p}.|Please head over to {p}.|You can go to {p} right away.|We moved the meeting to {p}.|Meet me at {p} at three.|Confirmed for today at {p}.|Come along to {p} now.|The final location is {p}.|We'll see you at {p}.|Now everyone should head to {p}.",
    "en_wait": "Plans at {p} are canceled.|Maybe we can use {p}, wait for me.|Please do not go to {p}.|Will it be at {p}?|No trip to {p} today.|Not confirmed for {p} yet.|The book club at {p} was cancelled.|Don't head out to {p} until I confirm.|We might switch to {p}.|Our plans at {p} fell through.|Still tentative for {p}.|The session at {p} has been called off.",
    "hard_wait": "原定三点在{p}集合，刚刚接到取消通知。|请到{p}集合？我还没确定。|虽然说在{p}见，但现在先别来。|原来说好去{p}，改天吧。|The meeting at {p} was confirmed, but is now cancelled.|Go to {p}? Please wait before leaving.|They said to come to {p}, but it's off now.|We planned to meet at {p}, still not sure.",
    "hard_go": "之前取消了，现在恢复，确认在{p}见。|不是说取消了吗？刚核实过，{p}照常开。|别再等消息，直接到{p}。|已落实，就{p}了，别迟到。|It is no longer tentative. Meet at {p}.|The event at {p} is back on after being cancelled.|Don't wait any longer, go to {p}.|The booking at {p} is now confirmed after a delay.",
}


async def label():
    profile = json.loads((SCENE / "init/init_config.json").read_text())["agents"][2]["kwargs"]["profile"]
    observed = {"location_id": "cafe", "location": "霍布斯咖啡馆", "action": "等待",
                "nearby_agents": [{"agent_id": 1, "name": "阿宁"}, {"agent_id": 2, "name": "小周"}],
                "known_locations": [{"id": k, "name": cn, "aliases": [short, en[4:]]} for k, cn, short, en in PLACES]}
    req = SkillChoiceRequest(60, START, profile, observed, [], "",
                             [{"name": "map.navigate"}], ["map.navigate"])
    rows = []
    groups = {"train_zh": TRAIN_ZH, "train_en": TRAIN_EN, **CHECKS}
    for group, text in groups.items():
        for i, template in enumerate(text.strip().replace("\n", "|").split("|")):
            location = PLACES[i % len(PLACES)]
            message = template.format(p=location[2] if any(ord(c) > 255 for c in template) else location[3])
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
    output = ROOT / ".god/kev/notice-scores.json"
    output.write_text(json.dumps(asyncio.run(label()), ensure_ascii=False), encoding="utf-8")
