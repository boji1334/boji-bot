# Boji Bot · iPhone 客户端

iOS 17.2 起可用。客户端在 `WKWebView` 中打开 `https://bot.boji1334.com/`，复用 Mac mini 上的正式 Web 界面和鉴权。用同一账号登录即访问同一套 Bot、单聊、群聊和会话记录；网页功能上线后，不必仅为这些网页改动重新发布 App。App 与 Safari 的登录存储分开，首次打开需要登录。执行、数据保存与备份仍由服务器负责。

原生客户端提供网络失败重试、站内附件下载到 iOS 分享面板，以及把外部网页交给系统浏览器。站内附件上传继续使用 iOS 文件/照片选择器。App 不包含服务端、凭据、离线会话库或后台执行器。不绕过 HTTPS 或服务器的登录、Origin 校验。

## GitHub Actions 打包

1. 在仓库的 **Actions → Build Boji Bot for iOS → Run workflow** 选择 `master` 并运行。
2. 从该次运行的 **Artifacts** 下载 `BojiBot-iOS-unsigned`。解压后得到 `BojiBot-0.1.0-unsigned.ipa` 和 SHA-256 文件。
3. 这是未签名的 iPhone arm64 构建产物，不能直接安装。要在 iPhone 上安装，需要用 Apple 开发签名（例如 Xcode 连接已登记设备）或按 Apple 分发要求签名并走 TestFlight。仓库刻意不保存任何签名密钥或描述文件。

本机开发：在支持所需 iOS SDK 的 macOS Xcode 中打开 `BojiBot.xcodeproj`，选 `BojiBot` 和 iPhone 模拟器即可运行；连接真机前在 **Signing & Capabilities** 中选自己的开发团队。

## 验证范围

Actions 检查 HTTPS 同源导航与附件文件名规则、编译并校验 arm64 IPA，再在 iPhone 模拟器中安装并打开公网登录页。CI 不使用正式账号，也不会发送消息或运行 Bot。

登录后的真机验收：登录和冷启动后的状态、单聊和群聊 `@`、流式回复和返回前台后的重连、键盘、消息编辑、图片/文件上传，以及 `.xlsx` 和 PDF 的预览、下载到“文件”。这些功能共用网页实现，但实际表现仍需用 iPhone 验证；不承诺离线聊天、后台长连接或系统通知。

## 更新记录

- `0.1.0`：加入 iPhone 客户端、猫头像、同源会话与附件保存，以及 GitHub Actions 手动打包和模拟器检查。Mac mini 的运行和备份保持原状。
