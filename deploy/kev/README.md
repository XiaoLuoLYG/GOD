# 用 Kev-0.8B 驱动 GOD 居民

## 启动推理服务

在选定的 Linux CPU 主机的 GOD 项目根目录运行以下命令。Docker 会在该主机安装 CPU 版依赖并下载 0.8B 基座与决策权重。多个居民可复用一个进程。权重保存在 Docker 命名卷中，重启服务可复用。

```sh
docker compose -f deploy/kev/compose.yaml up --build -d
docker compose -f deploy/kev/compose.yaml logs -f
```

默认监听主机的回环地址。以下请求可以核实实际加载的检查点、推理设备和精度。服务固定加载 `jaredpalmer/kev-0.8b@v1.0`。请求中的 `kev-latest` 是这个服务的协议别名。[Kev 上游实现](https://github.com/jaredpalmer/kev)

```sh
curl -fsS http://127.0.0.1:8009/v1/models
```

GOD 和 Kev 部署在同一主机时使用默认地址即可。跨主机时，可将上面的回环服务接入现有的 HTTPS 反向代理，将 `GOD_KEV_URL` 设为完整的 `https://服务地址/v1/systemone`。启动 Compose 和 GOD 时设置相同的 `GOD_KEV_KEY` 即启用 Bearer 鉴权。也可以通过 `KEV_BIND` 和 `KEV_PORT` 选择服务监听的网卡和端口。

## 跑一次读书会

从 GOD 项目根目录进入 `agentsociety`。这四个虚构居民的日常行动只需要 Kev。示例会运行五轮，每轮一分钟。

```sh
cd agentsociety
scene=quick_experiments/hypothesis_kev_reading_club/experiment_1
uv run python -m agentsociety2.society.cli \
  --config "$scene/init/init_config.json" --steps "$scene/init/steps.yaml" --run-dir "$scene/run"
uv run python "$scene/report.py" "$scene/run"
```

组织者阿宁在咖啡馆向管理员小周确认三点读书会的地点。只有小周事先掌握正式答复。阿宁可以把收到的原话告诉报名者小林，小林可以决定等待或出发。公园值班的小陈有自己的安排。候选行动包含等待、符合本轮条件的消息、可到达的地点和已挂载的技能；模型可以做出与角色目标不符的选择。报告逐轮列出居民的选择、实际送达的消息和已发起的移动。加上 `--recheck-planner` 会在已记录的 20 个相同状态上额外询问 Kev，允许它选择“重新规划”，统计有多少步会请求大模型。这项对照只记录选择，不实际调用规划器。

## 每人独立决策

有可执行动作时，Kev 在一次推理里同时判断“现在是否需要行动”和“如果行动，做哪一件”。前一个问题选择等待时，居民继续当前活动。每个居民有自己的后端实例、最近六步行动和送达记录，并随模拟存档恢复。实验配置决定共用的后端。单个角色可以在 `kwargs.brain` 设置 `{"type":"kev","server":"organizer"}`，通过 `GOD_KEV_ORGANIZER_URL` 和可选的 `GOD_KEV_ORGANIZER_KEY` 连接单独部署的角色模型。

角色档案中的 `commitments` 定义一次性沟通约定。`to` 指定收件人，`after_message_from` 可以要求先收到某人的消息。`message` 指定要说的内容，省略时转述实际收到的原话。只有收件人在场并且环境确认送达，约定才会标记完成。

小林的 `travel_notice_from: 1` 表示他答应等组织者的私信再出发。系统用这条私信和公开地图匹配地名。Kev 决定出发或继续等候，行进中的同一目的地不会重复派发。没有这项出行约定的居民可以照常选择地图上的其他地点。

加入 `"planner":"openai_compat"` 后，Kev 可以选择“重新规划”。规划器使用 GOD 已配置的大模型和该角色已挂载的技能。工具日志把每次 Kev 请求、大模型请求（含纠正无效技能的重试）以及失败分别记录。示例报告衡量居民行动决策，大模型生成实验以及用户单独发起的 Ask 有各自的运行路径。
