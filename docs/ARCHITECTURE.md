# Boji Bot 架构与数据流

[项目首页](../README.md) · [模型接入](MODELS.md) · [部署指南](DEPLOY.md) · [科研示例](RESEARCH.md) · [验证记录](VALIDATION.md)

以一个常见问题为例。网页里「训练调度」已经回了消息，后台任务仍在跑，GPU 面板却没有对应进程。判断这三件事需要分别查看会话记录、任务回执和训练机采样。下面从一个实例的启动过程讲起。

## 进程和数据边界

```mermaid
flowchart TB
  Browser["浏览器 · 桌面或手机"] -->|HTTP / HTTPS| Web
  iOS["iPhone 客户端"] --> Web
  subgraph Server["Boji Bot 部署机"]
    Web["Web 服务 · 登录 / 消息 / 文件"]
    Chat["会话运行时"]
    Groups["群聊与协作"]
    Tasks["后台任务服务"]
    Store[("SQLite · anymodel.db")]
    Agent["Agent 宿主 · DSH / Codex"]
    Gateway["Magpie 网关"]
    CLI["账号 CLI"]
    Push["通知队列"]
    GPU["可选 GPU 监视器"]
    Web --> Chat
    Web --> Groups
    Web --> GPU
    Groups --> Chat
    Groups --> Tasks
    Chat --> Store
    Tasks --> Store
    Groups --> Store
    Chat --> Agent
    Tasks --> Agent
    Chat --> Gateway
    Chat --> CLI
    Store --> Push
  end
  Agent --> Work["本机工作区 / 连接器 / SSH"]
  Gateway --> Provider["已选择的模型 API"]
  CLI --> Account["账号模型服务"]
  GPU -->|SSH 只读采样| Host["Linux · nvidia-smi 与 /proc"]
  Push --> Notice["Web Push / APNs"]
```

- **启动器** [deploy/start-bot.mjs](../deploy/start-bot.mjs) 创建数据目录与访问令牌，绑定回环地址。默认以纯对话模式启动，使用工具时设置 `AMB_AGENT=dsh`。
- **宿主** [src/main.ts](../src/main.ts) 读取 [配置](../src/config.ts)，建立 [App](../src/app.ts)。同一数据目录由一个宿主持锁。启动时初始化网关与账号、出站队列和已配置渠道，再启动网页服务。执行引擎可用时，恢复协作和后台调度。
- **浏览器** [ui/main.js](../ui/main.js) 是网页入口。[工作台外壳](../ui/components/workspace-shell.js) 管理多标签页面。网页通过 [HTTP 路由](../src/web/server.ts) 读取状态，流式回复由 [SSE](../src/web/sse-reply.ts) 输出。刷新页面后可以从服务重新读取已保存的消息。
- **存储** [src/store/db.ts](../src/store/db.ts) 管理主数据库。工作区文件、网关配置、语音资源和推送订阅另有存放位置。迁移时先停止写入，再备份完整数据目录和额外挂载的工作区。[数据清单](privacy.md)

## 一条消息如何得到回复

```mermaid
sequenceDiagram
  participant U as 浏览器
  participant W as Web 服务
  participant R as 会话运行时
  participant M as 模型或执行引擎
  participant D as 数据库
  U->>W: 上传附件并提交消息
  W->>W: 验证登录、目标会话与输入
  W->>R: 文本、附件引用、模型选择
  R->>D: 保存消息并读取上下文
  R->>M: 选定模型和本轮参数
  loop 生成期间
    M-->>R: 回复增量或工具进度
    R-->>W: 会话事件
    W-->>U: 更新当前回复
  end
  R->>D: 保存回复与文件引用
  W-->>U: 完成状态
  opt 已订阅提醒
    D-->>W: 核对已保存的消息
    W-->>U: 经推送服务发送提醒
  end
```

上图以普通单聊为例，省略渠道协议和重试。输入文件先经过 [上传管理](../src/web/uploads.ts)。[会话运行时](../src/core/runtime.ts) 根据 Bot、会话和本轮选择准备上下文。群聊还要解析接收者和各成员各自的模型设置。

| 入口 | 实际负责的工作 | 调试位置 |
| --- | --- | --- |
| 兼容 API | 读取模型目录，转发 Chat Completions 或 Responses 请求 | [自定义服务](../src/custom-providers.ts) · [Magpie 进程管理](../src/magpie/supervisor.ts) |
| 账号 CLI | 发现可执行程序、读取登录状态和模型列表、转发文字对话 | [Antigravity 与统一路由](../src/llm/antigravity.ts) · [Grok Build](../src/llm/grok-build.ts) |
| 工作区执行 | 管理工具会话、文件和命令，按当前绑定选择目标 | [Agent 宿主](../src/agent/host.ts) · [Codex 适配器](../src/agent/codex.ts) |
| 审批与问题 | 按 Bot 的预设处理操作审批，保存需要用户作答的问题 | [预设定义](../src/agent/settings.ts) · [审批中心](../src/agent/approvals.ts) |

账号模型在当前集成中承担文字对话。需要执行命令时，给工具型成员指定工作区并验证可用的运行时。Fast 和 Persistent 由具体模型与执行引擎决定，任务的持久化和唤醒由任务服务负责。[配置与排查](MODELS.md)

## 群聊的两种路径

### 提及、提问和交接

[群聊路由](../src/web/group-service.ts) 接收消息并读取群成员和回复模式。[OrcaRoom](../src/core/orca-group.ts) 为当前操作构造房间视图，由引擎解析接收者、上下文和成员间交接。[GroupChats](../src/core/groups.ts) 检查群组修改、成员变化与停止请求，再把投递记录写入 [SQLite 投递队列](../src/store/group-deliveries.ts)。

网页携带请求标识时，服务端可按群和标识查找已接收的请求。成员的后台提问还关联来源任务。出现「已读」时，可以顺着来源消息找到接收者。验收外部作业仍应查作业 ID、训练日志和回执文件。

### 有前置依赖的协作任务

```mermaid
flowchart LR
  Plan["固定实验参数"] --> Train["训练与评估"]
  Plan --> Audit["复核评估脚本"]
  Train --> Review["对照指标与日志"]
  Audit --> Review
  Review --> Result["交付结果或记录阻塞原因"]
```

1. 群设置打开自动协作，发送时在「协作任务」里指定成员、职责和前置依赖。[协议校验](../src/core/collaboration-protocol.ts) 检查成员与分工。[协作服务](../src/core/group-collaboration.ts) 拒绝同一群并发创建第二个活动协作任务，并记录各成员的设备、工作区及权限绑定。
2. [Orca 协调器适配](../src/core/orca-coordinator.ts) 为每个任务建立独立的内存调度视图。显式依赖按提交的节点建立有向无环图。旧版角色式任务按计划、执行、复盘等阶段恢复。没有相互依赖的节点可在并发额度内同时推进。
3. 调度器把就绪节点交给指定 Bot。宿主通过 [后台任务服务](../src/tasks/service.ts) 执行，按 [文件交接规则](../src/web/group-artifacts.ts) 准备输入、收集输出，并保存步骤和回执。
4. 宿主重启后从 [协作记录](../src/store/collaboration.ts) 重建调度视图。重放时核对任务 ID、成员、阶段和轮次。依赖失败时，仍可执行的独立分支先收尾。设备、成员或权限发生变化时，先核对原绑定及阻塞原因。

## 长期任务与恢复

| 看到的状态 | 说明 | 进一步核对 |
| --- | --- | --- |
| 群聊进行中 | 前台有成员正在处理消息 | 当前成员、最新操作和未答问题 |
| 后台任务执行中 | 任务服务记录了活动工作 | 最近回执、下一次唤醒、暂停与预算 |
| 远程作业未核验 | 现有证据不足以确认远端运行状态 | 调度器作业号、主机、日志和采样时间 |
| 需要你 | 等待操作批准或具体问题的回答 | 查看请求对象和原任务，按提示处理 |

[群后台绑定](../src/tasks/group-background.ts) 记录目标来源、目标修订、协调任务和观察的成员任务。[群工作摘要](../src/tasks/group-work.ts) 为界面汇总状态。启动恢复时，任务服务会检查中断记录、待投递结果和待回答问题，并根据会话是否已接收输入决定重投内容。原设备掉线时先等设备恢复。外部训练可能独立存活，重试前先查旧作业。

[科研验收](../src/tasks/research.ts) 从有明确数值门槛的目标提取指标，对照回执文本和候选 JSON / CSV 文件。它记录文件摘要与数值范围。报告「已完成」但缺少充分结果时，协调器可要求再次核验。可直接使用 [逐种子结果示例](RESEARCH.md) 检查指标名称、单位和上下限。

## 设备、听写和通知

| 功能 | 数据路径 | 代码入口 |
| --- | --- | --- |
| GPU | 监视器经 SSH 调用 Python 采样，校验快照，保留最近 120 次趋势采样。可选磁盘快照提供给任务规划 | [采样器](../src/web/gpu-sampler.ts) · [监视器](../src/web/gpu-monitor.ts) · [面板](../ui/components/gpu-dashboard.js) |
| 进程归属 | 进程继承 Bot 标记后，可在同账号的采样中匹配成员。SSH 转发或队列清理环境变量会影响匹配 | [标记生成](../src/agent/gpu-tag.ts) · [配置](DEPLOY.md#gpu) |
| 语音 | 麦克风输入在浏览器内经 Worker 和 SenseVoiceSmall 转成文字，草稿逻辑合并听写和手工编辑 | [听写入口](../ui/components/voice-input.js) · [识别器](../ui/voice/v2/recognizer.js) · [草稿合并](../ui/lib/voice-draft.js) |
| 网页通知 | 保存回复后核对消息和会话，按设备排队，使用去重标识发送通知 | [发送队列](../src/notifications/web-completion.ts) · [群聊提醒](../src/notifications/group-push.ts) |
| iOS | iPhone 应用和服务端共享站点配置，原生通知单独连接 APNs | [服务端](../src/mobile/apns.ts) · [客户端配置](../ios/README.md) |
| 办公室 | 成员活动驱动工位与场景，休闲动作由网页渲染 | [工作台](../ui/screens/office.js) · [场景](../ui/components/office-scene.js) · [球类动作](../ui/lib/office-rally.js) |

## 版本与更新

- **源码版本** 由当前 Git 提交和 [Magpie 子模块](../.gitmodules) 固定。更新时同步子模块、按锁文件安装并重建。源码启动器读取 `ui/`，容器使用 [构建脚本](../scripts/build-web.mjs) 生成的带哈希资源。
- **群聊引擎** 在 [release.json](../vendor/orca-groups/release.json) 记录来源提交、文件清单与 SHA-256。本次固定为 `v1.4.310`。加载时同时校验版本头和文件摘要，更新时应成对替换引擎和清单。
- **网页适配参考** 在 [orca-release.ts](../src/web/orca-release.ts) 中单独记录，本次为 `v1.4.320`。检查上游版本用于提示更新。启用运行时更新需要相应的更新服务。普通自托管实例按 [源码升级流程](../README.md#更新与验证) 更新，保留原启动参数与匹配的数据备份。
