# 验证记录

| 检查 | 已验证结果 |
| --- | --- |
| 应用和网关构建 | 在 Intel Mac、macOS 12.7.6 上使用 Node.js 22.23.5 和 Go 1.26.8 构建应用、网页资源与 Magpie v0.1.1720。TypeScript 类型检查通过。 |
| FRP | 官方 frps 和 frpc 0.70.0 验证了两个配置模板，用测试 TLS 证书建立隧道，转发到本机网页入口。 |
| macOS 开机配置 | 三份生成的 plist 通过 `plutil -lint`，包含 `RunAtLoad`、`KeepAlive` 和普通用户配置。 |
| 浏览器登录 | 浏览器通过本机 HTTPS 测试接入 FRP；未登录 API 返回 `401`，跨站登录返回 `403`，正确登录后获得 Secure、HttpOnly Cookie。 |
| 模型服务与对话 | 通过网页读取、选择并保存两个模型。分别实测回复 `demo-chat` 和 `demo-review`，刷新后对话仍可见。 |

测试使用独立数据目录、真实 FRP 进程和本地模拟模型服务。模型请求全部命中模拟服务。README 截图取自测试对话。新发布副本的外部 Caddy 部署与托管隧道需按实际域名验收，开机配置在本轮只做了配置检查。

```sh
npm run build
npm run build:web
npm run typecheck
npm run docs:check
npm test -- test/token-login.integration.test.ts test/custom-providers.integration.test.ts
```

模型服务集成测试需要先按快速开始编译 Magpie。所选应用、认证、模型服务、连接器、日志脱敏和 README 检查共通过 171 项测试，跳过 4 项。设备连接器中要求 Node.js 24 的安装与运行测试在 Node.js 22 环境跳过。

应用发布副本基于 AnyModelBot v0.1.22 的自托管定制源码。Magpie 子模块固定在与该上游版本一致的源码提交。图标和办公室挂画使用本仓库的原创几何图形。[AnyModelBot 上游](https://github.com/modelflare-ai/AnyModelBot/tree/v0.1.22) · [Magpie 源码](https://github.com/yetone/magpie/tree/e4ca47b0f246f76ecf16fef7eb9845026594c9ac)
