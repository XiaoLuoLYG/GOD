Live 和 Replay API
==================

GOD 浏览器 UI 使用几组后端 API。

Live experiment 控制
--------------------

基础 prefix：

.. code-block:: text

   /api/v1/live-experiments/{hypothesis_id}/{experiment_id}

重要动作：

.. list-table::
   :header-rows: 1

   * - 方法
     - 路径
     - 用途
   * - ``POST``
     - ``/sessions``
     - 启动或附着 live experiment。
   * - ``GET``
     - ``/status``
     - 读取 live 状态。
   * - ``POST``
     - ``/run-step``
     - 推进一步。
   * - ``POST``
     - ``/intervene``
     - 请求环境执行操作，或向居民投递指令。
   * - ``POST``
     - ``/ask``
     - 向目标、群组或全镇提问。
   * - ``POST``
     - ``/auto``
     - 切换自动运行。
   * - ``POST``
     - ``/pause``
     - 暂停自动运行。
   * - ``POST``
     - ``/stop``
     - 停止 live 执行。

选择干预方式并核对执行记录
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

在查询参数 ``workspace_path`` 中传入工作区根目录。会话处于 ``waiting`` 状态时，
向 ``POST /intervene`` 发送以下请求体，可以把指令加入 1 号居民的队列。

.. code-block:: json

   {
     "instruction": "Move to library.",
     "target": {"type": "agent", "agent_id": 1},
     "execution_mode": "agent_mediated"
   }

发送前，请先检查 ``/openapi.json`` 的 ``InterveneRequest`` 是否包含 ``execution_mode``。
旧版服务可能忽略这个字段，直接让环境发起移动。

- ``agent_mediated`` 要求选中的所有居民都支持 ``queue_intervention``。
  每位居民的队列都会收到完整指令，供下一步处理。
- ``direct_environment`` 要求系统能从指令中识别移动目的地，且环境提供 ``move_agent``。
  系统直接为每位选中的居民调用环境移动接口，包括使用独立会话的居民。
- 默认的 ``auto`` 沿用原有规则，同一条指令可能让部分居民直接移动，给其他居民排队。
  ``society`` 目标仅支持 ``auto``。要明确选中所有居民，请用 ``all_agents``。

干预完成后，``target.requested_mode`` 记录请求的方式，``target.receipts`` 逐次记录
实际的 ``execution_mode``、``operation``、``outcome`` 和适用时的 ``agent_id``。
移动接口根据环境答复记录 ``accepted``、``rejected`` 或 ``unknown``。入队记录
``queued``，其他调用（包括转交 ``society``）记录 ``returned``。
是否采取行动或到达目的地，需要查看后续回放。仅凭这些记录无法判断居民是否自主决定遵从指令。

SQLite 将同一份记录保存在 ``core_operator_command.target_json``。
Markdown 文件和导出的 ``commands.json`` 通过 ``target`` 保留这些信息。
旧回放缺少执行记录时，按未知处理。

Replay 数据
-----------

基础 prefix：

.. code-block:: text

   /api/v1/replay/{hypothesis_id}/{experiment_id}

常见读取：

- ``/info``
- ``/datasets``
- ``/map``
- ``/map/tiled``
- ``/map/assets/{tileset_index}``
- ``/map/preview``
- ``/map/characters/{character_name}``
- ``/map/location-assets/{location_id}``
- ``/timeline``

Setup 和配置
------------

- ``/api/v1/god/setup/*`` 管理 setup wizard 的模型配置、草稿生成、Agent Studio 生成、发布和 start-request。
- ``/api/v1/experiment-configs/*`` 管理实验配置读写和 agent import/apply。
- ``/api/v1/god/map-studio/*`` 管理地图草稿生成、上传、校验和发布。
