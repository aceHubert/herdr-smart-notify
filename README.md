# Herdr Smart Notify

离开电脑时，把 Herdr 里 Agent 的状态推送到手机。Claude Code、Codex、OpenCode 等 Agent 需要你处理、出错或完成长任务时，Smart Notify 会通过 [Bark](https://bark.day.app) 或 [ntfy](https://ntfy.sh) 发通知；你在电脑前时保持安静。

- 不依赖任何 Agent 的 Hook，只读取 Herdr 报告的状态
- 键鼠空闲或锁屏后才推送，短任务不打扰
- 问题已解决的提醒自动取消
- 提供 Herdr Desktop 插件和可独立运行的网关两种方式

## 安装

### 交给 Agent 安装

在 Herdr 里的 Agent 终端粘贴：

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/aceHubert/herdr-smart-notify
```

### 手动安装

需要 Node.js 18.17 或更高版本。先启动 Herdr Desktop，切换到要使用的布局，然后运行：

```bash
pnpm add -g herdr-smart-notify@alpha   # 或 npm install -g herdr-smart-notify@alpha
hsn install mod     # 安装插件，首次运行时创建配置
hsn configure       # 添加快捷键 ⌘⌥N
```

`hsn` 是 `herdr-smart-notify` 的简写。安装后在 Herdr 中打开一次 Smart Notify 面板，并让布局保留它，插件才会持续监听。

## 连接手机

1. 在 iPhone 上安装 Bark，允许通知和锁屏显示，复制设备链接。
2. 在电脑上按 **⌘⌥N** 打开 Smart Notify，进入「配置」页的「手机设置」。
3. 粘贴设备链接或设备密钥，点「保存密钥」，再点「发送测试通知」。

密钥只保存在本机 `~/.config/herdr-smart-notify/config.json`。使用 ntfy 时，点「打开配置文件」，把 `provider` 改为 `ntfy` 并填写 `topic`，可选 `token` 和 `server`。

### 点按通知打开 Herdr（可选）

Herdr 手机 App 暂不支持通过链接直接打开，可以借助「快捷指令」：

1. 在 iPhone「快捷指令」中新建一个快捷指令，添加「打开 App」并选择 Herdr，命名为 `Herdr`。
2. 在 Smart Notify「手机设置」中开启「点按通知打开 Herdr」。

点按通知后会经过快捷指令再打开 Herdr，不会定位到具体终端。

## 使用

### 通知模式

在面板「状态」页切换：

| 模式 | 何时推送 |
|---|---|
| 自动（默认） | 离开电脑（键鼠空闲或锁屏）后推送，过滤短任务和过期提醒 |
| 静默 | 暂停推送，提醒先暂存，切换模式后仍可补发 |
| 始终推送 | 立即推送所有提醒，包括短任务 |

### 常用设置

在面板「配置」页调整，以下时间只在「自动」模式下生效：

| 设置 | 默认值 | 说明 |
|---|---|---|
| 离开判定时间 | 90 秒 | 键鼠空闲多久算离开 |
| 最短任务时长 | 5 分钟 | 短于此时长的任务不发完成通知 |
| 完成提醒有效期 | 5 分钟 | 在电脑前时，完成提醒最多暂存多久 |
| 待处理提醒有效期 | 不限 | 等待处理和错误提醒保留多久 |

「通知事件」可分别开关「需要处理」「任务完成」「发生错误」。「推送规则」可设置在电脑前时是否静默、锁屏时是否立即通知、问题解决后是否取消提醒。

所有设置都保存在 `config.json` 中，用编辑器打开可获得字段补全和说明。

## 独立网关（可选）

插件随 Herdr Desktop 运行，退出 App 后就停止监听。需要在 Desktop 关闭时继续接收通知，可改用独立网关（仅 macOS，需要 PATH 中有 `hc`）：

```bash
hsn install gateway           # 首次使用时创建配置
hsn runtime gateway           # 切换到网关，插件自动进入待机
hsn gateway --test-push       # 发送一条测试通知
hsn gateway --dry-run         # 试运行，只记录不推送，Ctrl+C 结束
hsn autostart enable          # 开机自动运行
```

切回插件运行 `hsn runtime mod`，网关会自动待机。不再需要自动运行时执行 `hsn autostart disable`。请只启用一种方式，避免重复通知。

## 命令

| 命令 | 作用 |
|---|---|
| `hsn install mod` | 安装 Herdr Desktop 插件 |
| `hsn install gateway` | 准备独立网关的配置 |
| `hsn configure` | 添加 ⌘⌥N 快捷键 |
| `hsn runtime [gateway\|mod]` | 查看或切换运行方式 |
| `hsn gateway [--dry-run\|--test-push]` | 运行网关 |
| `hsn gateway --mode auto\|mobile\|desktop` | 在命令行切换通知模式 |
| `hsn autostart enable\|disable` | 开启或关闭网关自动运行 |

## 注意事项

- 「离开」根据 Mac 的键鼠空闲和锁屏判断，长时间阅读或看视频可能被误判为离开。
- 推送内容只有 Agent 名称、终端地址和状态，不包含终端输出、提示词或目录。Bark、ntfy 服务仍会收到这些信息。
- 电脑睡眠、断网或推送服务异常时，通知可能延迟或丢失。

## 致谢

- 通知策略参考 [herdr-afk-notify](https://github.com/Argon-Sky/herdr-afk-notify)
- [Herdr Desktop Mod API](https://github.com/herdrdev/herdr-app/blob/master/defaults/AGENTS.md)

## 许可证

[MIT 许可证](https://opensource.org/license/mit)
