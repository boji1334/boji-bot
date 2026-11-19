# Mac mini 部署与 FRP

这份指南从空的数据目录启动一个网页 Bot，再通过 FRP 和 HTTPS 对外提供登录页。命令里的域名、文件和端口是示例，按自己的环境替换。

## 1. 启动本机 Bot

从仓库根目录执行 [快速开始](../README.md#快速开始)。启动器在 `127.0.0.1:3600` 提供本机网页。它在第一次运行时创建 `~/.local/share/boji-bot/ui-token`，后续沿用同一令牌。通过这个文件读取访问令牌，在本机登录页粘贴即可。

```sh
cat "$HOME/.local/share/boji-bot/ui-token"
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3600/amb/api/status
```

第二条命令应返回 `401`。验证本机网页能够登录后，再打开隧道。数据目录通过 `AMB_DATA_DIR` 指定，初始部署建议使用空目录。

## 2. 配置 HTTPS 与 FRP

访问路径为 **浏览器 → 公网 HTTPS → frps → frpc → Mac 的网页入口**。网页入口核对公网 Host 与 Origin，并转发给要求访问令牌的 Bot。

在 Mac 的另一个终端用自己的公网网址启动入口，端口号是网址的一部分。

```sh
BOJI_PUBLIC_ORIGIN=https://bot.example.com node deploy/https-entry.mjs
```

### 自建 frps 和 Caddy

1. 将 `bot.example.com` 和 `tunnel.example.com` 解析到 VPS。为 Caddy 开放 TCP 80、443。为 frpc 到 frps 的连接开放 TCP 7000。网页转发端口 13600 由 frps 绑定在 VPS 回环地址。
2. 在 VPS 生成 frps 的 TLS 证书。将下面的 `tunnel.example.com` 换成实际 FRP 服务端域名。证书私钥留在 VPS，公开证书 `frps.crt` 复制到 Mac。

```sh
sudo install -d -m 700 /etc/frp/tls
sudo openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 365 \
  -subj '/CN=tunnel.example.com' \
  -addext 'subjectAltName=DNS:tunnel.example.com' \
  -keyout /etc/frp/tls/frps.key -out /etc/frp/tls/frps.crt
sudo chmod 600 /etc/frp/tls/frps.key
```

3. 以 [frps 示例](../deploy/frp/frps.example.toml) 和 [frpc 示例](../deploy/frp/frpc.example.toml) 为模板分别生成本地配置。两端用同一个随机 FRP token，例如用 `openssl rand -hex 32` 生成；客户端填证书的 Mac 路径，域名与证书保持一致。保存权限设为 `600`。
4. 在 VPS 安装 frps，在 Mac 安装同一版本、与 CPU 和系统匹配的 frpc。分别执行 `frps verify -c frps.local.toml` 和 `frpc verify -c frpc.local.toml`，然后用 `frps -c frps.local.toml` 与 `frpc -c frpc.local.toml` 启动。让 frps 的启动用户拥有读取证书、私钥和配置的权限。[官方发布包](https://github.com/fatedier/frp/releases)
5. 在 VPS 将 [Caddy 配置示例](../deploy/frp/Caddyfile.example) 中的域名替换成自己的网页域名，用 `caddy validate --config /etc/caddy/Caddyfile` 检查配置，再启动或重载 Caddy。DNS 和 80/443 可用时，Caddy 会申请 HTTPS 证书。[安装 Caddy](https://caddyserver.com/docs/install)

VPS 上长期运行时，可使用 [frps 的 systemd 示例](../deploy/frp/frps.service.example)。安装前为 `frp` 用户配置读取权，并按实际路径修改 `ExecStart`。浏览器到 Caddy 是 HTTPS，frpc 到 frps 的连接单独使用 TLS 并校验服务端证书。

### 使用 SakuraFrp 等托管服务

在服务商面板创建支持 HTTPS 的网页入口，将本地目标设成 **127.0.0.1:3609**。按服务商要求配置域名和证书，使用面板提供的客户端及隧道配置。把实际访问地址（含端口时包含端口）填入 `BOJI_PUBLIC_ORIGIN`。入口要求服务商转发原始 Host；Host 被改写时需在服务商处关闭改写。

如果服务只提供 TCP 端口，可以让该端口透传独立的 TLS 终止服务。浏览器应始终打开 `https://` 地址。访问令牌填在登录表单里。

## 3. 验证公网网页并选模型

用手机蜂窝网络或另一处网络打开实际 HTTPS 入口。应先看到访问令牌登录页；无令牌请求 `/amb/api/status` 应返回 `401`。登录后，在 [模型服务](MODELS.md) 添加自己的 API 并发一条消息。确认浏览器能收到流式回复，刷新后仍能打开该对话。

## 4. 设置开机运行

先结束上述前台运行的 Bot、网页入口和 frpc，释放端口。在仓库根目录，以运行 Bot 的普通 macOS 用户生成三份 LaunchDaemon 配置。下面的 frpc 路径和配置替换成自己的实际位置。

```sh
BOJI_DATA="$HOME/.local/share/boji-bot"
AMB_DATA_DIR="$BOJI_DATA" node deploy/macos/render-launchd.mjs \
  https://bot.example.com /usr/local/bin/frpc "$HOME/.config/frp/frpc.local.toml"

for part in app entry frpc; do
  name="org.bojibot.$part.plist"
  source_file="$BOJI_DATA/launchd-local/$name"
  plutil -lint "$source_file" || break
  sudo install -o root -g wheel -m 644 "$source_file" "/Library/LaunchDaemons/$name" || break
  sudo launchctl bootstrap system "/Library/LaunchDaemons/$name" || break
done
```

配置使用 `RunAtLoad` 和 `KeepAlive`。服务以所选普通用户运行，开机时由 macOS 启动，无需登录桌面。首次设置后检查 `launchctl print system/org.bojibot.frpc` 和 `launchctl print system/org.bojibot.app`，日志在数据目录的 `logs/`。

如果修改了端口，`AMB_UI_PORT` 决定 Bot 的本机端口，`BOJI_ENTRY_PORT` 决定网页入口端口。让 frpc 的 `localPort` 和后者一致，并在运行启动器和生成服务时使用相同设置。

编辑参数后如果要替换已注册的配置，先检查现有服务，将服务 `bootout` 后再更新对应 plist 并 `bootstrap`。改动会短暂断开网页，请保留本机管理途径。

如需无人值守，分别检查 macOS 的自动睡眠、恢复供电自动开机和磁盘解锁条件。托管隧道还依赖服务商节点、订阅有效期与网络状态。

## 5. 常见问题

| 现象 | 检查 |
| --- | --- |
| 域名打不开 | 检查 DNS、Caddy 证书、frps 和 frpc 在线状态。 |
| 网页入口报 `403` | 对照浏览器地址栏与 `BOJI_PUBLIC_ORIGIN`，包括端口。检查 FRP 和反代是否保留 Host。 |
| 网页入口报 `502` | 本机先访问 `127.0.0.1:3600`，再查入口的 launchd 日志。 |
| 无令牌时 API 没返回 `401` | 先修正 Bot 启动方式和隧道目标，再启用公网入口。 |
| 有登录页，聊天没有回复 | 在网页验证模型服务 Key、基址、接口类型和模型额度。 |

用于远程管理的 SSH 建议作为独立入口，用密钥和独立访问限制保护。Bot 工作区工具按需开启，仅给所需目录。网页访问令牌相当于该 Bot 实例的管理员权限。
