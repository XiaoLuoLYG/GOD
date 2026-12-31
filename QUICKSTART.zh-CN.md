# GOD 快速开始

从一台干净机器进入配置向导，再跑到 GOD 控制台所需的最短路径。

> English: [QUICKSTART.md](QUICKSTART.md)

---

## 不配模型密钥，先试四位居民

[**换个时间，谁会来？**](https://xiaoluolyg.github.io/GOD/replays/kev/meet.html?lang=zh) 拖动两个时段，看看三位志愿者怎么选。保存后的网页约 11 KB，断网也能改时间。[换成自己的活动和角色](https://colab.research.google.com/github/XiaoLuoLYG/GOD/blob/main/deploy/kev/compare.ipynb)需要登录 Colab。

[**试试 Kev 读书会**](https://xiaoluolyg.github.io/GOD/replays/kev/?lang=zh)。写一句“三点在图书馆见”或“图书馆那场取消了”，浏览器就在本机估计小林会怎么选。免登录，单文件约 10 KB。下方的八组 Kev-0.8B 实测回放会显示谁收到了私信、谁出发了。想用自己的通知重新跑五轮，登录 [Colab](https://colab.research.google.com/github/XiaoLuoLYG/GOD/blob/main/deploy/kev/club.ipynb) 后按 ▶，模型下载到云端 CPU 环境。也可以[自行部署](deploy/kev/README.md)。 已有源码可运行 `python3 scripts/preview.py --kev` 预览。

## 先看回放

[观看小镇](https://xiaoluolyg.github.io/GOD/replays/god-town/?lang=zh)或[校园实验](https://xiaoluolyg.github.io/GOD/replays/pku-public-situation/?lang=zh)，无需账号或 API 密钥。已经下载仓库的话，在根目录运行 `python3 scripts/preview.py`（Windows 用 `py scripts/preview.py`）。离线回放只用 Python 3.9 以上，按 Ctrl+C 退出。

如果想向居民提问、改变下一步行动，请按下面的步骤启动实时实验。

## 1. 前置依赖

需要安装：

- macOS/Linux：Python 3.11+、Node.js 与 `npm`、[`uv`](https://docs.astral.sh/uv/)、`screen`、`lsof` 和 `curl`
- Windows：PowerShell 5.1+ 和 `winget`；启动脚本会补齐缺失的 Git、Node.js LTS/npm 与 `uv`

macOS：

```bash
brew install python node uv screen
```

Windows 如果还不能执行 `git clone`，先运行 `winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements` 安装 Git，或直接下载仓库 ZIP。

## 2. 克隆

```bash
git clone --depth 1 https://github.com/XiaoLuoLYG/GOD.git
cd GOD
```

## 3. 启动

macOS/Linux：

```bash
./scripts/god.sh start
```

Windows PowerShell：

```powershell
.\scripts\god.cmd start
```

`start` 会复用当前仓库目录启动的服务。如果端口已被其他应用占用，终端会提示端口和要在 `.env` 中修改的配置项。修改后再运行 `start`。

如果正在使用内置 JiuwenClaw 的旧版 GOD，请在更新代码前先运行 `stop`。升级到 JiuwenSwarm 后，首次启动会沿用原有的运行时实例工作区，并将其中的智能体数据复制到新目录。

第一次运行会自动完成：

1. 从 `.env.example` 创建 `.env`。
2. 安装 Python 和 Node 依赖。
3. 启动 setup 模式的后端/控制台。
4. 在浏览器打开 `/setup` 配置向导。
5. 等你保存模型配置，并选择要打开的实验。
6. 为这个当前实验启动完整栈，创建 live session，先跑完第 1 步，并打开控制台。

<p align="center">
  <img src="docs/assets/screenshots/02-setup-wizard-zh.png" alt="GOD 实验配置向导" width="100%" />
</p>


两个内置实验都可以直接使用默认安装。生成统计报告或训练推荐模型时，参见[按需安装研究工具](docs/developer/zh/installation.rst#按需安装研究工具)。

在向导的 **模型** 页选择 **居民运行方式**，填写下表的模型配置。想跳过九问下载，可以选 **OpenAI 兼容 API**。点 **测试连接** 会向模型服务发送一条短消息，可能产生费用。选择 Codex 时还会测试一次临时 Codex 会话。若测试失败，请核对密钥、服务地址和模型名后重试。只有明确勾选仍要保存，才能在测试失败后写入配置。

点 **保存并选择实验**，或点 **使用已保存的配置选择实验**。电脑上可以直接选小镇或校园，窄屏上先点 **浏览内置实验**。

- **一键启动** 使用按钮上标出的现有名单人数。第一步会自动运行，人数越多，模型请求可能越多。
- **自定义新实验** 沿用所选地图，在下一页设置人数。想先试 1 人，可以将 **智能体数量** 改成 1，生成草案，核对后再点 **保存并启动**。这会创建一个新实验。

第一帧完成后会自动打开控制台。下次运行 `start` 会接着上次的进度。重新配置时，可直接点向导顶部带实验名的 **继续实验**。

可以从 [GitHub 发行包](https://github.com/XiaoLuoLYG/GOD/releases/tag/public-site-packs) 或 [AtomGit 发行包](https://atomgit.com/yigeluo/GOD/releases) 下载实验包，再在同一页点 **导入实验 ZIP**。

| 变量 | 示例 |
| :-- | :-- |
| `GOD_LLM_API_KEY` | `sk-...` |
| `GOD_LLM_API_BASE` | `https://api.openai.com/v1` |
| `GOD_LLM_MODEL` | `gpt-5.4` |

服务地址和所选模型需要支持 OpenAI 兼容的聊天补全接口。密钥保存在本地 `.env`，请求会发给你配置的模型服务。实验选择保存在 `.god/current_experiment.json`。还没有模型账户时，可以先体验 [GOD 小镇浏览器回放](https://xiaoluolyg.github.io/GOD/replays/god-town/)。

生成地图和角色图片需要单独配置 `IMAGE_GEN_API_KEY`。如果之前保存了 OpenAI 的 `gpt-image-1.5`，打开 **地图工作台 → 图片模型配置**，在旧模型旁选择 **改用 gpt-image-2.6-flare**，再点击 **保存配置**。使用自定义服务时可以保留该服务的模型名。

切换内置实验前，在仓库根目录运行以下命令（Windows 用 `.\scripts\god.cmd configure`）。它会停止当前会话并重新打开向导，请保持终端开启。

```bash
./scripts/god.sh configure
```

## 4. 打开控制台

启动完成后，脚本会自动打开当前实验的控制台，并打印类似这样的 URL：

```text
http://127.0.0.1:5174/pixel-replay/god_town/1
```

如果浏览器没有自动打开，手动打开这个 URL。你应该能看到像素小镇、居民列表、step 控制条和实时控制台。

## 5. 验证

```bash
./scripts/god.sh status
```

后端和控制台应显示 `up`。当有居民使用九问选技能或回答 Ask 时，启动器会启用 JiuwenSwarm 服务。

### 选择 Agent 后端

运行 `./scripts/god.sh configure`（Windows 用 `.\scripts\god.cmd configure`）可以更改 **默认居民运行时**。

| 向导选项 | 需要准备什么 |
| --- | --- |
| **JiuwenSwarm** | 填好模型服务配置即可。首次使用会下载并校验 JiuwenSwarm v0.2.10，重启时复用安装。九问服务启动时会向模型发一条短请求，可能计费。 |
| **OpenAI 兼容 API** | 准备服务地址、密钥和模型名。可以连接在线服务，或已在本机运行的兼容服务。 |
| **Codex** | 需要较新的 Codex CLI 和本机登录。按向导提示在终端运行 `codex login`。GOD 的实验草案和全局摘要仍使用 GOD 模型配置。[安装 Codex CLI](https://learn.chatgpt.com/docs/codex/cli) |

只要有居民用到九问，就需要首次下载运行包（约 43 MiB，另需安装依赖）。启动器先试 GitHub，失败后自动改用 AtomGit，核对 SHA-256 后缓存在当前仓库的 `.god/jiuwen-*` 目录。中断后重新运行 `start` 即可。若已有兼容的九问源码目录，可以在启动前把环境变量 `RUNTIME_ROOT` 设为它的绝对路径。升级现有安装前请先运行 `stop`。

九问默认以 `app` 模式运行，在 GOD 控制台就可以完成实验。需要单独打开九问开发界面时，在 `.env` 中写入 `RUNTIME_MODE=dev` 并执行 `restart`。启动器会额外安装这套前端依赖，界面默认使用 6173 端口。移除该设置并重启即可恢复默认模式。

本机缺少 Codex 或尚未登录时，向导会给出安装和登录指引。也可以选另外两种运行时继续。若想在当前实验应用新配置，点 **保存并继续当前实验**。

仿真推进时，居民收到的消息、环境变化和待处理的干预会发到该居民的 Codex 会话。点名 Ask 也会发到同一个会话。Codex 保存对话历史，GOD 继续保存世界状态、技能记忆和回放，并把上一轮技能执行结果带回会话。`restart` 会续接当前 run 的会话，`new-run` 会开始新的会话。对于实验中关闭记忆的居民，Codex 每次使用临时会话。

实验可在 `init/init_config.json` 中用 `agent_backend` 覆盖向导默认值，单个居民还可以用 `kwargs.brain` 覆盖实验设置。已有的 `JiuwenClawAgent` 记录同样适用。

```json
{
  "agent_backend": {"type": "kev"}
}
```

| 后端 | 本机配置 | 能力 |
| --- | --- | --- |
| `jiuwenclaw` | GOD 的常规模型配置 | 技能选择和 Ask |
| `codex` | 本机 Codex 登录 | 独立的居民会话，接收世界消息、干预和点名 Ask |
| `openai_compat` | `GOD_LLM_API_BASE`、`GOD_LLM_API_KEY`、`GOD_LLM_MODEL` | 技能选择和 Ask |
| `command` | `GOD_AGENT_COMMANDS`，用 JSON 对象把命令配置名映射到参数数组 | 技能选择和 Ask |
| `kev` | `GOD_KEV_URL`，服务启用鉴权时填写 `GOD_KEV_KEY` | 每个居民结合个人目标、收件箱和行动回执，决定等待、联络谁、前往何处或请求规划 |
| `jev` | `TYPESAFE_API_KEY` | 技能选择 |
| `decision_api` | 兼容 System One 的 `GOD_DECISION_API_URL`、`GOD_DECISION_API_KEY`、`GOD_DECISION_MODEL` | 技能选择 |
| `openai_decisions` | 官方接口用 `OPENAI_API_KEY`，兼容接口用 `GOD_OPENAI_DECISIONS_URL` 和 `GOD_OPENAI_DECISIONS_API_KEY` | 技能选择 |

在像素小镇中，Kev 可以独立运行居民行动和全选择题问卷。配置 `"planner":"openai_compat"` 后，居民收到干预时可以请求已配置的大模型帮助规划。参见[部署与五轮实验](deploy/kev/README.md)。

只做决策的后端从已挂载且没有必填参数的技能里选。可以通过 `ask_backend` 或本机的 `GOD_AGENT_ASK_BACKEND` 单独指定问答后端。GOD 执行技能，并在运行记录中保存 `decision_backend` 和是否触发后备选择。

把服务地址、密钥和命令参数留在本机 `.env`。例如 `{"type":"command","profile":"local-agent"}` 会从本机的 `GOD_AGENT_COMMANDS` 选择命令。受信任的包装脚本从 stdin 读提示词，从 stdout 输出含 `selected_skill_id` 和 `args` 的 JSON，或输出 Ask 的纯文本答案。只需选择和问答时，在包装脚本中禁用工具。

本机已安装并登录 Claude Code 或 Cursor CLI 时，可将下面一行加入本地 `.env`。在实验的 `agent_backend` 中填 `{"type":"command","profile":"claude"}`，使用 Cursor 时改成 `"profile":"cursor"`。每次选技能或 Ask 都启动一个新进程。Cursor 的 `--trust` 针对 GOD 为这次调用创建的空临时目录。

```dotenv
GOD_AGENT_COMMANDS='{"claude":["claude","-p","--tools=","--disable-slash-commands","--no-session-persistence","--output-format","text"],"cursor":["cursor-agent","-p","--trust","--mode","ask","--sandbox","enabled","--output-format","text"]}'
```

更改后端设置后，运行 `./scripts/god.sh restart`。

## 6. 重启或重新开跑

如果只是想干净重启进程，但保留当前 run：

```bash
./scripts/god.sh restart
```

如果 UI 里还显示旧的 replay 数据，或你想开一个全新的 live session：

```bash
./scripts/god.sh new-run
```

`new-run` 会先打印当前实验的 run 目录，停止服务，只清掉当前实验的 replay/run 状态，并开一个干净的 live session。

## 7. 日常命令

```bash
./scripts/god.sh start     # 可重复执行；已运行的服务会被复用
./scripts/god.sh setup     # 只安装/检查依赖
./scripts/god.sh configure # 切换内置实验，或创建自定义实验
./scripts/god.sh restart   # 先干净停止，再重新启动
./scripts/god.sh new-run   # 清空当前实验 run，并开一个新 session
./scripts/god.sh status    # 查看 URL、端口和模型状态
./scripts/god.sh stop      # 停止所有服务
./scripts/god.sh tail      # 跟随日志
./scripts/god.sh open      # 在浏览器里打开前端页面
```

Windows 下把 `./scripts/god.sh` 替换成 `.\scripts\god.cmd` 即可。
