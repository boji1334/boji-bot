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

## GPU

公开版可以直接在主站上启用只读 GPU 监控。访问路径为 **已登录浏览器 → Bot 的 GPU 状态接口 → SSH 采样器 → Linux 训练机**。内置模式复用网页访问令牌和 HTTPS 路由。

### 1. 核对训练机

使用能查看目标进程的普通账号，确认机器上有 Python 3、可读的 `/proc` 和工作正常的 `nvidia-smi -q -x`。向机器管理员核对 SSH 主机公钥。配置字段 `hostKeySha256` 使用**服务器主机公钥二进制内容的 SHA-256 十六进制摘要**，长度 64。对管理员提供的、公钥格式为 OpenSSH 的文件可这样计算。

```sh
node -e "const fs=require('node:fs'),c=require('node:crypto');const b=fs.readFileSync(process.argv[1],'utf8').trim().split(/\s+/)[1];console.log(c.createHash('sha256').update(Buffer.from(b,'base64')).digest('hex'))" ssh_host_ed25519_key.pub
```

选用与连接实际协商一致的主机密钥。普通 `ssh-keygen -lf` 输出中的 `SHA256:` 字符串用的是另一种编码。

### 2. 写入私有数据目录

在 `AMB_DATA_DIR` 下创建 `remote-terminal.json`，使用自己的主机、账号、端口、摘要与凭据。使用私钥时，`privateKey` 的值为私钥内容，换行按 JSON 规则转义。也可以用 `password` 字段配置密码。以下值均为示例。

```json
{
  "host": "gpu.lab.example",
  "port": 22,
  "username": "research",
  "hostKeySha256": "<64-hex-digits>",
  "privateKey": "<private-key-content>"
}
```

该文件仅供 Bot 运行账号读取。macOS 或 Linux 上用 `chmod 600` 设置，Windows 上限制数据目录访问控制列表。若同一机器另有备用地址，可添加 `gpuFallbackHost`，两个入口需匹配同一主机密钥、端口与账号。此配置用于采样，执行工作区在网页的「工作区与设备」里独立绑定。

### 3. 启动和验证

先停止之前的本机进程，再带上原有的执行引擎选项和以下变量启动。

```sh
AMB_GPU_MONITOR=1 node deploy/start-bot.mjs
```

PowerShell 使用下面的写法。

```powershell
$env:AMB_GPU_MONITOR = "1"
node deploy/start-bot.mjs
```

- 打开「远程算力终端」或 `/#/terminal`，检查更新时间、显卡数和进程表。已登录的同源浏览器可以读取 `/amb/api/gpu/status`。内置采样器要求配置访问令牌，未登录时状态请求返回 `401`。
- `unconfigured` 表示配置缺失或格式有误。`retrying` 时核查网络、身份和主机密钥。`stale` 表示最近的样本已过期。更换配置后重启采样进程。
- 如需让任务规划读取采样快照，可令 `AMB_GPU_CACHE_DIR` 指向仅服务账号可读写的目录。规划器核对主机身份和时间，超过 75 秒的快照将被忽略。
- 采样器仅在同一系统账号的进程中查找 `LC_BOJI_GPU` 标记。SSH、调度器、容器或进程管理器可能过滤环境变量。标记未传入时只能按账号识别。该标记用于显示归属，身份认证依赖独立的登录和 SSH 配置。
- 使用 launchd 时，在生成 plist 前设置相同的 `AMB_GPU_MONITOR` 和可选缓存目录。Docker Compose 使用服务目录的 `.env` 设置 `AMB_GPU_MONITOR=1`，把主机配置放在持久化的 `data/` 下。

<img src="assets/screenshots/gpu-dark.webp" width="100%" alt="远程算力终端中的 GPU 指标和按 Bot 标记的进程表">

### 独立采样服务

已有独立监控进程的部署可以用 `node dist/src/web/gpu-server.js`。显式传入与主站一致的 `AMB_DATA_DIR`、精确的 `AMB_GPU_ORIGIN` 和可选的 `AMB_GPU_PORT`（默认 `3603`，回环监听）。在自己的反代中仅将 `/amb/api/gpu/status` 转发至该服务，保留 Cookie 和正确的 Origin。仓库的默认 HTTPS 入口将流量发给主站，因此直接使用前面的内置模式最简便。两种模式选一种即可。

## 启动参数速查

| 参数 | 默认或示例 | 用途 |
| --- | --- | --- |
| `AMB_DATA_DIR` | `~/.local/share/boji-bot` | 源码启动器的持久化数据目录。指定时使用绝对路径 |
| `AMB_UI_PORT` | `3600` | Bot 网页服务端口 |
| `BOJI_ENTRY_PORT` | `3609` | 本机 HTTPS 入口适配器端口 |
| `BOJI_PUBLIC_ORIGIN` | `https://bot.example.com` | 公网入口核验的源，包含非标准端口，末尾省略斜杠 |
| `AMB_MAGPIE_BIN` | 自动寻找构建产物 | 受管模型网关二进制路径 |
| `AMB_MAGPIE_BASE_URL` | 外部 API 基址 | 设置后走外部网关，密钥用 `AMB_MAGPIE_API_KEY` |
| `AMB_DEFAULT_MODEL` | 目录中的模型 ID | 缺省对话模型 |
| `AMB_AGENT` | 启动器为 `off` | 设为 `dsh` 后启用执行能力 |
| `AMB_AGENT_ENGINE` | `dsh` | 设为 `codex` 使用原生 Codex 引擎 |
| `AMB_ANTIGRAVITY_BIN` / `AMB_GROK_BIN` | CLI 的绝对路径 | 账号对话适配器，服务进程需有执行权限 |
| `AMB_GPU_MONITOR` | 关闭 | 设为 `1` 在主站开启只读 GPU 采样 |
| `AMB_WEB_PUSH_SUBJECT` | 项目联系地址 | Web Push 的站点或邮件联系地址 |

launchd 的环境来自生成的 plist。自定义 CLI 路径等额外变量可以放进服务管理器的私有配置中。只有启动器会自动读取 `ui-token` 并强制回环监听，直接执行 `npm start` 使用 [应用配置](../src/config.ts) 的默认项。容器采用独立的端口映射和目录，详见 [容器部署](../deploy/server/README.md)。

## 本地听写与网页提醒

- 在应用目录执行 `npm run prepare:voice`。首次准备从指定版本的 sherpa-onnx 发布包读取 SenseVoiceSmall，按固定 SHA-256 校验，生成 `ui/voice/v2/model/`。构建机需要联网和带 bzip2 支持的 tar。`npm run build:web` 也会执行该步骤。
- 识别在浏览器中完成。首次听写需要将模型分块载入浏览器。打开 HTTPS 站点或本机回环地址，授予麦克风权限。浏览器须支持 Worker、WebAssembly 与 AudioWorklet。
- 先在输入框输入 @ 提及，再点麦克风。可以在转写期间修改文字，也可停止后核对标点和专业词。点击发送时会先处理尾段语音。
- 手机端按引导启用完成提醒。iPhone 浏览器先将站点加入主屏幕，再从图标进入提醒设置并发送测试通知。浏览器订阅和 iPhone 客户端的 APNs 配置相互独立。[移动端配置](../ios/README.md)

## 升级、备份与恢复

1. 记录部署版本、原始启动参数、子模块版本和正在执行的任务。核对原队列作业号与最新检查点，选择适合停机的窗口。
2. 停止写入后，备份整个数据目录和额外挂载的工作区。主数据库为 `anymodel.db`。备份还包含网关配置、会话附件、登录凭据和通知状态，需按私有数据保管。
3. 执行 [源码更新](../README.md#更新与验证)。核对服务端使用的 Node、Go、CLI 和 DSH 运行时。若 Git 工作树有本地修改，先保存这些改动。
4. 按原配置启动，先验收未登录返回 `401`、登录后能读历史、工作区路径正确，再检查模型、附件和后台任务。恢复训练前用远程作业 ID 确认已有任务。
5. 回滚时使用对应提交、子模块和升级前的匹配数据副本。先在隔离目录验证，再切换实际部署。凭据与运行数据始终保存在代码仓库外。
