# 数据与隐私

简体中文 | [English](./privacy_en.md) | [日本語](./privacy_ja.md) | [한국어](./privacy_ko.md) | [Русский](./privacy_ru.md)

**自托管数据位于部署机。** 通过手机访问时，服务器仍保存会话、工作区和服务配置。模型请求可能包含提示词、上下文、文件片段、工具输出和图片，具体去向由所选服务、网关及账号决定。

## Boji Bot 的数据路径

| 功能 | 数据及去向 |
| --- | --- |
| 自定义模型服务 | 服务端网关根据配置访问指定的 API 基址，向该服务发送鉴权和模型请求。使用第三方代理时，代理也会处理请求。[模型设置](MODELS.md) |
| 账号 CLI | 部署端的 CLI 使用其账号状态访问相应服务，接收本轮所需的对话文本。Grok Build 的配置位于数据目录的 `grok-build/`，Antigravity 使用服务账号的 CLI 环境。 |
| 工作区和 SSH | 执行端可接收命令和传输的文件。GPU 采样凭据存放在 `remote-terminal.json`。面板可展示主机名、进程用户、PID 和命令行，配置快照目录后会另存 `gpu-latest.json`。 |
| 浏览器听写 | 浏览器从部署机加载 SenseVoiceSmall 和运行时，音频在浏览器内转写。按发送时提交输入框文字和所选附件。 |
| 网页完成提醒 | 启用后，`private-web-push/push.sqlite` 存储订阅、密钥和待发提醒。浏览器推送服务承载加密通知，内容可包含 Bot 名称、会话路径、类型和去重标识。 |
| iPhone 客户端 | 设备注册状态存放在主数据库中。开启提醒或实时活动后，APNs 接收设备令牌、名称、路由和通知状态。[iOS 部署](../ios/README.md) |
| 资源与版本检查 | 准备听写资源时从 GitHub 下载版本固定的模型包。网页检查 Orca 版本时，服务端可能查询 GitHub 发布记录。 |

下面的渠道和 Modelflare 条目对应启用了这些功能的实例。备份数据目录时同时保护数据库、配置、令牌和工作区。共享截图与诊断日志前，请检查其中是否有账号信息或命令参数。

## 数据目录

| 运行方式 | 数据目录 |
| :--- | :--- |
| 源码启动器 `node deploy/start-bot.mjs` | `~/.local/share/boji-bot`（可通过 `AMB_DATA_DIR` 指定） |
| 桌面版 · Windows | `%APPDATA%\anymodel bot\data` |
| 桌面版 · macOS | `~/Library/Application Support/anymodel bot/data` |
| 桌面版 · Linux | `~/.config/anymodel bot/data` |
| 命令行 `npm start` | `./data`（环境变量 `AMB_DATA_DIR` 可改） |
| Docker | 容器内 `/data`，默认挂载 Compose 目录的 `./data` |

## 数据清单

| 数据 | 存放位置（数据目录内） | 会离开设备吗 | 去向 |
| :--- | :--- | :--- | :--- |
| 对话与会话 | `anymodel.db`（SQLite） | 回答需要的那部分会 | 作为模型请求的上下文，发给选定的模型服务 |
| 记忆 | `memory/`（Markdown：`bots/`、`groups/`、`team/`） | 被用到时会 | 作为上下文进入模型请求；写入前会过滤看起来像密钥的内容 |
| 机器人工作区文件 | `workspaces/<机器人>/`（含收到的文件 `inbox/`、生成的图片和视频 `media/`） | 机器人读取并发给模型时会 | 同上 |
| Modelflare 登录凭据 | `modelflare-account.json`（权限 600；桌面版用系统钥匙串加密） | 只在刷新令牌时发给 modelflare.dev | Modelflare |
| Modelflare API Key | 内置网关的隔离配置 `magpie/config/` | 每次模型请求作为鉴权发给 Modelflare | Modelflare |
| 官方 API Key（如果你填了） | 内置网关的隔离配置 `magpie/config/` | 每次模型请求作为鉴权发给对应的厂商 | 对应的模型厂商 |
| 微信登录态与同步游标 | 数据目录内（`weixin/` 等） | 与微信 iLink 接口通信时会 | 腾讯微信 |
| 飞书聊天账号的 App ID / Secret | `anymodel.db` | 与飞书开放平台建立长连接时会 | 飞书 |
| Telegram、Slack、Discord 的 token | `anymodel.db` | 与对应平台通信时会 | 你接入的平台 |
| 允许名单与使用请求 | `anymodel.db`：谁能用哪个渠道账号、陌生人发来的第一条消息（截断，帮你认出是谁） | 不会 | — |
| 待发送的回复 | `anymodel.db` 的出站队列：还没发出去的消息内容和原因，包括等对方下次发消息再发的微信消息（最多留 7 天；发出去的留 7 天、发不出去的留 30 天后删除） | 发送时会 | 微信 / 飞书 |
| 后台任务和规则 | `anymodel.db`（任务、规则、运行记录，留 30 天）；任务文件夹在 `workspaces/<机器人>/tasks/`，30 天没动过会删除（先在「需要你」里告诉你）；它们的会话记录在 `dsh/<机器人>/sessions/`，随任务一起删除 | 运行时会 | 同对话：作为模型请求的上下文，发给选定的模型服务 |
| 设置 | `config.json` | 不会 | — |
| 日志 | `logs/app.log`（按大小轮转） | 不会；「复制诊断信息」由你手动复制，密钥已替换成 `***` | — |
| 已授权账号的令牌（Notion、飞书，你添加了才有） | `anymodel.db`；所有机器人共用 | 每次读写时作为鉴权发给对应的服务 | Notion、飞书 |
| 机器人读到的 Notion 内容和飞书消息 | 不单独保存，进入对话后和对话存在一起 | 会 | 作为模型请求的上下文，发给选定的模型服务 |
| 屏幕截图（电脑操作） | 不长期保存 | 会 | 作为模型请求的一部分，发给选定的视觉模型；不会转发到微信或飞书聊天，除非你要求作为文件发送 |

## 本地控制台的访问控制

- 源码启动器使用数据目录中的 `ui-token`，默认只监听 `127.0.0.1:3600`，局域网和公网访问不到。
- 桌面版每次启动都会生成一个随机访问令牌，其他本机程序无法直接调用管理接口。
- 监听非回环地址时（例如 Docker 里的 `0.0.0.0`）强制令牌访问，令牌在数据目录的 `ui-token`（Docker：`docker compose exec -T bot cat /data/ui-token`）。
- 不要把 3600 端口直接暴露到公网；需要远程访问时，请放在你自己控制的 VPN 或带鉴权的反向代理后面。

## 登录 Modelflare

- 使用 OIDC 授权码 + PKCE（RFC 7636），按 RFC 8252 作为原生应用：AnyModelBot 是公共客户端，没有客户端密钥，授权结果回调到本机回环地址的临时端口。
- 登录过程在 modelflare.dev 完成，AnyModelBot 看不到你的 Modelflare 密码。
- 在 Modelflare 个人资料页的「已授权的应用」里可以随时撤销这台设备的授权；应用里「退出登录」也会撤销授权，并删除为这台设备和各个机器人签发的 Key。

## 模型请求与 Modelflare

- 选择 Modelflare 服务时，模型请求由内置的 Magpie 网关发往 Modelflare，再由 Modelflare 转给你选定的模型供应商。
- 请求里包含模型回答所需的内容：提示词、对话上下文、被用到的记忆、文件内容、工具结果，以及电脑操作时的截图。
- 请求带有 `X-Modelflare-Skill: anymodel-bot/<版本>` 头，用于在 Modelflare 侧标识来源；应用里打开的 Modelflare 链接带 `utm_source=anymodelbot`。
- Modelflare 会保留请求日志；保留什么、保留多久，见 [Modelflare 信任中心](https://modelflare.dev/trust?utm_source=anymodelbot&utm_campaign=amb_readme)。各模型供应商对数据的处理，以它们各自的条款为准。

## 用自己的官方 API Key

- 在引导页或 设置 → 模型 填入 OpenAI、Anthropic 等厂商的官方 Key 后，这些厂商的模型请求由内置网关直接发给厂商，不经过 Modelflare，也不带 `X-Modelflare-Skill` 头。这些内容的保留方式以对应厂商的条款为准。
- 内置厂商入口使用预设地址。自定义模型服务使用你填写的地址。填写密钥前请核对目标服务和域名。
- 只填官方 Key、没有登录时，应用不会读取 Modelflare 的账户数据和价格目录。填写 Key 时，应用会用它向厂商读取一次模型列表来校验，之后每小时读一次来更新列表。
- 内置网关从 `models.dev` 读取公开的模型目录（上下文长度、参考价）。这个请求只下载，不带 Key 和对话内容。
- 生成图片或视频时，提示词、参考图和必要参数会发送到所选媒体服务。

## 遥测

- 内置电脑操作驱动（Cua Driver）的遥测通过环境变量 `CUA_TELEMETRY_ENABLED=0`、`CUA_DRIVER_RS_TELEMETRY_ENABLED=0` 关闭。
- 内置网关 magpie 以关闭自动更新、关闭账户发现的方式运行，不读取你电脑上已有的其他 AI 工具凭据。
- 随附的第三方组件各自的行为以它们的文档为准，这里不作保证。

## 应用自己会发起的其他网络请求

除模型请求外，应用还会在以下情况联网：

- 读取 Modelflare 的模型目录、余额、用量和通知（你的账户数据，发往 modelflare.dev）。
- 生成图片或视频时，从 docs.modelflare.dev 读取该模型的请求格式。
- 微信渠道：与 `ilinkai.weixin.qq.com` 通信，并从微信 CDN 下载你发来的图片和文件。
- 飞书渠道：与飞书开放平台保持长连接。
- Telegram、Slack、Discord 渠道：接入后与 `api.telegram.org`、`slack.com`、`discord.com` 及其文件地址通信，用来收发消息和你发来的文件。
- Windows 上开启代理模式且系统里没有可用的 PowerShell 7 时，从微软官方发布地址下载 PowerShell 7（可用 `AMB_PWSH_AUTO_INSTALL=0` 关闭，详见[开发文档](https://github.com/modelflare-ai/AnyModelBot/blob/v0.1.22/docs/development.md)）。
- 发现页的 Bot 目录：启动时和之后每 6 小时从 `anymodel.bot/catalog/` 读取列表，打开或使用某个 Bot 时下载它的包。这些请求只下载，不上传你的数据，下载的内容都要验证签名和哈希（可用 `AMB_CATALOG=off` 关闭）。

## 电脑操作与截图

- 读取屏幕会截图，截图作为模型请求的一部分发给支持视觉的模型。
- 默认所有电脑操作自动执行；可以在 机器人设置 → 电脑操作 改为「改变界面的操作先问我」，读取屏幕仍然自动。
- 权限预设为「只读」的机器人只开放读取类工具。

## 渠道

- 你在微信、飞书、Telegram、Slack、Discord 里和机器人收发的消息，会经过这些平台的服务器，受它们各自的隐私政策约束。
- 默认只有主人和你允许的人能和机器人对话；其他人发来的消息不会交给模型，只登记成使用请求（见 [开发文档](https://github.com/modelflare-ai/AnyModelBot/blob/v0.1.22/docs/development.md#谁能使用机器人)）。

## 如何删除数据

1. 停止 Boji Bot 服务或退出桌面应用，确认没有进程继续写入。
2. 需要清除本地记录时，先确认实际数据目录和备份范围。Compose 的持久化数据位于宿主机的 `./data`，额外挂载的工作区和外部 CLI 授权需要分别处理。
3. 在已连接的模型服务中按需撤销授权和密钥。使用 Modelflare 时，在 Modelflare 个人资料页的「已授权的应用」里撤销 AnyModelBot 的授权。
4. 如有需要，在飞书开放平台停用你创建的应用（包括扫码时自动创建的），在微信里解除与机器人的绑定；在 Telegram（@BotFather）、Slack、Discord 上删除你创建的机器人；在 Notion 的设置里断开 AnyModelBot 的连接，删除你创建的令牌。
