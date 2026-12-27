<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/banner-dark.webp">
    <img src="docs/assets/brand/banner-light.webp" width="100%" alt="Boji Bot">
  </picture>
</h1>

<p align="center">
  <strong>自托管的多智能体科研工作台</strong><br>
  给每个 Bot 选模型，在群里分工，跟踪远程 GPU 训练，逐项核对实验结果。
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/boji1334/boji-bot?color=167566&amp;labelColor=243844" alt="MIT 许可"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-22.13%2B-167566?labelColor=243844&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.13 及以上"></a>
  <a href="#快速开始"><img src="https://img.shields.io/badge/Go-1.26.8%2B-246998?labelColor=243844&amp;logo=go&amp;logoColor=white" alt="Go 1.26.8 及以上"></a>
</p>

<p align="center">
  <a href="README_en.md">English</a> ·
  <strong><a href="#快速开始">快速开始</a></strong> ·
  <a href="#实验示例">实验示例</a> ·
  <a href="#模型与工具">模型</a> ·
  <a href="docs/DEPLOY.md">部署</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/overview-dark.webp">
    <img src="docs/assets/screenshots/overview-light.webp" width="100%" alt="电脑端的视觉实验室群聊正在复核九次实验，手机端显示 GPU 负载和对应的 Bot">
  </picture>
</p>

<p align="center">
  <sub>实机截图，数据为模拟值 · <a href="docs/assets/screenshots/overview-light.webp">浅色大图</a> · <a href="docs/assets/screenshots/overview-dark.webp">深色大图</a></sub>
</p>

## 快速开始

建议使用 **Node.js 24**，另需 npm、Git、**Go 1.26.8+** 和可用的模型服务。用远程模型 API 聊天时，运行 Boji Bot 的电脑无需 GPU。服务器部署可直接查看 [Linux Docker Compose](deploy/server/README.md) 或 [Mac mini 常驻部署](docs/DEPLOY.md)。

### 启动本机工作台

在 PowerShell、macOS 或 Linux 终端执行。首次安装会从 GitHub 拉取固定版本的 Magpie 网关，并从 npm 和 Go 模块源下载依赖。

```sh
git clone --depth 1 --recurse-submodules --shallow-submodules https://github.com/boji1334/boji-bot.git
cd boji-bot
npm ci --ignore-scripts
npm run build:magpie
npm run build
node deploy/start-bot.mjs
```

<details>
<summary>使用了 Download ZIP，或构建时找不到 vendor/magpie</summary>

**GitHub ZIP** 留空了 Magpie 子模块。解压后进入含 `package.json` 的 `boji-bot-master` 目录，在空的 `vendor/magpie` 位置补齐网关。

```sh
git clone --depth 1 --branch v0.1.1720 https://github.com/yetone/magpie.git vendor/magpie
git -C vendor/magpie rev-parse HEAD
```

核对第二条命令输出的提交号 `e4ca47b0f246f76ecf16fef7eb9845026594c9ac`。固定标签会显示 `detached HEAD`，随后从上面的 `npm ci --ignore-scripts` 继续。

**已用 Git 克隆** 的用户可以在项目根目录运行 `git submodule update --init --recursive --depth 1` 补齐子模块。

</details>

### 登录并接入第一个模型

保持服务运行，在另一个终端读取本机登录令牌。设置了 `AMB_DATA_DIR` 时，读取该目录下的 `ui-token`。

| 终端 | 读取登录令牌 |
| --- | --- |
| PowerShell | `Get-Content "$HOME/.local/share/boji-bot/ui-token"` |
| macOS / Linux | `cat ~/.local/share/boji-bot/ui-token` |

1. 打开 [本机工作台](http://127.0.0.1:3600/)，粘贴令牌登录。端口占用时使用启动日志中的地址。
2. 选择 **使用自己的 API Key → 填写自己的 URL 和 Key**。填入服务名称、API 基址和密钥，选择接口类型。
3. 点 **读取模型列表**，勾选聊天模型，再点 **完成 → 验证并保存**。选择默认模型，点 **开始对话**。
4. 按引导创建 Bot，发送「只回复 OK」。收到回复后核对消息旁的模型名。

<details>
<summary>查看自定义接口表单和服务列表</summary>

<p align="center">
  <a href="docs/assets/screenshots/gateway-light.webp"><img src="docs/assets/screenshots/gateway-light.webp" width="55%" alt="添加服务时填写基址、密钥和接口类型的位置"></a>
</p>

<a href="docs/assets/screenshots/providers-light.webp"><img src="docs/assets/screenshots/providers-light.webp" width="100%" alt="模型服务页中的网关、默认模型、Antigravity 和 Grok Build 账号入口"></a>

</details>

默认启动模式为基础聊天（`AMB_AGENT=off`），可以直接试下面的群聊示例。执行命令、读写工作区文件和运行后台任务需要[启用工具](#模型与工具)。

## 实验示例

**提高输入分辨率，能让小目标召回率达到 70%，同时把每张图的推理时间控制在 13 ms 以内吗？**

创建「数据分析」和「结果复核」两个 Bot，把它们加入同一群聊。在普通消息中粘贴下面的内容，两个成员就能用同一组数据分别计算和复核。

```text
@数据分析 计算多尺度组的平均召回率和平均单张耗时。
@结果复核 独立检查每个种子是否同时满足以下两项要求。
召回率 ≥ 70%，延迟 ≤ 13 ms。
请给出最低召回率、最大延迟和未达标的种子。

seed,recall,latency_ms
17,70.70%,12.24
42,71.07%,12.32
73,71.44%,12.40
```

三次实验都达标。平均召回率为 **71.07%**，平均耗时为 **12.32 ms**。最低召回率为 **70.70%**，最大耗时为 **12.40 ms**。

试着把种子 17 的召回率改成 `69.90%` 再发一次。「数据分析」算出的平均召回率仍有 **70.80%**，「结果复核」应指出种子 17 低于 70% 的门槛。

<a href="docs/assets/screenshots/data-light.webp"><img src="docs/assets/screenshots/data-light.webp" width="100%" alt="单聊左侧展示三种输入尺寸的平均指标，右侧打开九次验证的 CSV 明细"></a>

### 把对照实验交给四位成员

准备好数据和训练入口后，为负责执行的 Bot [启用工具](#模型与工具)。在群设置开启 **自动协作**，点输入栏的 **协作任务**，逐个 @ 成员并指定开始条件。可以让训练和评估脚本审查并行，等记录齐全后再汇总。

| 成员 | 开始条件 | 交付物 |
| --- | --- | --- |
| 实验设计 | 直接开始 | 固定数据划分、预算和三个种子，列出 640、800、多尺度三组配置 |
| 训练调度 | 方案确认后 | 查重并提交九个作业，返回作业号、首步日志和权重目录 |
| 数据分析 | 拿到验证记录后 | 按种子配对，导出原始 CSV，标出缺失项 |
| 结果复核 | 收到汇总后 | 对照日志复算指标，列出失败项和下一步建议 |

<details>
<summary>查看协作任务、群设置与成员回执</summary>

<a href="docs/assets/screenshots/handoff-light.webp"><img src="docs/assets/screenshots/handoff-light.webp" width="100%" alt="复测任务中，训练调度等待实验设计，结果复核等待训练调度"></a>

<p align="center">
  <a href="docs/assets/screenshots/team-light.webp"><img src="docs/assets/screenshots/team-light.webp" width="55%" alt="群成员、默认回复对象和自动协作开关"></a>
</p>

| 浅色群聊 | 深色群聊 |
| :---: | :---: |
| <a href="docs/assets/screenshots/group-light.webp"><img src="docs/assets/screenshots/group-light.webp" width="100%" alt="实验室四位成员在群里汇报结果"></a> | <a href="docs/assets/screenshots/group-dark.webp"><img src="docs/assets/screenshots/group-dark.webp" width="100%" alt="深色主题中的模型标记和活动时间线"></a> |

</details>

群聊总目标带有数值门槛时，Boji Bot 会检查任务回执中的 JSON 或 CSV 附件。把上例中从 `seed,recall,latency_ms` 开始的四行保存为 CSV，就能用最低召回率和最大延迟核对门槛。完整教程包含九次实验的计划、回执格式和未达标时的处理方法。[查看实验全流程](docs/RESEARCH.md) · [查看核验代码](src/tasks/research.ts)

## 远程训练与后台任务

群里暂时没人说话时，训练可能还在跑。打开 **远程算力终端**，按用户、PID 或命令找到进程，查看显存、功耗和利用率曲线。进程高亮表示它属于当前 SSH 账号，名称标记表示采样器还匹配到了具体 Bot。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/gpu-dark.webp">
    <img src="docs/assets/screenshots/gpu-light.webp" width="100%" alt="远程算力终端显示四张 GPU 的利用率、显存和带有 Bot 归属的进程表">
  </picture>
</p>

| 你想确认什么 | 到哪里看 |
| --- | --- |
| Bot 在哪台机器上操作？ | 在「工作区与设备」里绑定目录，通过 SSH 或连接器执行。先核对主机名和工作目录。 |
| 训练还在推进吗？ | 在队列中查原作业号，比较两次日志的步数和时间，再对照 GPU 采样时间。 |
| 群聊空闲，后台还在做事吗？ | 在会话详情查看后台任务、最近回执和下次唤醒时间。「需要你」汇总待回答的问题和操作审批。 |
| 服务重启后要重新提交吗？ | 先核对恢复的任务记录、原队列与检查点，避免重复提交或覆盖输出。 |

工作区绑定负责执行命令。GPU 监控要另配只读 SSH 采样，并设置 `AMB_GPU_MONITOR=1`。[GPU 配置](docs/DEPLOY.md#gpu) · [任务恢复机制](docs/ARCHITECTURE.md#长期任务与恢复) · [浅色大图](docs/assets/screenshots/gpu-light.webp) · [深色大图](docs/assets/screenshots/gpu-dark.webp)

<details>
<summary>查看设备连接、单卡趋势、并发与审批</summary>

| 工作区与权限 | 添加执行设备 |
| :---: | :---: |
| <a href="docs/assets/screenshots/workspace-light.webp"><img src="docs/assets/screenshots/workspace-light.webp" width="100%" alt="Bot 使用的工作目录和权限模式"></a> | <a href="docs/assets/screenshots/devices-light.webp"><img src="docs/assets/screenshots/devices-light.webp" width="100%" alt="连接电脑或添加 SSH 服务器"></a> |

<a href="docs/assets/screenshots/traces-light.webp"><img src="docs/assets/screenshots/traces-light.webp" width="100%" alt="展开单卡的详细采样曲线并核对进程"></a>

<a href="docs/assets/screenshots/needs-light.webp"><img src="docs/assets/screenshots/needs-light.webp" width="100%" alt="需要你页面汇总等待批准的评估命令"></a>

| 后台并发与暂停 | 操作审批 |
| :---: | :---: |
| <a href="docs/assets/screenshots/background-light.webp"><img src="docs/assets/screenshots/background-light.webp" width="100%" alt="逐个设置成员的后台并发额度和暂停状态"></a> | <a href="docs/assets/screenshots/approval-light.webp"><img src="docs/assets/screenshots/approval-light.webp" width="100%" alt="请求批准、帮我批准和完全访问三种模式"></a> |

</details>

## 模型与工具

在 **设置 → 模型服务** 添加服务。进入群聊后点 **群聊模型**，先选成员，再指定模型。这个选择只应用于该群中的这位成员。单聊可以跟随 Bot 默认模型，也可以在输入栏单独切换。

| 选择成员 | 为该成员选择模型 |
| :---: | :---: |
| <a href="docs/assets/screenshots/members-light.webp"><img src="docs/assets/screenshots/members-light.webp" width="100%" alt="群聊模型菜单列出每位成员和当前模型"></a> | <a href="docs/assets/screenshots/model-light.webp"><img src="docs/assets/screenshots/model-light.webp" width="100%" alt="训练调度成员的模型选择和服务筛选"></a> |

| 接入方式 | 用途 | 准备 |
| --- | --- | --- |
| Magpie 模型网关 | 单聊、群聊，按模型能力调用工具 | Chat Completions 或 Responses 兼容接口与密钥 |
| Antigravity / Gemini | 文字对话、方案讨论、独立复核 | 在服务主机安装 `agy` 并用相应账号登录 |
| Grok Build | 文字对话、复核群聊中的数据 | 在服务主机安装 `grok` 并完成设备授权 |
| DSH / 原生 Codex | 执行命令、操作文件、运行后台任务 | 运行时、支持工具的模型和已绑定的工作区 |

**Fast** 请求服务商的优先处理档位。**Persistent** 是原生 Codex 在指定模型上确认支持后才提供的推理档位。可用模型和选项以当前服务与运行时返回的能力为准。[模型配置与排错](docs/MODELS.md)

<details>
<summary>启用命令、文件工具和后台任务</summary>

基础聊天最低需要 Node.js 22.13，DSH 需要 22.19+，设备连接器需要 24+。在项目根目录用 Ctrl+C 停止基础聊天进程，按系统选择一组命令，沿用原数据目录。

**PowerShell**

```powershell
npm run prepare:dsh
$env:AMB_AGENT = "dsh"
node deploy/start-bot.mjs
```

**macOS / Linux**

```sh
npm run prepare:dsh
AMB_AGENT=dsh node deploy/start-bot.mjs
```

公开版默认使用「帮我批准」。先让 Bot 报告主机名和当前工作目录，核对执行位置。使用原生 Codex 时还需设置 `AMB_AGENT_ENGINE=codex` 并准备匹配的运行时。[执行引擎与权限](docs/MODELS.md#开启执行能力) · [设备连接器](connector/README.md)

</details>

## 日常工作台

**语音和附件。** 先写上下文或 @ 成员，点麦克风开始中英文听写。SenseVoiceSmall 在浏览器本地转写，边说边改，也可以直接按发送快捷键。点附件的「预览」即可在对话旁阅读 Markdown、公式和表格，缩放图片或检查 ZIP 文件清单。

<details>
<summary>查看单聊、文件预览、斜杠命令和 Bot 配置</summary>

在项目根目录运行 `npm run prepare:voice` 下载并校验听写模型。准备支持 bzip2 的 tar，在本机或 HTTPS 页面允许麦克风访问。[听写与网页提醒](docs/DEPLOY.md#本地听写与网页提醒)

| 浅色单聊 | 深色单聊 |
| :---: | :---: |
| <a href="docs/assets/screenshots/chat-light.webp"><img src="docs/assets/screenshots/chat-light.webp" width="100%" alt="单聊结果表和可下载的实验附件"></a> | <a href="docs/assets/screenshots/chat-dark.webp"><img src="docs/assets/screenshots/chat-dark.webp" width="100%" alt="深色主题中的对话与附件列表"></a> |

<a href="docs/assets/screenshots/report-light.webp"><img src="docs/assets/screenshots/report-light.webp" width="100%" alt="在对话右侧预览实验计划和变量控制表"></a>

| 输入斜杠查找命令 | 配置机器人 |
| :---: | :---: |
| <a href="docs/assets/screenshots/commands-light.webp"><img src="docs/assets/screenshots/commands-light.webp" width="100%" alt="输入斜杠后出现可用的会话命令"></a> | <a href="docs/assets/screenshots/bot-light.webp"><img src="docs/assets/screenshots/bot-light.webp" width="100%" alt="选择头像、填写名称和角色说明"></a> |

</details>

**双层办公室。** 在「智能体工作台」看哪些成员正在工位上，点名字进入会话。空闲成员可以去二楼的球场、茶座或安静休息区。

| 一楼 · 办公区 | 二楼 · 休闲区 |
| :---: | :---: |
| <a href="docs/assets/screenshots/studio-light.webp"><img src="docs/assets/screenshots/studio-light.webp" width="100%" alt="一楼团队工位、独立办公室和成员名单"></a> | <a href="docs/assets/screenshots/lounge-light.webp"><img src="docs/assets/screenshots/lounge-light.webp" width="100%" alt="二楼的球场、茶座和休息区"></a> |

**手机访问。** 用手机打开同一个 HTTPS 站点，继续对话、安排协作或查看训练。浏览器允许推送后，可以逐个会话开启完成通知。自建 iPhone 客户端需配置站点、签名和 APNs 凭据。[iPhone 客户端](ios/README.md)

<details>
<summary>查看手机界面和个性化设置</summary>

| 单聊 | 协作分工 | GPU 监控 |
| :---: | :---: | :---: |
| <a href="docs/assets/screenshots/mobilechat-light.webp"><img src="docs/assets/screenshots/mobilechat-light.webp" width="100%" alt="手机上查看实验表格和附件"></a> | <a href="docs/assets/screenshots/mobilegroup-light.webp"><img src="docs/assets/screenshots/mobilegroup-light.webp" width="100%" alt="手机上设置成员和开始条件"></a> | <a href="docs/assets/screenshots/mobilegpu-light.webp"><img src="docs/assets/screenshots/mobilegpu-light.webp" width="100%" alt="手机上查看显卡和进程归属"></a> |

| 常规 | 外观 |
| :---: | :---: |
| <a href="docs/assets/screenshots/general-light.webp"><img src="docs/assets/screenshots/general-light.webp" width="100%" alt="语言、快捷键和完成提醒设置"></a> | <a href="docs/assets/screenshots/appearance-light.webp"><img src="docs/assets/screenshots/appearance-light.webp" width="100%" alt="主题、字号和字体设置"></a> |

| 连接 | 隐私与安全 |
| :---: | :---: |
| <a href="docs/assets/screenshots/connections-light.webp"><img src="docs/assets/screenshots/connections-light.webp" width="100%" alt="可连接的消息渠道与外部服务"></a> | <a href="docs/assets/screenshots/privacy-light.webp"><img src="docs/assets/screenshots/privacy-light.webp" width="100%" alt="密钥存储和访问令牌说明"></a> |

</details>

## 自托管与开发

Boji Bot 在部署主机上保存会话、配置和任务记录。工作文件存放在绑定的设备上。使用远程模型时，相关对话内容会发给所选服务。开放外网访问前，先验证登录令牌和 HTTPS 入口。

| 目标 | 文档 |
| --- | --- |
| 部署常驻服务、配置反向代理和备份 | [Mac mini 与 FRP](docs/DEPLOY.md) · [Linux 容器](deploy/server/README.md) |
| 理解消息路由、协作依赖和任务恢复 | [架构与数据流](docs/ARCHITECTURE.md) · [数据与隐私](docs/privacy.md) |
| 开发带独立界面的 Bot | [Bot 开发指南](docs/bot-framework.md) · [项目模板](assets/bot-template) |
| 检查自己的部署 | [首次部署记录](docs/VALIDATION.md) · [复核步骤](docs/VALIDATION.md#在自己的实例上复核) · [更新日志](CHANGELOG.md) |

## 更新与验证

源码部署跟随 [master 分支](https://github.com/boji1334/boji-bot/commits/master/) 更新。网页版本面板中的运行时升级依赖单独的更新服务。

<details>
<summary>更新 Git 或 ZIP 部署</summary>

先记录当前提交号和正在运行的任务，确认工作树干净。选好停机时间，停止写入后备份数据目录和工作区。Git 部署在项目根目录执行以下命令。

```sh
git pull --ff-only origin master
git submodule update --init --recursive
npm ci --ignore-scripts
npm run build:magpie
npm run build
npm run build:web
```

源码启动器直接读取 `ui/`。`build:web` 额外生成服务器资源并准备听写模型。使用 DSH 时再运行 `npm run prepare:dsh`。ZIP 部署请解压到新目录，按新版说明补齐子模块和依赖。

沿用原环境变量和数据目录启动，核对会话、模型、任务回执和远端作业。[升级与恢复](docs/DEPLOY.md#升级备份与恢复)

</details>

<details>
<summary>运行类型、语言、文档与测试检查</summary>

```sh
npm run typecheck
npm run typecheck:ui
npm run i18n:check
npm test
```

`i18n:check` 包含 `docs:check`，也可以单独运行 `npm run docs:check` 检查两份 README 的图片、链接与锚点。[构建复现](docs/VALIDATION.md#复现构建与检查) · [条件跳过项](docs/VALIDATION.md#跳过项分布)

</details>

Windows 与 Ubuntu（WSL 2）的首次部署测试使用本地模拟模型服务，覆盖登录、模型接入、单聊、双成员群聊和重启恢复。真实账号、远端 GPU、容器和推送的验证范围见[测试记录](docs/VALIDATION.md#部署端验收)。

欢迎提交复现步骤、文档修正和代码改进。反馈问题时请附上提交号、系统版本、启动方式、预期结果和脱敏日志。[提交问题](https://github.com/boji1334/boji-bot/issues/new)

## 来源与许可

Boji Bot 基于 [AnyModelBot](https://github.com/modelflare-ai/AnyModelBot) 开发，群聊协作引擎来自 [Orca](https://github.com/stablyai/orca)，模型网关使用 [Magpie](https://github.com/yetone/magpie)。应用源码沿用 MIT 许可。第三方代码、图形、运行时和语音模型各自适用对应许可。

[MIT 许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md) · [SenseVoiceSmall 声明](ui/voice/v2/NOTICE.txt)
