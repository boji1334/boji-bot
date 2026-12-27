# 验证记录

[项目首页](../README.md) · [架构](ARCHITECTURE.md) · [部署与恢复](DEPLOY.md) · [实验示例](RESEARCH.md)

## 2026-12-27 · 从公开仓库首次部署

从 [公开提交 42efdba](https://github.com/boji1334/boji-bot/commit/42efdba2b57e9739961b88345fe8d557244c94c3) 匿名获取源码，使用独立的 npm 和 Go 缓存编译。每次验收从空数据目录开始，使用本地模拟的 Chat Completions 服务。实际运行了启动器、Magpie、Bot、群聊调度和 SQLite。

| 安装路径 | 实测结果 |
| --- | --- |
| Windows，Node.js 24.15.0，Go 1.27.0 | 递归克隆、编译、浏览器登录、读取模型列表、保存模型、单聊流式回复、双成员群聊和重启恢复均通过。另完成网页打包、语音模型校验与 DSH 诊断 |
| Windows，GitHub Download ZIP | 压缩包里的 `vendor/magpie` 为空。按首页说明补齐 v0.1.1720 并核对提交，随后安装、编译、浏览器接入模型、单聊、群聊和重启恢复通过 |
| Ubuntu 22.04（WSL 2），Node.js 22.13.0，Go 1.26.8 | 浅克隆及子模块、编译、登录鉴权、模型接入、单聊、双成员群聊和重启恢复通过。启用 DSH 时，安装出现 `EBADENGINE`，代理在启动阶段退出 |
| 同一 Linux 副本，Node.js 22.19.0 和 24.15.0 | 两个版本均再次完成聊天与重启验收，DSH 的排队、启动、插件、模型请求、回复五项诊断均通过 |

### 在自己的实例上复核

1. 按[快速开始](../README.md#快速开始)启动，在登录前访问 `/amb/api/status` 应返回 `401`。在浏览器登录后用同一窗口访问该路径，应返回 `200`，内置网关状态为 `running`。
2. 用自己的服务地址和密钥启用聊天模型。给第一个 Bot 发一条带编号的消息，确认收到回复。再创建一个 Bot，把两者加入同一群，指定两位成员回复，检查每条消息的作者。
3. 等回复完成后用 Ctrl+C 停止服务，在同一数据目录重新启动。用原令牌登录，检查单聊和群聊历史、模型选择，再发一条新消息验证连接。
4. 需要执行工具时，按[执行能力说明](MODELS.md#开启执行能力)启用 DSH，再做代理诊断。上述测试覆盖到代理返回文本，实际命令执行还依赖主机工具和权限。

## 2026-12-27 · Windows 源码版

验证环境为 Windows、Node.js 24.15.0、Go 1.27.0、Chromium 和 Playwright Core 1.66.1。使用公开版代码、独立数据目录及模拟服务。版本由 `master` 的具体提交确定，`package.json` 保留应用版本 0.1.22。

| 检查项 | 结果 |
| --- | --- |
| 依赖及编译 | 按锁文件安装依赖，准备 DSH，从固定子模块编译 Magpie v0.1.1720。服务端和网页构建通过 |
| 静态检查 | 服务端和 UI 类型检查通过 |
| Vitest | 165 个文件，157 个通过、8 个整套跳过。2,652 项中 2,545 项通过、0 项失败、107 项跳过 |
| 源码启动器 | 空目录生成令牌，未登录状态接口返回 `401`，登录后返回 `200`。Chromium 表单登录可进入引导页，进程正常结束 |
| GPU 状态接口 | 验证登录限制、只读访问及未配置时的返回。浏览器使用模拟采样检查显卡面板 |
| 科研示例 | 用 [验收代码](../src/tasks/research.ts) 解析 [示例 CSV](RESEARCH.md)，得到最低召回率 70.70%、最大延迟 12.40 ms。降低单个种子的召回率、增加单次延迟、移除证据文件均触发相应检查 |

### 复现构建与检查

在安装了 Git、Node、npm、Go 和支持 bzip2 的 tar 的环境中，从仓库根目录执行。`build:web` 会准备听写模型，首次需要下载并校验归档。

```sh
git submodule update --init --recursive
npm ci --ignore-scripts
npm run prepare:dsh
npm run build:magpie
npm run build
npm run build:web
npm run typecheck
npm run typecheck:ui
npm run docs:check
npm run i18n:check
npm test
```

需要逐条检查跳过原因时，可把最后一行替换为以下命令。生成的报告位于本机构建目录。

```sh
node node_modules/vitest/vitest.mjs run --reporter=default --reporter=json --outputFile.json=build/release-suite.json
```

### 跳过项分布

| 条件 | 项数 | 涉及测试 |
| --- | ---: | --- |
| Linux、可用 DSH 和 `/usr/bin/bwrap` | 69 | Agent 宿主 48、后台任务 14、规则 5、进程回收 2 |
| 非 Windows | 3 | Magpie 守护进程重启 2、非 Windows 的 PowerShell 安装行为 1 |
| 上游示例 Bot | 32 | 企业研究 19、PPT Master 13 |
| 上游官网及发布流程 | 3 | 头像与官网一致性 1、Bot 目录网站 1、发布工作流 1 |

平台类测试应在具备对应依赖的环境中复测。示例 Bot、官网和上游发布工作流使用各自的资源目录。上表将条件跳过单列，计入总数。

### 浏览器检查

以下为单独运行的浏览器脚本。使用临时实例与测试数据，结果单独统计。

| 脚本 | 核对内容 |
| --- | --- |
| [群聊协作](../scripts/test-group-collaboration-browser.mjs) | 分工、依赖、提交与协作界面，共 20 项 |
| [群聊模型](../scripts/test-group-model-browser.mjs) | 成员与模型选择，共 6 项 |
| [群聊状态](../scripts/test-group-status-browser.mjs) | 群内外状态与工作提示，共 16 项 |
| [工作区](../scripts/test-workspaces-browser.mjs) | 桌面和 390、320 像素宽度下的适配 |
| [GPU](../scripts/test-gpu-browser.mjs) · [办公室](../scripts/test-office-browser.mjs) | 模拟 GPU 数据、进程面板、双层工作台与场景交互 |
| [附件](../scripts/test-file-preview-browser.mjs) | 公式、图片缩放、CSV、Excel、ZIP、宽表滚动、拖动调宽和手机预览 |
| [完成提醒](../scripts/test-web-completion-browser.mjs) | 完整 Chromium、模拟推送服务和实际浏览器通知，共 8 项 |

复现时将 `BOJI_PLAYWRIGHT_MODULE` 设为可导出 `chromium` 的 Playwright 模块**绝对路径**。例如在独立的浏览器测试目录安装 Playwright 并准备 Chromium，再在仓库根目录执行以下命令。测试完成提醒时选用完整 Chromium，精简版 headless shell 在本次环境中返回通知权限拒绝。

```sh
node scripts/test-group-collaboration-browser.mjs
node scripts/test-group-model-browser.mjs
node scripts/test-group-status-browser.mjs
node scripts/test-workspaces-browser.mjs
node scripts/test-gpu-browser.mjs
node scripts/test-office-browser.mjs
node scripts/test-file-preview-browser.mjs
node scripts/test-web-completion-browser.mjs
```

### 部署端验收

本轮在本机复现了源码启动和浏览器操作。真实账号授权、付费推理、远端生产 GPU、Docker 容器、外网隧道和 Apple 真机 APNs 投递仍需在对应环境验证。截图使用演示会话和模拟读数，科研数据仅用于演示核验流程。

## 历史记录 · macOS 初版

下面的记录对应早期公开部署，测试项与本轮分别统计。

| 检查 | 已验证结果 |
| --- | --- |
| 应用和网关构建 | 在 Intel Mac、macOS 12.7.6 上使用 Node.js 22.23.5 和 Go 1.26.8 构建应用、网页资源与 Magpie v0.1.1720。TypeScript 类型检查通过。 |
| FRP | 官方 frps 和 frpc 0.70.0 验证了两个配置模板，用测试 TLS 证书建立隧道，转发到本机网页入口。 |
| macOS 开机配置 | 三份生成的 plist 通过 `plutil -lint`，包含 `RunAtLoad`、`KeepAlive` 和普通用户配置。 |
| 浏览器登录 | 浏览器通过本机 HTTPS 测试接入 FRP；未登录 API 返回 `401`，跨站登录返回 `403`，正确登录后获得 Secure、HttpOnly Cookie。 |
| 模型服务与对话 | 通过网页读取、选择并保存两个模型。分别实测回复 `demo-chat` 和 `demo-review`，刷新后对话仍可见。 |

测试使用独立数据目录、真实 FRP 进程和本地模拟模型服务。模型请求全部命中模拟服务。当时的 README 截图取自测试对话。新发布副本的外部 Caddy 部署与托管隧道需按实际域名验收，开机配置在该次只做了配置检查。

```sh
npm run build
npm run build:web
npm run typecheck
npm run docs:check
npm test -- test/token-login.integration.test.ts test/custom-providers.integration.test.ts
```

模型服务集成测试需要先按快速开始编译 Magpie。所选应用、认证、模型服务、连接器、日志脱敏和 README 检查共通过 171 项测试，跳过 4 项。设备连接器中要求 Node.js 24 的安装与运行测试在 Node.js 22 环境跳过。

该次应用发布副本基于 AnyModelBot v0.1.22 的自托管定制源码。Magpie 子模块固定在与该上游版本一致的源码提交。图标和办公室挂画使用本仓库的原创几何图形。[AnyModelBot 上游](https://github.com/modelflare-ai/AnyModelBot/tree/v0.1.22) · [Magpie 源码](https://github.com/yetone/magpie/tree/e4ca47b0f246f76ecf16fef7eb9845026594c9ac)
