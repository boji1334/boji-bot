# Boji Bot

**自托管的多智能体科研工作台。** 让一个 Bot 设计实验，一个 Bot 在远程工作区执行，另一个核对结果。打开同一个网页，就能看到谁在工作、哪张 GPU 在跑、结果文件在哪里。

**简体中文** · [English](README_en.md) · [快速开始](#快速开始) · [协作示例](docs/RESEARCH.md) · [模型接入](docs/MODELS.md) · [部署](docs/DEPLOY.md) · [验证记录](docs/VALIDATION.md)

<a href="docs/assets/screenshots/studio-light.webp"><img src="docs/assets/screenshots/studio-light.webp" width="100%" alt="一楼办公区，玻璃办公室、员工工位和右侧机器人名单"></a>

| 群聊中的任务交接 | 远程算力与进程归属 |
| :--- | :--- |
| <a href="docs/assets/screenshots/group-dark.webp"><img src="docs/assets/screenshots/group-dark.webp" width="100%" alt="视觉实验室群聊，四位成员分别给出计划、调度、统计和复核结果"></a> | <a href="docs/assets/screenshots/gpu-dark.webp"><img src="docs/assets/screenshots/gpu-dark.webp" width="100%" alt="四卡算力概览与按 Bot 标记的进程表"></a> |

点击任意截图可查看大图。全部 31 张截图来自本地运行的网页，使用虚构的「视觉实验室」、示例模型目录和模拟 GPU 采样。图中的数值仅用于演示界面。

## 快速开始

推荐安装 **Node.js 24**，另需 npm、Git 和 Go 1.26.8 或更高版本。基础聊天、DSH 执行引擎和设备连接器所需的最低 Node.js 版本分别为 22.13、22.19 和 24。首次安装需能访问 GitHub、npm 和 Go 模块源。先在同一终端用 `git --version`、`node -v`、`npm -v` 和 `go version` 确认工具可用。

在 PowerShell、macOS 或 Linux 终端逐行运行。下面的命令会同时拉取固定版本的 Magpie 网关源码，并在本机启动独立实例。接入远程模型 API 时，本机只需运行工作台和网关，无需 GPU。

```sh
git clone --depth 1 --recurse-submodules --shallow-submodules https://github.com/boji1334/boji-bot.git
cd boji-bot
npm ci --ignore-scripts
npm run build:magpie
npm run build
node deploy/start-bot.mjs
```

<details>
<summary>用了 GitHub 的 Download ZIP，或构建时提示缺少 vendor/magpie</summary>

**下载 ZIP** 时，GitHub 会把子模块留空。解压后进入含有 `package.json` 的 `boji-bot-master` 目录，在空的 `vendor/magpie` 位置补齐网关。

```sh
git clone --depth 1 --branch v0.1.1720 https://github.com/yetone/magpie.git vendor/magpie
git -C vendor/magpie rev-parse HEAD
```

第二条命令应输出 `e4ca47b0f246f76ecf16fef7eb9845026594c9ac`。Git 提示 `detached HEAD` 表示网关使用了指定标签。确认提交号后，从上面的 `npm ci --ignore-scripts` 继续。以后更新 ZIP 版时请解压到新目录，按新版说明准备依赖并沿用原数据目录。

**已用 Git 克隆** 但漏了子模块时，在项目根目录运行 `git submodule update --init --recursive --depth 1`，然后继续安装。

</details>

1. 保持服务运行，在另一终端读取本实例的登录令牌。macOS / Linux 使用 `cat ~/.local/share/boji-bot/ui-token`，PowerShell 使用 `Get-Content "$HOME/.local/share/boji-bot/ui-token"`。指定了 `AMB_DATA_DIR` 时读该目录中的 `ui-token`。
2. 打开 [本机工作台](http://127.0.0.1:3600/)，粘贴令牌登录。端口被占用时，以终端打印的地址为准。
3. 选择「使用自己的 API Key」。接入兼容接口时再点「填写自己的 URL 和 Key」，填入服务名称、API 基址和自己的密钥，选择接口类型。点「读取模型列表」，勾选聊天模型，点「完成」和「验证并保存」。
4. 选好默认模型，点「开始对话」。如果出现创建页，先给第一个 Bot 取名并创建。发送「只回复 OK」，检查回复和模型名称。后续可在 **设置 → 模型服务** 里管理模型。

启动器默认开启基础聊天（`AMB_AGENT=off`）。需要执行命令、操作文件或运行后台任务时，展开下方步骤。

<details>
<summary>启用工具执行与本地听写</summary>

在项目根目录按需执行。第一条安装 DSH，第二条下载并校验听写模型 SenseVoiceSmall，需要支持 bzip2 的 tar。

```sh
npm run prepare:dsh
npm run prepare:voice
```

用 Ctrl+C 停止原进程，按操作系统选择下面一组命令，在同一数据目录启用工具。仅使用听写时沿用上面的聊天启动命令。

**macOS / Linux**

```sh
AMB_AGENT=dsh node deploy/start-bot.mjs
```

**PowerShell**

```powershell
$env:AMB_AGENT = "dsh"
node deploy/start-bot.mjs
```

原生 Codex 还需设置 `AMB_AGENT_ENGINE=codex`。远程环境需要可用的连接器或 SSH 配置。详见 [执行引擎与权限](docs/MODELS.md) 和 [部署指南](docs/DEPLOY.md)。

</details>

## 让多个 Bot 合作完成一轮实验

假设你要研究提高输入分辨率能否改善小目标召回率。先建立「实验设计」「训练调度」「数据分析」「结果复核」四个 Bot，再将它们加入一个群。把任务写成能检查的步骤，依赖上一步结果的成员选择等待，独立任务可同时开始。

<a href="docs/assets/screenshots/group-light.webp"><img src="docs/assets/screenshots/group-light.webp" width="100%" alt="群聊中显示每个 Bot 的回复、模型、表格和活动时间线"></a>

| 成员 | 任务 | 交付与检查 |
| --- | --- | --- |
| 实验设计 | 固定数据划分、训练预算和三个随机种子 | 实验计划、配置版本、停止条件 |
| 训练调度 | 确认资源后按计划提交，重试前查重 | 作业号、首步日志、权重目录 |
| 数据分析 | 按相同随机种子配对，统计召回率和耗时 | 逐种子 CSV、缺失项 |
| 结果复核 | 独立对照日志和验收指标 | 达标情况、负结果与下一步 |

<a href="docs/assets/screenshots/handoff-light.webp"><img src="docs/assets/screenshots/handoff-light.webp" width="100%" alt="协作任务编辑器，为成员指定前置任务与交付物"></a>

<details>
<summary>群成员、默认回复对象和自动协作设置</summary>

<p align="center"><a href="docs/assets/screenshots/team-light.webp"><img src="docs/assets/screenshots/team-light.webp" width="52%" alt="群名称、成员列表与自动协作开关"></a></p>

</details>

看完整的 [科研协作示例](docs/RESEARCH.md)，包括可复制的任务描述、演示结果表、如何识别阻塞，以及恢复前如何判断旧作业是否仍在运行。

## 给每个成员选择模型

在群聊输入栏点 **群聊模型**，先选要调整的 Bot，再选服务和模型。单聊直接从当前会话的输入栏切换。头像、名称和模型标记能帮助你核对刚才修改的是谁。

| 第一步 · 选成员 | 第二步 · 选模型 |
| :--- | :--- |
| <a href="docs/assets/screenshots/members-light.webp"><img src="docs/assets/screenshots/members-light.webp" width="100%" alt="群聊模型菜单先列出成员与当前模型"></a> | <a href="docs/assets/screenshots/model-light.webp"><img src="docs/assets/screenshots/model-light.webp" width="100%" alt="为训练调度 Bot 筛选和选择模型"></a> |

可接入 Chat Completions 或 Responses 兼容服务。账号模式另有 Antigravity / Gemini 和 Grok Build 的命令行入口。CLI 必须安装在运行 Bot 的机器上，并完成对应账号授权。各服务按实际返回的模型列表和能力显示选项。

**Fast** 对应服务优先级，**Persistent** 依赖原生 Codex 对指定模型的推理档位支持。两者的适用条件、账号登录与排错见 [模型接入指南](docs/MODELS.md)。

<details>
<summary>查看模型服务、账号登录与自定义接口</summary>

<a href="docs/assets/screenshots/providers-light.webp"><img src="docs/assets/screenshots/providers-light.webp" width="100%" alt="模型服务页中的网关、Antigravity 与 Grok Build 入口"></a>

<p align="center"><a href="docs/assets/screenshots/gateway-light.webp"><img src="docs/assets/screenshots/gateway-light.webp" width="52%" alt="添加自定义服务，填写地址、接口类型并读取模型"></a></p>

</details>

## 远程工作区和 GPU 进程

工作区决定 Bot 在哪台设备、哪个目录执行。先用只读命令核对工作目录与主机，再启动训练。远程算力终端集中显示利用率、温度、功耗、显存和启动命令，进程表可按设备、用户、命令或 PID 查找。

<a href="docs/assets/screenshots/gpu-light.webp"><img src="docs/assets/screenshots/gpu-light.webp" width="100%" alt="四张显卡的趋势、显存、温度、风扇与训练命令"></a>

同一 SSH 账号下的计算进程可以高亮。采样器读到有效的 Bot 标记并与成员匹配后，表格才会显示具体 Bot 名称。绑定远程工作区和配置 GPU 采样是两个独立步骤。[GPU 采样与归属配置](docs/DEPLOY.md#gpu)

<details>
<summary>查看工作区、设备连接与单卡趋势</summary>

| 工作区 | 设备管理 |
| :--- | :--- |
| <a href="docs/assets/screenshots/workspace-light.webp"><img src="docs/assets/screenshots/workspace-light.webp" width="100%" alt="当前 Bot 的执行路径与权限"></a> | <a href="docs/assets/screenshots/devices-light.webp"><img src="docs/assets/screenshots/devices-light.webp" width="100%" alt="通过连接器或 SSH 添加设备"></a> |

<a href="docs/assets/screenshots/traces-light.webp"><img src="docs/assets/screenshots/traces-light.webp" width="100%" alt="展开单卡的利用率变化与进程详情"></a>

</details>

## 后台任务和需要你处理的事项

群聊回复、后台任务和远程训练各有自己的状态。群里暂时没人回复时，后台任务仍可能在运行。查看任务进度、成员回执和最近的 GPU 采样，分别确认 Bot 做了什么、作业是否受理、训练有没有继续。

<a href="docs/assets/screenshots/needs-light.webp"><img src="docs/assets/screenshots/needs-light.webp" width="100%" alt="需要你页面汇总等待确认的工作区命令"></a>

<details>
<summary>查看任务并发上限、暂停开关与操作审批</summary>

<a href="docs/assets/screenshots/background-light.webp"><img src="docs/assets/screenshots/background-light.webp" width="100%" alt="按 Bot 设置并发数和暂停后台任务"></a>

<a href="docs/assets/screenshots/approval-light.webp"><img src="docs/assets/screenshots/approval-light.webp" width="100%" alt="请求批准、帮我批准和完全访问三个权限预设"></a>

</details>

公开版默认使用工作区权限。可为每个 Bot 单独调整审批方式。完全访问会放开 Bot 层的操作审批，实际可用资源仍取决于执行账号、设备和工具。

## 单聊、听写与附件

在输入框中先写上下文或 @ 成员，然后点击麦克风。SenseVoiceSmall 在浏览器中转写语音。听写时可以编辑文字，点麦克风结束后校对，或按当前发送快捷键直接提交。发送的是输入框里的文字和你选中的附件。

<a href="docs/assets/screenshots/chat-light.webp"><img src="docs/assets/screenshots/chat-light.webp" width="100%" alt="单聊回复、可复制的结果表、Markdown 和 CSV 附件"></a>

点 **预览** 可边聊边读实验计划、检查公式或逐行核对 CSV 和 Excel。图片支持缩放和平移，ZIP 可查看文件清单。预览面板能拖动调宽，手机上使用独立阅读面板。

| Markdown 实验计划 | 逐种子验证结果 |
| :--- | :--- |
| <a href="docs/assets/screenshots/report-light.webp"><img src="docs/assets/screenshots/report-light.webp" width="100%" alt="并排预览实验计划的变量控制表"></a> | <a href="docs/assets/screenshots/data-light.webp"><img src="docs/assets/screenshots/data-light.webp" width="100%" alt="按随机种子和实验组核对 CSV 明细"></a> |

<details>
<summary>查看深色主题、斜杠命令与 Bot 配置</summary>

<a href="docs/assets/screenshots/chat-dark.webp"><img src="docs/assets/screenshots/chat-dark.webp" width="100%" alt="深色主题单聊和附件列表"></a>

<a href="docs/assets/screenshots/commands-light.webp"><img src="docs/assets/screenshots/commands-light.webp" width="100%" alt="输入斜杠查找会话命令"></a>

<a href="docs/assets/screenshots/bot-light.webp"><img src="docs/assets/screenshots/bot-light.webp" width="100%" alt="设置头像、名称、角色说明和默认模型"></a>

</details>

## 双层办公室

打开「智能体工作台」，在一楼看工位、独立办公室和成员名单。切换到二楼，可看到羽毛球、乒乓球、台球、茶座和休息区。点击成员进入对应会话，具体运行状态以任务记录为准。

<a href="docs/assets/screenshots/lounge-light.webp"><img src="docs/assets/screenshots/lounge-light.webp" width="100%" alt="二楼分隔的运动区、茶座与休息区"></a>

## 手机访问与完成提醒

用手机访问同一个 HTTPS 地址，可以继续单聊、安排群聊协作、查看远程显卡。手机通知按会话开启，需浏览器支持并允许推送。仓库还包含 iPhone 客户端和 APNs 服务端代码，自建时需要配置自己的站点、签名与推送凭据。[iPhone 说明](ios/README.md)

| 单聊 | 协作分工 | GPU 监控 |
| :---: | :---: | :---: |
| <a href="docs/assets/screenshots/mobilechat-light.webp"><img src="docs/assets/screenshots/mobilechat-light.webp" width="100%" alt="窄屏单聊和附件"></a> | <a href="docs/assets/screenshots/mobilegroup-light.webp"><img src="docs/assets/screenshots/mobilegroup-light.webp" width="100%" alt="手机分配协作任务"></a> | <a href="docs/assets/screenshots/mobilegpu-light.webp"><img src="docs/assets/screenshots/mobilegpu-light.webp" width="100%" alt="手机查看显卡"></a> |

<details>
<summary>设置中心 · 常规、外观、连接和隐私</summary>

| 常规 | 外观 |
| :--- | :--- |
| <a href="docs/assets/screenshots/general-light.webp"><img src="docs/assets/screenshots/general-light.webp" width="100%" alt="语言、快捷键和常规选项"></a> | <a href="docs/assets/screenshots/appearance-light.webp"><img src="docs/assets/screenshots/appearance-light.webp" width="100%" alt="主题和字号选择"></a> |

| 连接 | 隐私与安全 |
| :--- | :--- |
| <a href="docs/assets/screenshots/connections-light.webp"><img src="docs/assets/screenshots/connections-light.webp" width="100%" alt="消息渠道与外部服务入口"></a> | <a href="docs/assets/screenshots/privacy-light.webp"><img src="docs/assets/screenshots/privacy-light.webp" width="100%" alt="访问令牌和数据隐私说明"></a> |

</details>

## 部署与架构

```mermaid
flowchart TD
  W["桌面浏览器 / 手机 / iOS"] -->|HTTPS| E["可选反代或 FRP"]
  E --> A["Boji Bot · Node.js"]
  L["本机浏览器"] -->|127.0.0.1| A
  A --> S["SQLite · 会话与任务回执"]
  A --> G["群聊协作与后台任务"]
  G --> H["DSH / Codex"]
  H --> X["本机工作区 / SSH / 连接器"]
  A --> M["Magpie"] --> P["模型服务"]
  A --> C["Antigravity / Grok Build CLI"]
  A --> U["可选 GPU 监视器"] -->|SSH| N["nvidia-smi"]
```

会话、配置和工作区保存在部署端。选择远程模型后，相关对话内容会发送给所选服务。开放外网前先验证访问令牌、HTTPS 和反向代理。

| 场景 | 入口 |
| --- | --- |
| Mac mini 常驻、HTTPS、FRP、GPU 和备份 | [部署指南](docs/DEPLOY.md) |
| Linux 容器与持久化存储 | [Docker Compose](deploy/server/README.md) |
| 模型服务与账号 CLI | [模型接入](docs/MODELS.md) |
| 从任务描述到结果复核 | [科研工作流](docs/RESEARCH.md) |
| 模块入口、状态与数据流 | [架构说明](docs/ARCHITECTURE.md) |
| 开发带专属界面的 Bot | [Bot 开发指南](docs/bot-framework.md) |
| 数据与隐私 | [隐私说明](docs/privacy.md) |

## 更新与验证

源码部署先备份数据目录、记录当前提交并确认工作树干净。选择合适的停机窗口，停止旧进程，在仓库根目录执行以下命令，再用原有环境变量启动。使用 DSH 时同步运行 `npm run prepare:dsh`。

```sh
git pull --ff-only origin master
git submodule update --init --recursive
npm ci --ignore-scripts
npm run build:magpie
npm run build
npm run build:web
```

源码启动器直接读取 `ui/`。`build:web` 额外生成服务器资源并准备听写模型。版本面板中的运行时更新需要配套的更新服务，仓库中的源码更新按上述步骤执行。

```sh
npm run typecheck
npm run typecheck:ui
npm run i18n:check
npm test
```

查看 [本轮测试和跳过原因](docs/VALIDATION.md) · [更新日志](CHANGELOG.md)。反馈问题时请附上提交号、平台、启动方式、最小复现步骤和脱敏日志。

## 来源与许可

Boji Bot 基于 [AnyModelBot](https://github.com/modelflare-ai/AnyModelBot) 开发，应用源码沿用 [MIT 许可](LICENSE)。群聊引擎来自 [Orca](https://github.com/stablyai/orca)，模型网关来自 [Magpie](https://github.com/yetone/magpie)。第三方代码、图形、运行时及语音模型各自适用对应许可。 [第三方声明](THIRD_PARTY_NOTICES.md) · [SenseVoiceSmall](ui/voice/v2/NOTICE.txt)
