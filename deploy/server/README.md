# Boji Bot · Linux 容器部署

[项目首页](../../README.md) · [模型服务](../../docs/MODELS.md) · [GPU 与备份](../../docs/DEPLOY.md#gpu) · [验证记录](../../docs/VALIDATION.md)

适用于已有 Docker Engine 和 Docker Compose 的 Linux 主机。镜像包含 Node.js、Magpie、DSH、原生 Codex、网页资源和听写资源。首次构建需要访问基础镜像、Go 模块、npm 和语音资源的下载站点。构建过程见 [Dockerfile](Dockerfile)。

## 1. 构建镜像

在仓库根目录执行。构建上下文为整个源码目录，Magpie 来自子模块。使用 GitHub ZIP 时，先按[快速开始](../../README.md#快速开始)中的 ZIP 步骤补齐 `vendor/magpie` 并核对版本，然后从下方的 `docker build` 开始。

```sh
git submodule update --init --recursive
docker build -f deploy/server/Dockerfile -t boji1334yd-bot:server .
```

## 2. 准备独立数据目录

在同一台主机准备部署目录。将 [compose.yaml](compose.yaml) 和 [seccomp-bwrap.json](seccomp-bwrap.json) 一起复制过去，容器使用 UID 1000 的 `node` 用户运行。下例以新实例为例。

```sh
mkdir -p "$HOME/boji-server"
cp deploy/server/compose.yaml deploy/server/seccomp-bwrap.json "$HOME/boji-server/"
cd "$HOME/boji-server"
sudo install -d -m 700 -o 1000 -g 1000 data
docker compose config --quiet
docker compose up -d
docker compose ps
docker compose logs --tail 80 bot
```

Compose 将 `./data` 挂载为 `/data`，保存令牌、数据库、网关配置、工作区与通知状态。已有实例请核对目录位置、所有者和备份。配置启用了 `init`、退出重启策略和日志轮换，默认上限为 1.5 CPU、1536 MiB 内存。多个运行时同时工作时，按宿主机容量和实际峰值调整。

## 3. 登录和验证

默认映射为服务器的 `127.0.0.1:13600` 到容器的 `3600`。镜像健康检查在容器内带令牌访问 `/amb/api/status`。在服务器部署目录内验证未登录请求返回 `401`，并在自己的终端读取登录令牌。

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:13600/amb/api/status
docker compose exec -T bot cat /data/ui-token
```

远程使用时，在个人电脑上建立 SSH 转发，替换下面的用户名和主机名，保持该窗口运行。

```sh
ssh -N -L 127.0.0.1:13600:127.0.0.1:13600 researcher@server.example.org
```

打开 [本机转发入口](http://127.0.0.1:13600/)，在登录表单中输入令牌。刷新后应能继续访问。进入「设置 → 模型服务」，读取并启用可用模型，发送简短测试消息。若需要多个设备访问，可在回环端口前配置 HTTPS 反向代理，保留 Host、Cookie 和事件流。访问令牌具有管理权限，应保存在私有位置。

## 4. 可选设置

在部署目录创建私有 `.env` 文件。只有要覆盖默认值的项目需要写入。修改后运行 `docker compose up -d`，再检查服务健康状态。

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `BOJI_IMAGE` | `boji1334yd-bot:server` | 选择镜像标签，便于按部署版本回滚 |
| `BOJI_UI_BIND` | `127.0.0.1` | 设置宿主机监听地址 |
| `AMB_AGENT_ENGINE` | `codex` | 选择原生 Codex 或 `dsh` 执行引擎 |
| `AMB_GPU_MONITOR` | `0` | 设为 `1` 后启用内置只读 GPU 接口 |
| `AMB_WEB_PUSH_SUBJECT` | 应用默认值 | 推送服务使用的联系地址 |

- **远程 GPU** 按 [GPU 指南](../../docs/DEPLOY.md#gpu) 准备 `data/remote-terminal.json`。确保运行用户能读取密钥，容器网络能访问训练机。使用绝对路径时按容器内的路径填写。
- **工作区** 默认使用容器中的目录。访问其他设备需要在应用中建立连接并确认目标目录。先执行只读检查，再分派写操作。
- **账号登录** Antigravity 和 Grok Build 模式要求运行服务的用户能调用相应 CLI。自建镜像添加这些程序时，同时安排账号状态持久化。原生 Codex 可用 `docker compose exec bot codex --version` 核对。
- **操作隔离** Compose 使用配套的 seccomp 配置和 `systempaths=unconfined`，为 bubblewrap 提供命名空间及挂载所需的系统调用。命令执行依赖主机内核和容器策略。遇到权限错误时核对用户命名空间、挂载权限和日志。

## 5. 升级和恢复

1. 记录当前镜像 ID 和 Git 提交，检查活动任务及外部作业号。可以先给运行中的旧镜像添加单独的回滚标签。
2. 在源码目录同步 `master` 和子模块，使用新标签构建镜像。构建成功后再安排切换。
3. 在部署目录执行 `docker compose stop bot`。备份整个 `data/`、私有配置及额外挂载的工作区，确认备份可读。
4. 在 `.env` 指定新 `BOJI_IMAGE`，执行 `docker compose up -d`。依次验证健康状态、历史会话、附件、模型和任务恢复情况。
5. 回退时使用原镜像和升级前匹配的数据副本。先在独立位置验证副本，保留切换后产生的数据供核对。

## 排查

| 现象 | 检查 |
| --- | --- |
| 构建找不到 Go 模块或 Magpie 源码 | 检查子模块初始化和构建上下文是否为仓库根目录 |
| 写入 `/data` 被拒绝 | 运行 `docker compose exec bot id`，核对宿主机目录 UID 和挂载目标 |
| 服务健康但浏览器打不开 | 核对 SSH 转发、本地端口占用和 Compose 端口绑定 |
| 登录后模型列表为空 | 从容器侧检查网关基址、DNS 和账号授权 |
| 代理进程频繁退出 | 检查 `docker stats --no-stream`、内存限制、引擎日志和实际设备连接 |
