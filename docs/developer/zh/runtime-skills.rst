Runtime Skills
==============

AgentSociety 负责执行技能。居民可使用 JiuwenSwarm、Codex 或 OpenAI 兼容 API。

Runtime bridge
--------------

首次用到九问时，GOD 自动校验并缓存固定版本的运行包。默认实例名为 ``god-town``，工作区和本地记忆独立于代码缓存。设置 ``RUNTIME_ROOT`` 可复用兼容的本地源码目录。

相关默认值：

- Agent WebSocket: ``RUNTIME_AGENT_PORT=19092``
- Runtime web: ``RUNTIME_WEB_PORT=20000``
- Runtime gateway: ``RUNTIME_GATEWAY_PORT=20001``
- 九问开发界面（可选）：``RUNTIME_UI_PORT=6173``。默认的 ``app`` 模式只启动上面三项服务。在 ``.env`` 中设置 ``RUNTIME_MODE=dev`` 并重启后，才会安装和启动该界面。

Skill 包
--------

自定义 agent skills 通过 ``/api/v1/agent-skills`` 下的后端路由管理。Setup 和 Agent Studio 会让 skill runtime metadata 与实验配置同步，因此生成、导入和应用之后，agent 使用同一条 runtime 路径。

查看位置
--------

- ``agentsociety/packages/agentsociety2/agentsociety2/backend/routers/agent_skills.py``
- ``agentsociety/packages/agentsociety2/agentsociety2/backend/routers/god_setup.py``
- ``agentsociety/packages/agentsociety2/agentsociety2/backend/routers/experiment_configs.py``
- ``scripts/god_runtime.py``
- ``scripts/jiuwen-runtime.sha256``
