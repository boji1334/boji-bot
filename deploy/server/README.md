# Linux 容器部署

准备 Docker、Compose 和带 Magpie 子模块的源码。容器使用普通用户运行，配置和对话保存在宿主数据目录。

在仓库根目录执行：

```sh
git submodule update --init
docker build -f deploy/server/Dockerfile -t boji1334yd-bot:server .
sudo install -d -o 1000 -g 1000 -m 700 deploy/server/data
docker compose -f deploy/server/compose.yaml up -d
docker compose -f deploy/server/compose.yaml ps
```

默认入口为服务器的 `127.0.0.1:13600`。本地电脑可通过 SSH 访问：

```sh
ssh -NT -L 13600:127.0.0.1:13600 YOUR_USER@YOUR_SERVER
```

打开 `http://127.0.0.1:13600/`。首次启动的网页访问令牌保存在服务器的 `deploy/server/data/ui-token`；按 [模型服务](../../docs/MODELS.md) 添加 API 和选择模型。备份数据目录时使用私有存储。

首次容器构建需要访问依赖仓库。Compose 使用随附的 seccomp 配置支持 bubblewrap；附带的原始设定针对 Linux 容器，Mac mini 的原生部署见 [部署指南](../../docs/DEPLOY.md)。
