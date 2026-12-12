# GOD × Kev-0.8B

[浏览器试用](https://xiaoluolyg.github.io/GOD/replays/kev/?lang=zh) · [Try in English](https://xiaoluolyg.github.io/GOD/replays/kev/?lang=en) · [Colab](https://colab.research.google.com/github/XiaoLuoLYG/GOD/blob/main/deploy/kev/club.ipynb) · [CPU run](https://github.com/XiaoLuoLYG/GOD/actions/runs/49002246391)

Type a book club notice to see Lin’s estimated response. Save the single HTML file to use it offline. The eight replays show real runs of the full model. For new simulations, edit the Colab form and press ▶ on a CPU runtime. It requires sign-in and downloads the model to the runtime. You can also run the Linux command below. Use fictional messages. No model API key is needed.

## 换个时间，谁会来？

[比较三个志愿者的选择](https://xiaoluolyg.github.io/GOD/replays/kev/meet.html?lang=zh) · [English](https://xiaoluolyg.github.io/GOD/replays/kev/meet.html?lang=en) · [自己设计活动](https://colab.research.google.com/github/XiaoLuoLYG/GOD/blob/main/deploy/kev/compare.ipynb)

把 A 拖到中午 12 点，观察小齐的选择。再把他的忙碌时段改成“全天有空”。点“保存离线版”会把两个时间和每个人的忙碌时段一起存下来。浏览器只做同一天两小时活动的冲突判断。早上和下午有空时使用同一个结果，模型没有分别学习时段偏好。

[实测记录](https://github.com/XiaoLuoLYG/GOD/actions/runs/49006061063)里，每位志愿者分别在有空和冲突时做选择。冲突时先去掉需要到场的第一项。每种情况将可用选项正序、倒序各问一次，答案不同就标为不确定。三位志愿者共 12 次 Kev 请求。两次一致仍可能不符合人物设定。

在 Colab 填活动、三位志愿者和三种选择，运行后打开 `GOD-Kev-Meet.html`。页面会包含输入和模拟结果，分享前请检查。Linux 用户也可在下方相同的 CPU 环境运行。

```sh
python3 deploy/kev/try.py --compare event.json --output choices.json --page meet.html
```

`event.json` accepts one event, 1–8 residents and 3–6 actions. Only the first requires attendance. Each resident sees one invitation and their own profile. Choices are checked in both orders. The exported page switches between the two measured states locally, so moving a free slot to another free slot preserves the same answer. The results are simulated preferences.

```json
{
  "event": "Help at a neighborhood book swap, or compile a reading list afterwards.",
  "residents": ["Sam enjoys meeting readers.", "Lee prefers working from home."],
  "options": ["Welcome readers in person", "Compile a list later", "Decline"]
}
```

## 先在浏览器里试

输入“三点在图书馆见”，再改成“图书馆那场取消了”。这里假定小林已经读到了你的消息。页面用一个根据 Kev 决策训练的小分类器估计他会不会出发。支持图书馆、市场和公园的简短中英文通知。另存[单文件版](../../docs/site/replays/kev/try.html)后，断网也能用。复杂改口、时间先后和多个地点容易误判。

下面的八组回放来自 Linux CPU。阿宁先向场地管理员小周确认地点，拿到答复才转告同在咖啡馆的小林。公园值班的小陈收不到这些私信。试试把小林放在公园，或调高管理员的回复门槛。时间线记录送达和出发，问卷记录角色自报。拖动滑块只用原有分数重算出发意愿。

## 重新跑五轮

在 Colab 中填通知、小林的目标和两人的行动门槛，点 ▶。首次下载依赖与权重需要几分钟。下载运行目录里的 `kev-decisions.json`，在浏览器回放页选“导入结果”。上传到 Colab 的内容会在远端处理，导入回放文件只在本机完成。

有 Linux x86-64 主机时，在仓库根目录运行。需要 Python 3 和 [uv](https://docs.astral.sh/uv/)。首次运行会安装 CPU 版 PyTorch 和 Kev，将两个 Python 环境分别放在 `.god/kev/`。权重缓存在运行主机。进程只监听回环地址，任务结束自动关闭。

```sh
python3 deploy/kev/try.py --notice "三点读书会已确定改在柳树市场举行。" --output kev-decisions.json
python3 deploy/kev/try.py --notice "The 3 pm book club is confirmed at the park." --threshold 0.65
python3 deploy/kev/try.py --suite --output suite.json
```

`--goal` 设置小林的目标，`--threshold` 控制他出发的意愿，`--manager-threshold` 控制小周回复的意愿，取值均为 0 到 1。单次实验的文件可导入网页。批量运行的 `suite.json` 用于比较八个条件。

## 共用一个模型，每个人自己判断

[场景配置](../../agentsociety/quick_experiments/hypothesis_kev_reading_club/experiment_1/init/init_config.json)给每个人独立的目标、收件箱、近期行动和送达记录。居民可以共用一个 [Kev](https://github.com/jaredpalmer/kev) 服务。示例固定使用 `jaredpalmer/kev-0.8b@v1.0`，没有为每个人训练单独的权重。

- `commitments` 记录一次性的沟通约定。收件人在场且环境确认送达后才算完成。`after_message_from` 指定先等谁的私信，省略 `message` 会转告原文。读书会启用了 `preserve_direct_messages` 以保留外语私信。
- `travel_notice_from` 指定小林等谁的通知。地图提供可走的地点。Kev 在一次请求内选择行动、判断行动意愿和行程是否确认。行程确认须达到 0.50，意愿须达到个人门槛。读书会的组织者和管理员默认 0.45，读者默认 0.50。
- 无可选行动时跳过推理。选择等待后，收到新消息、周围人员变化或出现干预会重新判断。没有变化时最多等 300 秒模拟时间，`reconsider_after_s: 0` 可关闭复用。每个角色最多保留六条近期决策记录。
- 全是选择题的问卷每人合并为一次请求。可选的 `"planner":"openai_compat"` 仅在有待处理干预、已挂载技能并选中重新规划时调用配置的大模型。服务出错时保留当前安排。其他实验的生成、开放式 Ask 和工具各有自己的依赖。

[八组实测](https://github.com/XiaoLuoLYG/GOD/actions/runs/49002246391/job/150721484634)共 160 个居民回合，36 次行动推理、86 次没有可选行动、38 次延续等待。另有 32 次问卷推理，得到 64 个答案。这些场景没有调用大模型。图书馆和市场两组分别从[原先的 20 次](https://github.com/XiaoLuoLYG/GOD/actions/runs/48502712387)降到 5 次 Kev 行动请求。两版的大模型调用均为零。

## 自托管

要持续服务多个实验，可在 Linux 主机上使用 Docker Compose。默认只监听回环地址，模型保存在命名卷中。以下命令和 [Docker 验证](https://github.com/XiaoLuoLYG/GOD/actions/runs/49002246391/job/150721484858)使用同一个检查点。

```sh
docker compose -f deploy/kev/compose.yaml up --build -d
docker compose -f deploy/kev/compose.yaml logs -f
# Once the weights have loaded
curl -fsS http://127.0.0.1:8009/v1/models
cd agentsociety
uv run --locked --no-dev python quick_experiments/hypothesis_kev_reading_club/experiment_1/run.py --output kev-decisions.json
```

已有服务可把 `GOD_KEV_URL` 设为完整的 `/v1/systemone` 地址。默认是 `http://127.0.0.1:8009/v1/systemone`。跨主机时请使用自己的 HTTPS 代理，在 Compose 和 GOD 两侧配置相同的 `GOD_KEV_KEY`，探测时带上 Bearer 凭证。单个居民可用 `kwargs.brain` 指定 `{"type":"kev","server":"organizer"}`，分别读取 `GOD_KEV_ORGANIZER_URL` 和 `GOD_KEV_ORGANIZER_KEY`。

## 复现浏览器判断

[训练脚本](notices.py)保存了 [142 条训练通知的 Kev 判断](https://github.com/XiaoLuoLYG/GOD/actions/runs/48998809690)。模型用 12 类手写的中英文表达特征和逻辑回归拟合“行程确认与行动意愿均达到 0.5”。遇到不确定或互相冲突的信息会请求核实。训练目标只覆盖已读到通知的小林。

```sh
# With NumPy, reproduce coefficients without downloading any weights
python3 deploy/kev/notices.py
# List the 64 regression examples. These were also used to improve the filter.
python3 deploy/kev/notices.py --panel
# On the Linux host only, score the checks, optionally remeasure all teaching decisions
python3 deploy/kev/try.py --label-notices --include-training
```
