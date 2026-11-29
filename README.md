<p align="center">
  <img src="docs/assets/header.svg" alt="Boji Bot · 自托管 AI 网页工作台" width="100%">
</p>

<h1 align="center">Boji Bot</h1>

<p align="center">
  <strong>把 AI 网页工作台部署在自己的电脑上。</strong><br>
  在 Mac mini 运行 Bot，用 FRP 从外网打开网页，在同一窗口配置和切换模型服务。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/status-source%20preview-166b5b" alt="源码预览">
  <img src="https://img.shields.io/badge/Node.js-22.13%2B-49647c" alt="Node.js 22.13 或更新">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-49647c" alt="MIT 许可"></a>
</p>

<p align="center">
  <a href="README_en.md">English</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/DEPLOY.md">FRP 和开机自启</a> ·
  <a href="docs/MODELS.md">模型服务</a> ·
  <a href="ios/README.md">iPhone 客户端</a> ·
  <a href="docs/VALIDATION.md">验证记录</a>
</p>

Boji Bot 基于 AnyModelBot。Bot 和数据留在部署机器上，浏览器负责对话，Magpie 把请求发给所选模型服务。你可以先在家里运行，确认网页能回复后，再接入公网 HTTPS。[上游项目](https://github.com/modelflare-ai/AnyModelBot)

**源码预览。** 这份仓库提供应用源码、依赖锁文件和部署模板。你需要自己的域名或支持 HTTPS 的 FRP 服务，以及模型服务凭据。[已验证的范围](docs/VALIDATION.md)

![网页中切换两个本地模拟模型并收到回复](docs/assets/web-chat.png)

## 这套项目能做什么

| 能力 | 用法 |
| --- | --- |
| **自托管网页 Bot** | 浏览器用访问令牌登录，管理机器人与对话。 |
| **FRP 公网入口** | Mac 只监听本机。通过自建 FRP + Caddy 或支持 HTTPS 的托管隧道访问。 |
| **开机恢复** | macOS 用 launchd 管理 Bot、网页入口与 frpc，进程退出后重新启动。 |
| **自己的模型服务** | 填 API 基址和 Key，读取模型列表，勾选要用的模型。 |
| **对话中切换模型** | 为每个 Bot 设置默认模型，或在对话输入栏切换本会话模型。 |

## 快速开始

### 1. 在 Mac mini 上启动

准备 Git、Node.js 22.13+ 和 Go 1.26.8+。macOS 12 Monterey 使用 Node.js 22 与 Go 1.26.x，Go 1.27 需要 macOS 13。[Go 兼容性说明](https://go.dev/doc/go1.26#ports)

```sh
git clone --recurse-submodules https://github.com/boji1334/boji-bot.git
cd boji-bot
npm ci --ignore-scripts
GOTOOLCHAIN=local npm run build:magpie
npm run build
node deploy/start-bot.mjs
```

在同一台 Mac 打开 [http://127.0.0.1:3600/](http://127.0.0.1:3600/)。首次启动生成访问令牌，保存在 `~/.local/share/boji-bot/ui-token`，仅供管理员登录使用。

### 2. 通过 FRP 打开公网网页

将 FRP 转发到 Mac 的 HTTPS 入口适配器 `127.0.0.1:3609`，并给公网域名启用 HTTPS。自建方案在 VPS 上运行 frps 与 Caddy。托管方案在服务商面板配置网页隧道。按部署指南测试从外网打开登录页，再注册开机服务。[完整部署步骤](docs/DEPLOY.md)

### 3. 添加和选择模型

登录网页，打开 **设置 → 模型服务 → 添加模型服务**。填 API 基址 `https://api.example.com/v1` 和服务商签发的 Key，点击 **读取模型列表**，勾选并保存。回到聊天输入栏选择模型，发送一条短消息验证回复。[模型服务配置](docs/MODELS.md)

## 部署结构

```mermaid
flowchart LR
  Browser["浏览器"] -->|HTTPS| Internet["公网域名与 FRP 服务"]
  Internet -->|FRP 隧道| Entry["Mac mini · 网页入口 3609"]
  Entry --> Bot["网页 Bot 3600"]
  Bot --> Gateway["Magpie"]
  Gateway --> API["所选模型服务"]
  Bot --> Data["本机数据目录"]
```

以只聊天模式开始部署。先确认访问令牌、HTTPS 和模型回复，再为需要执行工具的机器人配置工作区和权限。[部署与权限](docs/DEPLOY.md)

## 文档和验证

| 文档 | 内容 |
| --- | --- |
| [部署指南](docs/DEPLOY.md) | 本机运行、FRP、TLS、launchd、恢复与排查 |
| [模型服务](docs/MODELS.md) | API 基址、接口类型、模型选择和常见问题 |
| [验证记录](docs/VALIDATION.md) | 构建、认证、隧道和本地模拟模型的结果 |
| [数据与隐私](docs/privacy.md) | 数据存放、账户凭据和模型请求 |

## 许可

应用源码沿用 MIT。保留 AnyModelBot 贡献者及 Magpie 的许可和第三方声明。[MIT 许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
