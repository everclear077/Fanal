# Fanal 怎么读一个 Agent

[English](AGENTS.md)

Fanal 用两件事决定一盏灯的颜色：这个 Agent 的进程是不是在跑，以及它最新的会话文件最后说了什么。判断本身是纯函数，放在 `fanal-core` 里，所以不需要桌面会话就能测试。`fanal` 只负责把事实收集起来。

## 四种颜色

| 灯 | 含义 |
| --- | --- |
| 灰 | 程序装在这台电脑上，没有进程在跑。 |
| 黄 | 客户端开着，没有任务在执行。没有会话或 Hook 可读的客户端，开着就是黄灯，因为进程只能说明窗口开着。 |
| 绿 | 这次运行期间写下的会话或 Hook 说有任务正在执行。这一行会写出它在做什么以及持续时长。 |
| 红 | 这次运行期间写下的会话或 Hook 说任务弹出了确认框，在等用户。 |

最后一次写入早于进程启动的会话或 Hook 文件会被忽略，这样上一次运行留下来的文件不会把灯一直点成红色或绿色。进程还在的时候，文件里的最后状态一直有效，哪怕它好几分钟没有再写。在设置里关掉的 Agent 直接不出现。设置文件写好之后才加进目录的 Agent 保持关闭，要在设置里打开才会出现。

红灯优先于绿灯，绿灯优先于黄灯，黄灯优先于灰灯。托盘图标和收起来的刘海都会反映当前面板上的活跃灯色。

## 会话读取与 Hook 协议

有五个 Agent 的内置会话格式是拿真实文件核过的。目录里的任意 Agent 也可以通过 Fanal 自己的 Hook 目录（`%APPDATA%\Fanal\hooks\<agent-id>.json`）上报实时状态。其余没有接入 Hook 的客户端只看进程，而进程只能说明窗口开着，别的什么都说不了。只靠进程点亮的是黄灯，没有详情一行，这是对“窗口开着”这件事最诚实的说法。

### Claude Code 和 Claude Desktop

两边都写 `%USERPROFILE%\.claude\sessions\<pid>.json`。桌面端放在 `%LOCALAPPDATA%\Claude-3p\local-agent-mode-sessions\<账号>\<配置>\.claude\sessions`，每个配置各有一份，全部读取。较新的目录可以是空的，同时较旧的目录里还有任务在跑。每个正在运行的进程一份。同时有多个时，确认优先于正在执行的任务，正在执行的任务优先于空闲。只有 `status` 决定灯的颜色。

| `status` | 读数 |
| --- | --- |
| `busy`、`running` | 工作中 |
| `needs_approval`、`waiting`、`blocked` | 等待确认 |
| `idle`、`ended`、`stopped` | 空闲 |

`cwd` 的最后一段会变成详情一行。认不出的状态，或者不是合法 JSON 的文件，不会产生任何读数。

### Codex

`%USERPROFILE%\.codex\sessions\**\rollout-*.jsonl`。这个文件会一直长，所以按行边界安全只读最后 256 KB（若发生截断会额外读取开头 8 KB，保证长会话不丢失 `session_meta.cwd`），并跳过实时写入尚未落盘的半行。

`session_meta` 带着工作目录。`event_msg` 的载荷类型为 `task_started` 时一轮开始，`task_complete` 或 `turn_aborted` 时结束。没有结束的一轮读作工作中，结束了的读作空闲。

Codex 的审批策略是整个线程记一次，不是每一轮记一次。没有一个事件能可靠地说明某一轮正在等用户，所以 Codex 在未接入外部 Hook 时不会出现红灯。开着但没有任务在执行时，它是黄灯。

### Kimi Code

`%USERPROFILE%\.kimi-code\sessions\**\agents\main\wire.jsonl`，同样只读尾部。`agent.turn.started` 和 `agent.message.appended` 读作工作中，`agent.turn.ended` 读作空闲。

### Kimi

`%APPDATA%\kimi-desktop\kimi-agent\conversation-statuses.json`。每一条只是一个状态词。`running` 读作工作中，全部都是 `completed` 时读作空闲。会话编号不会显示。这份文件里没有“正在等用户”的状态，所以 Kimi 桌面端不会亮红灯。

### 可选 Hook 文件（`%APPDATA%\Fanal\hooks\<agent-id>.json`）

外部生命周期 Hook（如 Claude Code、Cursor、OpenCode、Gemini CLI 的钩子脚本）可以往 Fanal 自己的 Hook 目录写入一段极简 JSON：

```json
{"status": "waiting", "cwd": "D:/work/my-app"}
```

支持的 `status` 包括：`working`/`busy`/`running`、`needs_approval`/`waiting`/`blocked`/`attention`、`idle`/`ended`/`stopped`/`completed`/`done`。可选的简短 `subject`（或 `cwd` 的最后一段目录名）会显示为详情。与原生会话文件一样，修改时间早于进程启动时间的旧 Hook 文件会被忽略。

## 进程名

比对的是进程镜像名，统一转成小写并去掉 `.exe`。

| Agent | 镜像名 |
| --- | --- |
| Claude Code | `claude`，不含应用商店安装的那一份 |
| Claude Desktop | `WindowsApps\Claude_<版本号>` 安装包里的 `claude`，或 `Claude-3p` 目录下的 `claude` |
| Cursor | `cursor` |
| DeepSeek Harness | `deepseek harness` |
| Codex | `chatgpt`、`codex` |
| Kimi | `kimi` |
| Kimi Code | `kimi code`、`kimi-code` |
| Gemini | `gemini` |
| Trae | `trae`、`trae cn`、`trae solo cn` |
| Kiro | `kiro` |
| Qoder | `qoder` |
| Antigravity | `antigravity` |
| OpenCode | `opencode` |
| Devin | `devin` |

Codex 和 ChatGPT 桌面版是同一个程序。`chatgpt` 拥有窗口，`codex` 是它的辅助进程，所以共用 Codex 这一盏灯。点击任意一行会把对应窗口调到前台（CLI 类 Agent 会向上追溯并聚焦其宿主终端窗口），是否最大化可在设置中自由切换。程序没在跑时，用 Windows 登记的安装路径把它启动起来。

## 故意不读的东西

会话文件里是对话本身。解析只取上面点到名的字段，其余的全部丢掉；除了那一行短短的详情，会话里的内容不会被记录、保存或展示。Fanal 自己的设置放在 `%APPDATA%\Fanal\settings.json`，从来不往任何一个 Agent 的目录里写东西。

## 加一个 Agent

1. 在 `fanal-core/src/model.rs` 的 `AgentId` 里加一个变体，写明 serde 重命名和显示名称。
2. 在 `builtin_catalog()` 里加一条 `AgentProfile`，写上要匹配的镜像名。
3. 在 `ui/marks/<id>.svg` 放一个图标，用 `tools/inline-marks.ps1` 重新生成 `ui/marks.js`。
4. 如果这个 Agent 会写会话文件，并且格式你拿真实文件核过，就在上面三个读取器旁边加一个，并用一段真实样本给它写测试。没核过的格式就继续只看进程。
