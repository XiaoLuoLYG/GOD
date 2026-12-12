安装
====

前置条件
--------

GOD 当前需要：

- macOS/Linux：Python 3.11 或更新版本、Node.js 和 ``npm``、``uv``，以及 ``screen``。
- Windows：PowerShell 5.1+ 和 ``winget``。PowerShell 入口会自动补齐缺失的 Git、Node.js LTS/npm 与 ``uv``；Python 运行时由 ``uv`` 管理。

macOS:

.. code-block:: bash

   brew install python node uv screen

克隆仓库
--------

.. code-block:: bash

   git clone --depth 1 https://github.com/XiaoLuoLYG/GOD.git
   cd GOD

仓库包含 AgentSociety。选定的实验需要九问时，启动器才会下载 JiuwenSwarm。

通过 start 安装
---------------

推荐的安装路径就是启动路径：

.. code-block:: bash

   ./scripts/god.sh start

Windows PowerShell 使用：

.. code-block:: powershell

   .\scripts\god.cmd start

首次运行时，脚本会从 ``.env.example`` 创建 ``.env``，安装前后端依赖并打开配置向导。

第一次运行需要九问的实验时，启动器会下载指定版本的运行包，核验 SHA-256 后将依赖安装在 ``.god/jiuwen-*`` 下。
如果已有兼容的源码目录，可以在启动前设置 ``RUNTIME_ROOT``。仅使用 OpenAI 兼容接口或 Codex 的实验会跳过下载。

只安装依赖
----------

执行以下命令可单独安装控制台、后端和当前实验需要的运行时。未选实验时只安装控制台和后端。

.. code-block:: bash

   ./scripts/god.sh setup

如果依赖已经准备好，启动时想跳过依赖检查：

.. code-block:: bash

   GOD_SKIP_SETUP=1 ./scripts/god.sh start

按需安装研究工具
----------------

默认安装即可运行两个内置实验。启动器会跳过笔记本、文档工具、模型训练和统计报告依赖。

需要报告与绘图功能时，在 ``agentsociety/`` 目录执行第一条命令。
训练或加载推荐模型时执行第二条，安装 PyTorch 等依赖。普通规则推荐可直接使用。

.. code-block:: bash

   uv sync --locked --no-dev --inexact --package agentsociety2 --extra analysis
   uv sync --locked --no-dev --inexact --package agentsociety2 --extra recommendation

以上命令会保留已经安装的扩展。单独执行精确同步时需要同时指定想保留的扩展。
开发测试可使用 ``uv run --locked pytest -q packages/agentsociety2/tests``。

本地文件边界
------------

不要提交本地运行状态：

- ``.env``
- ``.god/``
- ``.live/``
- ``agentsociety/quick_experiments/**/run*/``
- 生成的 ``Generated_Agent_*.png`` sprite
- ``agentsociety/custom/generated_maps/`` 下的生成地图
