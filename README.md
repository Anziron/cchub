# cchub

在自己的服务器上跑 Claude Code 长任务，用桌面端和手机端查看进度、审批和回答提问。任务在服务器上持续运行，关掉电脑也不会中断；需要你决定时才通知你。

- **`hubd`**：服务器上的常驻服务，用 systemd 托管官方 `claude` CLI 进程。
- **桌面端 / 手机端**：对话、查看进度、审批，断线后自动补齐消息。

## 功能

- 会话独立于桌面端运行，断线或重启 `hubd` 都不影响正在执行的任务
- 审批、提问、方案确认以卡片显示，并发送系统通知
- 会话按设备和项目分组，可切换模型和推理强度，支持 `/` 命令
- 输入框里可以粘贴截图，随消息一起发给 Claude
- 显示上下文占用、5 小时和每周额度，以及按模型、项目统计的使用情况
- 后台任务面板：查看状态和输出，可单独停止
- 项目可以在其他设备上（经 sshfs 挂载），设备离线时会提示
- 占用资源少：`hubd` 常驻约 5～10MB

## 安装

需要：一台 Linux 服务器（systemd），装好并登录 `claude` CLI，建议装 Tailscale。

以 root 运行：

```bash
curl -fsSL https://github.com/Anziron/cchub/releases/latest/download/install-server.sh | bash -s -- --allow <你的 Tailscale 账号>
```

脚本会安装 `hubd` 和使用情况统计命令，写好 systemd 服务（默认监听本机 Tailscale 地址的 7878 端口，`--listen` 可改）并启动。升级时运行同一条命令，不用加 `--allow`。

然后从 [Releases](https://github.com/Anziron/cchub/releases) 下载桌面端 `cchub-windows.exe` 或手机端 `cchub.apk`，首次打开时填服务器的 Tailscale 地址（改过端口时写成 `IP:端口`）。升级桌面端前先从托盘菜单退出旧版本。

## 安全须知

- `hubd` 以运行它的用户身份启动 `claude`，能连上它的人就能操作服务器上的文件和命令。
- 只监听回环或 Tailscale 地址，不要用反向代理暴露到公网；监听 Tailscale 地址时必须设置 `HUBD_ALLOWED_USERS`。
- 会话目录保存完整的对话日志，注意目录权限。
- 桌面端和手机端把打开过的会话内容明文缓存在本机（Windows 默认在 `%LOCALAPPDATA%\dev.anziron.cchub\cache`），和别人共用这台设备时注意；设置里的「本机缓存」可以清空、改位置和上限。粘贴发出的截图另存一份在 WebView 的本地存储里（最多 200MB，不随缓存改位置），清空缓存时一起删掉。

## 配置

`hubd` 只读环境变量（写在 systemd 服务文件里），带任何参数都不启动：`hubd --help` 显示说明，`hubd --version` 显示是哪次构建。

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `HUBD_LISTEN` | `127.0.0.1:7878` | 监听地址，只允许回环或 Tailscale 地址 |
| `HUBD_ALLOWED_USERS` | 空 | 允许连接的 Tailscale 账号，逗号分隔；监听 Tailscale 地址时必填 |
| `HUBD_ALLOWED_NODES` | 空 | 只放行这些设备（Tailscale 后台显示的设备名），逗号分隔；空表示只看账号 |
| `HUBD_STATE_DIR` | `/var/lib/hubd` | 会话目录 |
| `HUBD_RETENTION_DAYS` | `7` | 进程已结束的会话日志保留天数 |
| `HUBD_CLAUDE_CMD` | `claude -p …` | 启动命令。要用 API Key 时在 `hubd` 的环境里设置 `ANTHROPIC_API_KEY` |
| `HUBD_SESSION_MEMORY_MAX_MB` | `600` | 每个会话的内存上限，`0` 表示不限 |
| `HUBD_MIN_AVAILABLE_MB` | `100` | 可用内存低于此值时不启动新会话，`0` 表示不检查 |
| `HUBD_IDLE_MINUTES` | `10` | 会话空闲这么久就结束进程，下次发消息自动恢复；`0` 表示不回收 |
| `HUBD_WORKSPACE_CMD` | `cc-workspace` | 工作区命令，见下 |
| `HUBD_USAGE_CMD` | `cchub-usage` | 使用情况统计命令，为空时关闭。折算费用用的标价由它每天从 Anthropic 官方价目页取一次，取不到就用上次的 |
| `HUBD_BOTS_DIR` | 空 | bot 对话的目录（绝对路径），见下；为空时没有 bot |

### 工作区命令

新建会话时浏览、挂载其他设备的目录，要自己提供一个命令（本仓库不含实现）。没有它也能用：“选择工作区”里可以直接浏览服务器本机的目录。

| 子命令 | 输出 |
|---|---|
| `devices` | 每行一个设备名 |
| `ls <设备> [路径]` | 第 1 行当前路径，第 2 行上一级，之后每行一个子目录的完整路径 |
| `status` | 每行 `设备<Tab>系统<Tab>online 或 offline`，系统可留空 |
| `mount <设备> <路径>` | 服务器上的路径 |
| `ensure <服务器上的路径>` | 不用输出；确认这个目录还挂着，没挂上就补挂，成功时退出码为 0。启动会话前和打开会话发现目录不通时调用 |

失败时退出码非 0，stderr 的最后一行会作为原因显示给用户。

### bot 对话

`HUBD_BOTS_DIR` 指向一个由 bot 服务维护的目录时，界面多出 bot 对话：每个 bot 一份只追加的对话日志，`hubd` 跟读它，你说的话和点的按钮由 `hubd` 写进那个 bot 的收件目录，bot 服务取走处理。`hubd` 不解析对话内容，也不连 bot 服务。

```text
.alive        bot 服务定时碰一下；超过 60 秒没动，界面提示 bot 服务停了（发的话照样收下）
<bot>/title   显示名，一行
<bot>/out     对话日志，一行一个 JSON 对象；整理时整份换成新文件
<bot>/in/     收件，hubd 写 <毫秒>-<编号>.json
```

行和收件的格式（“bot 目录约定 v1”，只加不改）见 `testdata/bots/` 的样本和 `schema.json`，收件的写法见 `server/src/bots.rs` 开头。

### 网络慢

服务器在海外、到设备的延迟高且有丢包时，Linux 默认的 cubic 拥塞控制会把速度压得很低，打开长会话要几十秒。改用 BBR 通常能快一个数量级（实测跨洋线路从约 16KB/s 提到约 300KB/s）：

```bash
echo tcp_bbr > /etc/modules-load.d/bbr.conf
echo 'net.ipv4.tcp_congestion_control = bbr' > /etc/sysctl.d/90-bbr.conf
modprobe tcp_bbr && sysctl -p /etc/sysctl.d/90-bbr.conf
```

已建立的连接不受影响，客户端重连后生效。

## 许可证

[MIT](LICENSE)。本项目与 Anthropic 没有关联。
