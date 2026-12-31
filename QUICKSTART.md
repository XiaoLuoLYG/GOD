# GOD Quick Start

The shortest path from a clean machine to the setup wizard and then a live GOD control room.

> Chinese version: [QUICKSTART.zh-CN.md](QUICKSTART.zh-CN.md)

---

## Try four residents without a model key

[**Who would come at a different time?**](https://xiaoluolyg.github.io/GOD/replays/kev/meet.html?lang=en) Move two time slots and compare three volunteers' choices. Save the 11 KB page to keep experimenting offline. To [use your own event and profiles](https://colab.research.google.com/github/XiaoLuoLYG/GOD/blob/main/deploy/kev/compare.ipynb), sign in to Colab.

[**Try the Kev reading club**](https://xiaoluolyg.github.io/GOD/replays/kev/?lang=en). Write a notice to see Lin’s estimated decision in your browser. No sign-in. Save the 10 KB offline page or explore eight recorded Kev-0.8B runs with actual deliveries and trips. For a new five-round simulation, [open Colab](https://colab.research.google.com/github/XiaoLuoLYG/GOD/blob/main/deploy/kev/club.ipynb), sign in and press ▶. Model weights stay on the cloud CPU runtime. You can also [self-host on Linux](deploy/kev/README.md). From a checkout, preview with `python3 scripts/preview.py --kev`.

## Watch a recording first

Open [GOD Town](https://xiaoluolyg.github.io/GOD/replays/god-town/) or [the campus experiment](https://xiaoluolyg.github.io/GOD/replays/pku-public-situation/) without an account or API key. With a checkout, run `python3 scripts/preview.py` (`py scripts/preview.py` on Windows) in the repository root. Offline playback needs only Python 3.9+. Press Ctrl+C to stop.

To question residents or change what happens next, follow the live setup below.

## 1. Prerequisites

You will need:

- macOS/Linux: Python 3.11+, Node.js & `npm`, [`uv`](https://docs.astral.sh/uv/), `screen`, `lsof`, and `curl`
- Windows: PowerShell 5.1+ and `winget`; the startup script installs missing Git, Node.js LTS/npm, and `uv`

macOS:

```bash
brew install python node uv screen
```

If `git clone` is not available on Windows yet, install Git first with `winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements` or download the repository ZIP.

## 2. Clone

```bash
git clone --depth 1 https://github.com/XiaoLuoLYG/GOD.git
cd GOD
```

## 3. Start

macOS/Linux:

```bash
./scripts/god.sh start
```

Windows PowerShell:

```powershell
.\scripts\god.cmd start
```

`start` reuses services started from this checkout. If another application is already using a port, GOD prints the port and the setting to change in `.env` before retrying.

If you are updating a running JiuwenClaw-based installation, run `stop` before updating your checkout. The first launch on JiuwenSwarm reuses your existing named runtime workspace and copies its agent data into the new layout.

On first run, GOD will:

1. Create `.env` from `.env.example`.
2. Install Python + Node dependencies.
3. Start the setup backend/control room.
4. Open the browser setup wizard at `/setup`.
5. Wait for you to save model settings and choose an experiment.
6. Bring up the full stack for that current experiment, create a live session, run the first step, and open the control room.

<p align="center">
  <img src="docs/assets/screenshots/02-setup-wizard-en.png" alt="GOD setup wizard" width="100%" />
</p>


Both built-ins work with the default install. For statistical reports or training a feed recommender, see [optional research dependencies](docs/developer/en/installation.rst#optional-research-dependencies).

On the **Model** page, choose a resident runtime and enter the settings below. Choose **OpenAI-compatible API** to skip the JiuwenSwarm download. **Test Connection** sends a short message that may incur a charge. With Codex, it also tests a temporary Codex conversation. If the test fails, check the key, endpoint and model name, then retry. Saving after a failed test requires explicit confirmation.

Click **Save and Choose Experiment** or **Use Saved Settings**. Choose the town or campus directly on desktop. On narrow screens, open **Browse Built-Ins** first.

- **Start Now** uses the saved roster size shown on the button. The first step runs automatically. More residents can mean more model requests.
- **Customize a New Experiment** uses the selected map. For a small trial, set **Agent count** to 1 on the next page. Generate and review the draft, then select **Save and Launch**. This creates a separate experiment.

GOD opens the control room when the first live frame is ready. Run `start` again to pick up where you left off. If you reopen Setup, select **Resume** next to the experiment name.

Download an ExperimentPack from [GitHub Releases](https://github.com/XiaoLuoLYG/GOD/releases/tag/public-site-packs) or [AtomGit Releases](https://atomgit.com/yigeluo/GOD/releases), then choose **Import Experiment Zip** on the same page.

| Variable | Example |
| --- | --- |
| `GOD_LLM_API_KEY` | `sk-...` |
| `GOD_LLM_API_BASE` | `https://api.openai.com/v1` |
| `GOD_LLM_MODEL` | `gpt-5.4` |

The endpoint must support OpenAI-compatible chat completions for the selected model. The key is saved in your local `.env` and sent to the configured model provider. Experiment selection is saved in `.god/current_experiment.json`. To explore without a model account, open the [public GOD Town replay](https://xiaoluolyg.github.io/GOD/replays/god-town/).

Map Studio and Role Studio use a separate `IMAGE_GEN_API_KEY` for images. If you previously saved `gpt-image-1.5` for OpenAI, open **Map Studio → Image model config**, select **Use gpt-image-2.6-flare** next to the previous model, then click **Save config**. Custom endpoints can keep their own model IDs.

To switch built-in experiments, run the following command from the repository root (on Windows, use `.\scripts\god.cmd configure`). This stops the current session and reopens Setup. Keep the terminal open.

```bash
./scripts/god.sh configure
```

## 4. Open the control room

When startup finishes, the script opens the control room for the current experiment and prints a URL like:

```text
http://127.0.0.1:5174/pixel-replay/god_town/1
```

If the browser did not open automatically, open that URL. You should see the pixel town, the resident roster, step controls, and the live console.

## 5. Verify

```bash
./scripts/god.sh status
```

The backend and control room should be `up`. JiuwenSwarm services start when a resident uses JiuwenSwarm for skill selection or Ask.

### Choose an agent backend

Run `./scripts/god.sh configure` (`.\scripts\god.cmd configure` on Windows) to change the **Default resident runtime**.

| Wizard choice | What you need |
| --- | --- |
| **JiuwenSwarm** | Enter your model settings. GOD downloads and verifies JiuwenSwarm v0.2.10 on first use and reuses it on restart. Each time the runtime starts it sends a short request to your model, which may incur a charge. |
| **OpenAI-compatible API** | A model endpoint, key, and model name. Use a hosted or already-running local service. |
| **Codex** | A recent Codex CLI and a local Codex sign-in. Run `codex login` if the wizard asks. Keep the GOD model settings for drafts and global summaries. [Install Codex CLI](https://learn.chatgpt.com/docs/codex/cli) |

Only experiments that use JiuwenSwarm need the runtime download (about 43 MiB plus dependencies). GOD tries GitHub and then AtomGit, checks SHA-256 and caches it under `.god/jiuwen-*` in this checkout. If interrupted, run `start` again. To use an existing compatible source installation, set `RUNTIME_ROOT` to its absolute path before launching. Run `stop` before upgrading an existing checkout.

JiuwenSwarm runs in `app` mode by default. The GOD control room includes everything needed to run the experiment. To use the separate JiuwenSwarm development UI on port 6173, set `RUNTIME_MODE=dev` in `.env` and run `restart`. This installs its additional frontend dependencies. Remove the setting and restart to return to the default.

When Codex is missing or signed out, the wizard shows installation or sign-in steps. You can pick either of the other runtime options and continue. Click **Save and Resume Current Experiment** to apply a new default to the current run.

Each resident has a Codex conversation for its incoming messages, observations, interventions, and targeted Ask questions. Codex stores the conversation history. GOD stores world state, skill memory, and replay, and sends skill outcomes back on the next turn. The `restart` command resumes the current run's conversations. The `new-run` command starts fresh conversations. A resident with memory disabled in the experiment uses a temporary conversation for each turn.

Set `agent_backend` in an experiment's `init/init_config.json` to override the wizard's default. A resident can override the experiment with `kwargs.brain`. Existing `JiuwenClawAgent` records support both settings.

```json
{
  "agent_backend": {"type": "kev"}
}
```

| Backend | Local settings | Capabilities |
| --- | --- | --- |
| `jiuwenclaw` | Standard GOD model settings | Skill selection and Ask |
| `codex` | Local Codex sign-in | A separate resident conversation for world messages, interventions, and targeted Ask |
| `openai_compat` | `GOD_LLM_API_BASE`, `GOD_LLM_API_KEY`, `GOD_LLM_MODEL` | Skill selection and Ask |
| `command` | `GOD_AGENT_COMMANDS`, a JSON object mapping profile names to argument arrays | Skill selection and Ask |
| `kev` | `GOD_KEV_URL` and optional `GOD_KEV_KEY` | Each resident decides whether to wait, contact someone, move or request planning from its own observations and receipts |
| `jev` | `TYPESAFE_API_KEY` | Skill selection |
| `decision_api` | `GOD_DECISION_API_URL`, `GOD_DECISION_API_KEY`, `GOD_DECISION_MODEL` for a System One-compatible endpoint | Skill selection |
| `openai_decisions` | `OPENAI_API_KEY` for the OpenAI Decisions endpoint, or `GOD_OPENAI_DECISIONS_URL` and `GOD_OPENAI_DECISIONS_API_KEY` for a compatible endpoint | Skill selection |

In a Pixel Town experiment, Kev can run resident turns and choice-only questionnaires without a general model key. An optional `"planner":"openai_compat"` makes the configured large model available for pending interventions. See [how to host Kev and run the five turns](deploy/kev/README.md).

The choice-only backends receive mounted skills that have no required arguments. Pair them with an Ask backend using `ask_backend` or the local default `GOD_AGENT_ASK_BACKEND`. GOD runs the selected skill and records `decision_backend` and any fallback in the run data.

Keep provider URLs, keys and command arguments in the local `.env`. A `command` backend such as `{"type":"command","profile":"local-agent"}` selects a profile from that machine's `GOD_AGENT_COMMANDS`. The trusted wrapper reads the prompt from stdin and writes a skill decision object with `selected_skill_id` and `args`, or a plain-text Ask answer, to stdout. Configure wrappers with tools disabled when they only need to select or answer.

For an installed, signed-in Claude Code or Cursor CLI, add the following line to the local `.env`. Set the experiment’s `agent_backend` to `{"type":"command","profile":"claude"}` or use `"profile":"cursor"`. Each choice and Ask starts a fresh process. Cursor’s trust flag applies to the empty temporary directory GOD creates for that call.

```dotenv
GOD_AGENT_COMMANDS='{"claude":["claude","-p","--tools=","--disable-slash-commands","--no-session-persistence","--output-format","text"],"cursor":["cursor-agent","-p","--trust","--mode","ask","--sandbox","enabled","--output-format","text"]}'
```

Run `./scripts/god.sh restart` after changing the backend settings.

## 6. Restart or run fresh

Use `restart` when you want a clean process restart without wiping the current run:

```bash
./scripts/god.sh restart
```

Use `new-run` when the UI shows old replay data or you want a fresh live session:

```bash
./scripts/god.sh new-run
```

`new-run` prints the current experiment run directory, stops services, wipes only that current run state, and starts a clean live session.

## 7. Day-to-day commands

```bash
./scripts/god.sh start     # idempotent; reuses running services
./scripts/god.sh setup     # install/check dependencies only
./scripts/god.sh configure # switch built-in experiments or create a custom one
./scripts/god.sh restart   # stop everything cleanly, then start again
./scripts/god.sh new-run   # wipe the current experiment run and start fresh
./scripts/god.sh status    # print URLs, ports, and model status
./scripts/god.sh stop      # stop everything
./scripts/god.sh tail      # follow logs
./scripts/god.sh open      # open the frontend pages in the browser
```

On Windows, replace `./scripts/god.sh` with `.\scripts\god.cmd`.
