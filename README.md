# Herdr Smart Notify

一个面向 Herdr Core / Herdr Desktop 的 AFK 智能通知项目。它不依赖某个 Agent 的 Hook；当 Claude Code、Codex、OpenCode 等会话在 Herdr 中报告状态时，按 Mac 活动状态决定是否发送 Bark / ntfy 通知。

> v0.2.0-preview：双运行模式源码及模拟测试。尚未在实际 macOS、Herdr Desktop 和 iOS 上完成端到端验证。

## 目录

```text
bin/herdr-smart-notify # CLI：查询和切换运行端
src/
  gateway.py         # 独立网关：Herdr Core events.subscribe
  mod/
    mod.json         # Herdr Desktop Mod 声明
    main.js          # 原生面板、状态观察、推送
    policy.js        # Mod 状态机（纯 JS）
config.example.json  # 两种运行方式共享配置
config.schema.json   # 编辑器补全和校验规则
scripts/             # 安装、launchd 注册和卸载
tests/              # Python / JavaScript 状态机测试
```

## 两种运行方式

| | Gateway | Desktop Mod |
|---|---|---|
| 位置 | `src/gateway.py` | `src/mod/` |
| 数据 | `hc connect` + `events.subscribe` | Herdr `agents()` |
| 依赖 | Python 3.9+、hc | Herdr Desktop 内置 JS API |
| Desktop 完全退出 | 可以继续运行 | 不可以 |
| 当前会话焦点 | 不可见 | 可用于取消已查看的完成通知 |
| macOS 自动启动 | launchd | 随已显示过的布局 Mod |

`runtime` 只选 `gateway` 或 `mod`，不要同时启用两者，也不要同时使用其他重复推送的插件。两种模式共享 `~/.config/herdr-smart-notify/config.json` 和 `mode`，各自具有独立的状态机，当前不跨进程共享去重记录。两端在每次推送前复查 runtime；已发出的 HTTP 请求无法撤回。一个尚未解决的 Blocked 事件可能在切换或重启后再次通知。

## Runtime 命令

首次安装任一运行端时会安装 CLI，也可独立安装/升级：

```bash
bash scripts/install-bin.sh
export PATH="$HOME/.local/bin:$PATH" # 如尚未加入 PATH，可写入 ~/.zshrc
herdr-smart-notify runtime          # 查询：gateway 或 mod
herdr-smart-notify runtime gateway  # 选择独立网关
herdr-smart-notify runtime mod      # 选择 Desktop Mod
```

命令只原子更新共享配置的 `runtime`，保留推送凭证和其他字段，不修改 Auto/Desktop/Mobile 模式。CLI 需要 Python 3.9+；纯 Mod 运行本身仍不需要 Python。

安装两个运行端并让 LaunchAgent 常驻后，无需手工重启：选择 `mod` 时 Gateway 结束 Core 订阅进入待机，选择 `gateway` 时自动重新订阅；已加载的 Mod 根据配置自动启停通知。切换在各自下一次配置读取时生效，通常数秒。命令不会安装或启动未运行的组件，也不会打开 Herdr Desktop；Mod 必须已加载。若仅使用 Mod，无需安装 Gateway。已安装旧版的用户须更新两端源码后才能使用 Gateway 待机/恢复能力。

## 初始化配置

```bash
mkdir -p ~/.config/herdr-smart-notify
chmod 700 ~/.config/herdr-smart-notify
# 仅首次创建，避免覆盖现有配置
(umask 077; cp -n config.example.json ~/.config/herdr-smart-notify/config.json)
chmod 600 ~/.config/herdr-smart-notify/config.json
nano ~/.config/herdr-smart-notify/config.json
```

新安装的配置已引用 [JSON Schema](https://raw.githubusercontent.com/aceHubert/herdr-smart-notify/main/config.schema.json)。已有配置只需在 `~/.config/herdr-smart-notify/config.json` 的开头 `{` 后加入下面这行，即可在 VS Code 等支持 JSON Schema 的编辑器中获得字段补全、中文说明和错误提示。

```jsonc
  "$schema": "https://raw.githubusercontent.com/aceHubert/herdr-smart-notify/main/config.schema.json",
```

只有编辑器需要下载 Schema。Gateway、Mod 和 CLI 均可在没有 `$schema` 的情况下读取配置。

Bark：iPhone 安装 Bark 并允许锁屏通知，把设备 Key 填入 `device_key`。ntfy：将 `provider` 改为 `ntfy` 并填写 `topic`（建议使用认证保护），可选 `token` 和 HTTPS `server`。不要把真实凭证提交到 GitHub。

默认策略：90 秒 AFK、锁屏立即允许推送（尽力检测）、完成事件只通知工作至少 300 秒的任务、完成通知 300 秒后过期，未解决的 Blocked/Error 无限期暂存。`attention_ttl_seconds: 0` 表示不限时。`events` 可选 blocked/done/error。`Working → Idle` 也可能是完成。Bark/ntfy 默认只发送 Agent 类型、Terminal 地址和通用状态，不读取终端屏幕、提示词或 cwd。第三方服务仍会收到这些元数据。

## A. 独立网关（macOS）

安装后执行 `herdr-smart-notify runtime gateway`（或编辑配置）。

```bash
bash scripts/install-gateway.sh
herdr-smart-notify runtime gateway
python3 ~/.config/herdr-smart-notify/gateway.py --presence
python3 ~/.config/herdr-smart-notify/gateway.py --test-push
python3 ~/.config/herdr-smart-notify/gateway.py --dry-run
```

`--dry-run` 不发送通知。正常测试：停止 dry-run 后去掉参数。确认有效后停止手工运行，再执行 `bash scripts/install-launchagent.sh`。如 `hc` 不在 PATH，将其绝对路径写入配置 `hc` 或使用 `--hc`。launchd 安装脚本需要 PATH 中有 hc。`bash scripts/uninstall-launchagent.sh` 停用自动启动，不删除配置。

手动模式：

```bash
python3 ~/.config/herdr-smart-notify/gateway.py --mode mobile
python3 ~/.config/herdr-smart-notify/gateway.py --mode desktop
python3 ~/.config/herdr-smart-notify/gateway.py --mode auto
```

## B. 纯 Mod

安装后选择 Mod；已更新的 Gateway 会自动进入待机。安装：

```bash
herdr-app check ./src/mod
bash scripts/install-mod.sh
herdr-smart-notify runtime mod
```

安装到 `$HERDR_APP_HOME/mods/smart-notify`（默认 `~/.config/herdr-app/mods/smart-notify`）。首次识别时按 `mod.json` 在当前布局底部放置一个面板，切换布局后需确保仍有一个已显示过的 Mod 实例。保留单一 Herdr Desktop 窗口/进程，面板显示模式、状态及待通知数量，并提供 Auto / Desktop / Mobile 三个按钮。窗口最小化或隐藏后，已加载的 Mod 定时器继续运行；完全退出 Desktop、移除面板或切换到未包含该 Mod 的布局后不保证运行。

Mod 不需要 Python 或 Node.js 运行环境，但需要 Herdr Desktop 的当前原生 Mod API。可用 `herdr-app status` 检查报错。若出现 Mod 运行时不支持的 API，请依据本机自动生成的 `herdr.d.ts` / `gpui-kit.d.ts` 对照调整。卸载时从布局移除面板，并删除自行安装的 `smart-notify` 文件夹；配置可保留。

## 行为和限制

- Auto 根据本地 Mac 的物理键鼠空闲及锁屏近似判断，并非直接读取 iOS App 前台状态。阅读或看视频可能误判；Mobile 强制推送、Desktop 强制静默。检测异常时 Auto 默认不推送。
- 事件先暂存；满足离开条件后检查当前状态。Agent 恢复工作或移除时取消旧请求。重复状态不会反复推送。网络失败后延迟重试（若推送成功但响应丢失，可能重复）。
- Gateway 监听本机和 Core 已纳入的远程 terminal 根状态；Desktop Mod 观察 `agents()` 暴露的所有状态。官方 Desktop `Status` 当前定义为 working/blocked/done/idle，若未暴露 error，Mod 不保证独立的 error 通知；Gateway 支持 Core 报告的 error。一个 terminal 内 OSC 7501 多个独立 record 的细粒度通知暂未实现。
- Desktop Mod 使用当前焦点和 Done→Idle 状态变化来近似取消已查看的完成通知。尚未处理的 Blocked 仍保留，不能把“看过”当作“解决”。Gateway 无精确会话已读信息。
- 进程重启不回放已有 Done；仍未处理的 Blocked/Error 会重新入队。待通知和去重记录未持久化。Mod 定时读取快照，可能遗漏极短的状态变化；Gateway 事件流更适合持续监听。
- Core 或网络断开时暂停发送并重连；主机睡眠、断网、系统暂停进程或 APNs/第三方服务异常时无法保证即时通知。Mod 模式还依赖 App 存活。
- 本项目没有自建远程控制或消息服务，不监听手机，不上传终端内容，也不自动执行 Agent 命令。

## 测试

```bash
PYTHONPATH=src python3 -m unittest discover -s tests -v
node --test tests/mod-policy.test.js
node --check src/mod/main.js
herdr-app check ./src/mod  # 需要实际安装 Herdr Desktop
```

在 Mac 上建议用一个测试 Agent 分别验证：活跃时 Blocked 不推送；锁屏或离开 90 秒仍 Blocked 则推送；锁屏前已恢复 Working 则不推送；完成长任务与短任务过滤；返回工位后静默；Desktop 完全退出时只在 Gateway 模式工作。

## 参考

- [herdr-afk-notify](https://github.com/Argon-Sky/herdr-afk-notify)：AFK 通知策略设计参考。本项目为基于新接口的独立实现。
- [Herdr Desktop Mod API](https://github.com/herdrdev/herdr-app/blob/master/defaults/AGENTS.md)
- [Herdr Core JSON-RPC schema](https://github.com/herdrdev/herdr-core/blob/master/schema/README.md)
