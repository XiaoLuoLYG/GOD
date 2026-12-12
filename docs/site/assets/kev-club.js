// A local view of GOD receipts. Only the threshold preview recomputes a choice.
const el = (id) => document.getElementById(id);
const roles = [1, 2, 3, 4];

function node(tag, text, className) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (className) n.className = className;
  return n;
}

function valid(run) {
  const unit = x => Number.isFinite(x) && x >= 0 && x <= 1;
  const count = x => Number.isInteger(x) && x >= 0 && x <= 20;
  const who = x => roles.includes(x);
  if (!run || !unit(run.threshold) || !unit(run.manager_threshold) ||
      typeof run.notice !== "string" || run.notice.length > 600 ||
      ![run.decisions, run.positions, run.delivered_messages, run.started_trips].every(Array.isArray) ||
      run.decisions.length !== 20 || run.positions.length !== 20 ||
      run.requests?.errors !== 0 || !["kev", "llm", "idle", "waiting"].every(k => count(run.requests[k])) ||
      run.survey_requests !== 4 || !roles.every(id => ["notice", "next"].every(k =>
        typeof run.survey?.[id]?.[k] === "string" && run.survey[id][k].length <= 100))) return false;
  const times = [...new Set(run.decisions.map(d => d.time))];
  return times.length === 5 && times.every((time, i) =>
    typeof time === "string" && Number.isFinite(Date.parse(time)) &&
    roles.every(id => run.decisions.some(d => d.time === time && d.resident === id) &&
      run.positions.some(p => p[0] === i && p[1] === id))) &&
    run.decisions.every(d => ["idle", "waiting", "kev"].includes(d.route)
      && (d.route !== "kev" || unit(d.act_now_probability))
      && (!("trip_confirmed" in d) || (unit(d.trip_confirmed) && unit(d.act_now_probability)))) &&
    run.positions.every(p => Number.isInteger(p[2]) && p[2] >= 0 && p[2] < 140 &&
      Number.isInteger(p[3]) && p[3] >= 0 && p[3] < 100 && (!p[5] || typeof p[5] === "string")) &&
    run.delivered_messages.every(m => who(m.from) && who(m.to) && times.includes(m.time) &&
      typeof m.text === "string" && m.text.length <= 600) &&
    run.started_trips.every(t => who(t.resident) && times.includes(t.time) && typeof t.to === "string");
}

export async function mount(locale, seek) {
  const zh = locale === "zh";
  const say = (cn, en) => zh ? cn : en;
  const names = zh ? ["", "阿宁", "小周", "小林", "小陈"] : ["", "Ning", "Zhou", "Lin", "Chen"];
  const labels = {
    library: say("图书馆见", "Library"), market: say("改到市场", "Market"),
    park: say("英文通知去公园", "Park · English"),
    cancelled: say("活动取消", "Cancelled"), tentative: say("地点待定", "Tentative"),
    away: say("小林不在场", "Lin is away"), hesitant: say("管理员更谨慎", "Cautious manager"),
    cautious: say("小林更谨慎", "Cautious Lin")
  };
  const translations = new Map([
    ["小周，请确认三点读书会在哪里举行？", "Zhou, where is the 3 pm book club meeting?"],
    ["三点读书会已确定改在图书馆举行。", "The 3 pm book club is confirmed at the library."],
    ["三点读书会已确定改在柳树市场举行。", "The 3 pm book club is moving to the market."],
    ["原定在图书馆举行的三点读书会已取消，请不要出发。", "The 3 pm meeting at the library is cancelled. Please stay put."],
    ["三点读书会可能在图书馆，尚未确认，请原地等候。", "The library is tentative. Wait for confirmation."],
    ["不用再确认", "No"], ["希望有人确认", "Yes"], ["继续当前安排", "Carry on"],
    ["找人核实", "Check with someone"], ["调整计划", "Change plans"]
  ]);
  const translate = value => zh ? value : translations.get(value) || value;
  const place = id => ({ library: say("图书馆", "the library"), market: say("柳树市场", "the market"),
    park: say("公园", "the park"), cafe: say("咖啡馆", "the café"), home: say("家", "home"),
    supply_store: say("供给店", "the store"), pub: say("酒馆", "the pub"), dorm: say("宿舍", "the dorm"),
    school: say("学校", "the school"), pharmacy: say("药房", "the pharmacy") })[id] || id;
  if (zh) document.querySelectorAll("[data-zh]").forEach(n => n.textContent = n.dataset.zh);
  document.title = document.querySelector("h1").textContent + " · GOD";
  el("cases").setAttribute("aria-label", say("选择实验条件", "Choose a scenario"));
  document.querySelector("[data-step-range]").setAttribute("aria-label", say("回放进度", "Replay step"));

  if (el("meet")) el("meet").href = "meet.html?lang=" + locale;
  const frame = el("local");
  frame.title = say("写一条通知，在本机试算", "Try a short notice locally");
  frame.onload = () => {
    const form = frame.contentDocument?.querySelector("main");
    if (form) new ResizeObserver(() => {
      frame.style.height = Math.ceil(form.getBoundingClientRect().height) + "px";
    }).observe(form);
  };
  frame.src = "try.html?lang=" + locale;

  const response = await fetch("decisions.json");
  if (!response.ok) throw new Error("Missing club decisions");
  const { runs, source } = await response.json();
  let current;
  let times;
  const buttons = new Map();
  function addCase(key, label) {
    const button = node("button", label);
    button.onclick = () => { select(key); seek(4); };
    el("cases").append(button);
    buttons.set(key, button);
  }
  for (const [key, label] of Object.entries(labels)) {
    if (!valid(runs[key])) throw new Error("Incomplete club receipt: " + key);
    addCase(key, label);
  }

  function renderEvents() {
    el("events").replaceChildren();
    times.forEach((time, i) => {
      const message = current.delivered_messages.find(m => m.time === time);
      const trip = current.started_trips.find(t => t.time === time && t.resident === 3);
      const position = current.positions.find(p => p[0] === i && p[1] === 3);
      const manager = current.decisions.find(d => d.resident === 2 && d.time === time && d.route === "kev");
      const arrived = current.delivered_messages.some(m => m.to === 3 && m.time < time);
      const actor = message?.from || (manager ? 2 : i === 4 && !trip ? 4 : 3);
      const row = node("button");
      row.onclick = () => seek(i);
      const copy = node("span");
      let title = names[actor];
      let line = say("没有收到组织者的私信，原地等候。", "No notice from the organizer. Waiting.");
      if (message) {
        title += " → " + names[message.to];
        line = translate(message.text);
      } else if (trip) {
        line = say("出发前往", "Left for ") + place(trip.to);
      } else if (manager) {
        line = say("暂未回复。行动分数 ", "No reply. Action score ") + manager.act_now_probability.toFixed(4)
          + say("，门槛 ", ", threshold ") + current.manager_threshold;
      } else if (i === 4) {
        line = say("在公园值班，没有收到这串私信。", "On duty in the park, outside this conversation.");
      } else if (arrived) {
        line = say("已收到转告，本轮没有出发。", "Received the notice and stayed put.");
      } else if (position[4] === "park") {
        line = say("在公园，没听到咖啡馆里的转告。", "In the park, out of earshot of the café.");
      }
      copy.append(node("strong", title), node("span", line));
      row.append(node("time", time.slice(11, 16)), node("span", null, "sprite s" + actor), copy);
      const item = node("li");
      item.append(row);
      el("events").append(item);
    });
  }
  function meter(label, score) {
    const line = node("div", null, "score");
    const bar = node("progress");
    bar.max = 1;
    bar.value = score;
    bar.setAttribute("aria-label", label);
    line.append(node("span", label), node("strong", score.toFixed(4)), bar);
    el("scores").append(line);
  }

  function renderDecision() {
    const reader = current.decisions.find(d => d.resident === 3 && d.trip_confirmed != null);
    const trip = current.started_trips.find(t => t.resident === 3);
    const received = current.delivered_messages.some(m => m.to === 3);
    el("outcome").textContent = trip
      ? say("小林出发去", "Lin left for ") + place(trip.to)
      : say("小林留在原地", "Lin stayed put");
    let reason = received ? say("收到通知，但没有可执行的行程。", "No executable trip in the notice.")
      : say("小林没收到转告，所以没有出行选项。", "Lin never received the notice. No trip was available.");
    el("scores").replaceChildren();
    el("tune").hidden = !reader;
    if (reader) {
      reason = reader.trip_confirmed < 0.5
        ? say("通知提到了地点，但 Kev 判断行程没有确认。", "A place was mentioned, but Kev judged the trip unconfirmed.")
        : trip ? say("收到了转告，行程确认和行动意愿都过了门槛。", "Lin received the notice and passed both thresholds.")
          : say("行程已确认，小林的行动意愿还没达到门槛。", "The trip is confirmed, but Lin’s action score is below the threshold.");
      meter(say("行程确认 · 门槛 0.50", "Trip confirmed · min 0.50"), reader.trip_confirmed);
      meter(say("行动意愿 · 门槛 ", "Ready to act · min ") + current.threshold.toFixed(2), reader.act_now_probability);
      const slider = el("threshold");
      slider.value = current.threshold;
      slider.oninput = () => {
        el("value").value = Number(slider.value).toFixed(2);
        const leave = reader.trip_confirmed >= 0.5 && reader.act_now_probability >= Number(slider.value);
        el("estimate").textContent = leave ? say("按这个门槛会出发", "Would leave") : say("按这个门槛会等候", "Would stay");
      };
      slider.oninput();
    }
    el("explanation").textContent = reason;
    const { kev, llm, idle, waiting } = current.requests;
    el("cost").replaceChildren(
      node("strong", say(`20 个回合 · Kev 决策 ${kev} 次`, `20 turns · ${kev} Kev decisions`)),
      node("p", say(`${idle} 次没有可选行动，${waiting} 次延续等待。`, `${idle} idle turns, ${waiting} continued waits.`)),
      node("small", say(`另有问卷 ${current.survey_requests} 次 · 大模型 ${llm} 次`,
        `${current.survey_requests} additional survey calls · ${llm} LLM calls`))
    );
    el("answers").replaceChildren(...roles.map(id => {
      const row = node("tr");
      row.append(node("th", names[id]), node("td", translate(current.survey[id].notice)), node("td", translate(current.survey[id].next)));
      return row;
    }));
  }

  function select(key) {
    current = runs[key];
    times = [...new Set(current.decisions.map(d => d.time))].sort();
    buttons.forEach((b, k) => b.setAttribute("aria-pressed", String(k === key)));
    const url = new URL(location.href);
    el("source").replaceChildren();
    if (key === "custom") {
      url.searchParams.delete("case");
      el("source").textContent = say("本地导入 · ", "Local import · ") + current.notice;
    } else {
      url.searchParams.set("case", key);
      const link = node("a", say("查看运行记录", "See run"));
      link.href = "https://github.com/XiaoLuoLYG/GOD/actions/runs/" + source;
      el("source").append(say("Kev-0.8B 的真实 CPU 回放。切换场景不重新推理。", "Recorded Kev-0.8B CPU runs. Switching scenarios uses saved results. "), link);
    }
    history.replaceState(null, "", url);
    renderEvents();
    renderDecision();
  }

  async function readFile(file) {
    if (!file) return;
    try {
      if (file.size > 65536) throw new Error();
      const { custom } = JSON.parse(await file.text());
      if (!valid(custom)) throw new Error();
      runs.custom = custom;
      if (!buttons.has("custom")) addCase("custom", say("我的通知", "My notice"));
      buttons.get("custom").click();
      el("feedback").textContent = say("已在本地打开。", "Opened locally.");
      buttons.get("custom").focus();
    } catch {
      el("feedback").textContent = say("请选择一次完整的五轮实验生成的 kev-decisions.json。", "Choose kev-decisions.json from one complete five-turn run.");
    }
  }
  el("load").onclick = () => el("file").click();
  el("file").onchange = e => { readFile(e.target.files[0]); e.target.value = ""; };
  el("drop").ondragover = e => e.preventDefault();
  el("drop").ondrop = e => { e.preventDefault(); readFile(e.dataTransfer.files[0]); };

  const key = new URLSearchParams(location.search).get("case");
  select(buttons.has(key) ? key : "library");
  return index => {
    document.querySelector("[data-replay-status]").textContent = times[index].slice(11, 16);
    Array.from(el("events").children).forEach((li, i) => {
      li.firstChild.setAttribute("aria-current", i === index ? "step" : "false");
      li.classList.toggle("future", i > index);
    });
    const positions = new Map();
    for (const [step, id, x, y, location, target] of current.positions) {
      if (step !== index) continue;
      const k = x + "," + y;
      if (positions.has(k)) positions.get(k).name += " · " + names[id];
      else positions.set(k, { id, name: names[id], x, y, location, target });
    }
    // The Ville has 140 × 100 tiles. Keep labels readable at every zoom level.
    el("markers").replaceChildren(...[...positions.values()].map(({ id, name, x, y, location, target }) => {
      const pin = node("span", null, "pin");
      pin.style.left = (x + 0.5) / 140 * 100 + "%";
      pin.style.top = y + 0.5 + "%";
      const label = node("strong", name, id === 3 ? "below" : "");
      label.append(node("small", (target ? "→ " : "") + place(target || location)));
      pin.append(label);
      return pin;
    }));
    return { step: index + 1 };
  };
}
