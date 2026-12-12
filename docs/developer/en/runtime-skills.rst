Runtime Skills
==============

AgentSociety executes skills. Residents can use JiuwenSwarm, Codex or an OpenAI-compatible API.

Runtime bridge
--------------

For JiuwenSwarm residents, GOD verifies and caches the pinned runtime in this checkout. The default instance is ``god-town``. Its workspace and local memory live outside the code cache. Set ``RUNTIME_ROOT`` to use a compatible source tree.

Relevant defaults:

- Agent WebSocket: ``RUNTIME_AGENT_PORT=19092``
- Runtime web: ``RUNTIME_WEB_PORT=20000``
- Runtime gateway: ``RUNTIME_GATEWAY_PORT=20001``
- Optional JiuwenSwarm UI: ``RUNTIME_UI_PORT=6173``. Set ``RUNTIME_MODE=dev`` in ``.env`` and restart to install and start it. The default ``app`` mode starts only the services above.

Skill packages
--------------

Custom agent skills are managed through backend routes under ``/api/v1/agent-skills``. Setup and Agent Studio keep skill runtime metadata synchronized with experiment config so agents use the same runtime path after generation, import, and apply flows.

Where to inspect
----------------

- ``agentsociety/packages/agentsociety2/agentsociety2/backend/routers/agent_skills.py``
- ``agentsociety/packages/agentsociety2/agentsociety2/backend/routers/god_setup.py``
- ``agentsociety/packages/agentsociety2/agentsociety2/backend/routers/experiment_configs.py``
- ``scripts/god_runtime.py``
- ``scripts/jiuwen-runtime.sha256``
