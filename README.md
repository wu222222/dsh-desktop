# dsh-cc-desktop

Claude Code 级 **DeepSeek Harness 桌面客户端** —— 与 [dsh-cc-tui](https://github.com/ccch1mneyyy/dsh-TUI)
共享同一颗 core、同一份会话存储。TUI 管情怀与键盘，桌面端管鼠标、图片与 diff。

> 状态：**M0 已钉穿**（headless + 桌面真 key 流式全通），现进入 **M1/M2**：core 长出
> wire-native transcript reducer，渲染层换为 Vite + React 19（Markdown/思考折叠/工具卡片/指标）。
> 定位与完整路线图见本仓库 `docs/desktop-plan.md`。
> 差异化：不做官方 Web UI 的壳 —— 目标是全生态唯一的 CC 级交互桌面端。

## 架构（M0→M2 形态）

```
Electron App
├─ Main Process        窗口 / 托盘 / 通知 / IPC 中继 / 生命周期（src/main）
├─ Utility Process     Agent Host：in-process boot 整棵 DSH cordis 树，
│                      无 TTY、无 HTTP 端口（崩溃隔离，OOM 不拖垮 UI）
│                      + Desktop-only 会话锁（attach/resume 前按 sessionId 加锁）
└─ Renderer            Vite + React 19（src/ui → dist/renderer）：Markdown 流式、
                       思考折叠、工具卡片、问卷面板、锁占用提示、会话历史侧栏、
                       斜杠命令菜单、上下文分段进度条、TPS 仪表

三包结构（pnpm workspaces）：
packages/core      @dsh-cc/core     bridge 协议 + transcript reducer + 命令注册表（唯一真源）
packages/host      @dsh-cc/host     cc-desktop-host 插件 + boot 链路 + 命令执行器
packages/desktop   @dsh-cc/desktop  Electron 壳 + React 渲染层（Vite 构建）
```

**视图派生只写一份**：`packages/core/src/transcript.ts` 把序列化 `session/event` 流折叠成
行/状态/指标（对齐 dsh-cc-tui `channel.ts` 的行模型与节流语义）。渲染层只消费该状态。

boot 链路复刻 dsh-cc-tui `scripts/run.ts`，但锚点全部换成 **npm 安装包**
（无需 DSH 源码快照）：dsh-base 补丁层 → windows 补丁层（win32）→
`packages/host/cordis.patch.yml` 桌面层。

**会话互通**：桌面层 SQLite 存储路径与 TUI 完全相同
（`DSH_CC_SESSION_ROOT ?? ~/.dsh-cc/sessions.sqlite`），两端会话互相可见、可 resume。

**会话锁（Desktop-only）**：锁状态放在本项目的 `$DSH_HOME/session-locks/`，不修改
SQLite schema。按 `sessionId` 建立，记录 PID/instance/时间戳并定期续租；崩溃后租约
过期自动回收。第二个 Desktop 实例打开已占用会话时显示占用者并禁用输入，绝不静默抢锁。
该锁约束的是「两个 Agent 同时向同一会话追加事件造成的语义交错」，不是 SQLite 事务。

**斜杠命令**：命令注册表在 `packages/core/src/commands.ts`，同时驱动解析、`/help`
输出和渲染层菜单。命令经 `command/run` 走 Host 执行器，**不会作为普通用户消息发给模型**。

| 命令 | 语义 |
|---|---|
| `/help` | 展示命令、说明和参数 |
| `/new` | 先获取并锁定新 sessionId，成功后释放旧锁并切换 |
| `/resume <sessionId>` | 先锁定目标会话再切换；失败保持当前会话 |
| `/compact` | 仅调用官方 `ctx.compaction.compactNow()`；无后端时明确报错 |
| `/model [modelId]` | 无参数列出模型；带参数走官方 `installModelSelection()`，下一请求生效，不改历史 |
| `/rewind <seq>` | 只允许已闭合回合锚点；用户消息截止到其之前最近的 `turn/end`，用官方 fork seed 创建新分支，原会话永不删除/截断 |

**会话历史侧栏**：顶栏「会话」打开。数据只走官方 `ctx.sessionQuery.listSessions()`
+ `readTitleSnapshots()`；支持分页、id/目录/标题搜索、时间与 live/persisted 状态展示。
点击任意一行复用现有 `/resume <sessionId>` 原子切换流程（先锁目标、成功再释放旧锁）。

**Rewind 原子性**：`/rewind`（或用户消息行的 ↶ 按钮）先锁定新分支 → 官方
`ctx.agents.create({ seed, meta: { parentSession, seedLength } })` → 安装
ModelSelection → 全部成功后才释放原会话锁。任一步失败都清理临时 Agent/新锁，
原会话保持在线；结果中会说明临时分支是否按官方 dispose 语义移除。

**上下文 + TPS**：指标只在 `@dsh-cc/core` reducer 派生，UI 只展示。
真实 DeepSeek usage 确认 `inputTokens` 与 `cacheReadTokens`/`cacheWriteTokens`
**不重叠**；进度条使用最近一次请求快照，分为有效输入 / 缓存 / 输出 / 剩余空间，
数据缺失显示未知。TPS 只用真实 output-token 增量 ÷ 生成耗时；推理、工具等待、
审批等待不计时；流中没有实时 token 数据时显示 `tps —`，回合结束后才给出准确值。

**托盘与通知**：托盘状态为「空闲 / 工作中 / 等待问卷 / 错误」；菜单含显示窗口、
当前会话状态、新建会话、退出。窗口关闭默认仍退出，只有勾选「关闭到托盘」才隐藏。
通知只在窗口隐藏或失焦时发送，每回合/每问卷去重；内容仅「回合完成 / 回合失败」或
「模型正在等待你的回答」，不泄露提示词、回复、路径或工具输出。开发态与打包态使用
不同的 AppUserModelID（`com.dshcc.desktop.dev` / `com.dshcc.desktop`）。

## 快速上手（Windows 优先）

> 安装器请用 **pnpm**：DSH rc 线把兄弟包声明为 peerDependencies，
> npm 的解析器在这张 peer 图上会卡死（实测 >175s 装不完），pnpm 几十秒。
> 装完后下文的 `npm run …` / `pnpm run …` 均可用。
>
> **pnpm ≥ 11 不再解析 `.npmrc`** —— 本仓库的 pnpm 设置（`nodeLinker: hoisted`、
> `publicHoistPattern` 等，DSH 的 healer 硬性要求扁平树）全部写在
> `pnpm-workspace.yaml`，改设置去那里。
>
> **Electron 43 没有 postinstall**，二进制首次 `require` 时才懒下载。
> 国内网络请先用镜像手动拉一次：
> `set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ && node node_modules/electron/install.js`

```powershell
# 0. 依赖（node ^22.15；桌面端运行时是 Electron 内嵌 Node 24，无需另装）
pnpm install

# 0b. 无真实 key 的管线冒烟：401 错误反而证明 boot→DeepSeek 链路全通
$env:DEEPSEEK_API_KEY = "sk-fake-smoke-test"   # PowerShell 写法！
npm run headless "你好"     # 预期 [turn:error] (AUTH 401) …，退出码 1

# 1. M0 钉子 A：无 TTY headless 单轮对话（需 DEEPSEEK_API_KEY）
$env:DEEPSEEK_API_KEY = "sk-..."               # 仅当前窗口有效
# 永久设置：setx DEEPSEEK_API_KEY "sk-..."（只对之后新开的窗口生效）
# cmd 用户：set DEEPSEEK_API_KEY=sk-...（注意 PowerShell 里 set 是设局部变量，不进环境！）
npm run headless "你好，介绍一下你自己"
npm run headless -- --json "hi"  # 协议信封模式（stdout JSON lines）

# 2. M0 钉子 B：Electron 窗口流式输出（desktop 会自动先 build + ui:build）
npm run desktop
npm run probe:desktop      # 无窗口：桌面 boot + 发一枪全回环（假 key，401 收尾即 PASS）
npm run probe:question     # 无窗口：问卷 Host 状态机（ask→answer→summary→dismiss/abort）
npm run probe:session-lock # 无窗口：会话锁双进程竞争/释放/崩溃回收/并行
npm run probe:lock-ui      # 无窗口：session/locked 渲染层提示 + 输入禁用
npm run probe:command-registry # 无窗口：命令注册表解析/帮助/菜单匹配
npm run probe:command-host     # 无窗口：/new /resume /model /help 真 Host 执行
npm run probe:command-ui       # 无窗口：斜杠菜单渲染 + 命令不进模型
npm run probe:session-sidebar-host # 无窗口：会话列表分页/搜索 + 锁冲突下切换保持当前
npm run probe:session-sidebar-ui   # 无窗口：侧栏渲染 + 行点击复用 /resume
npm run probe:rewind-boundary     # 无窗口：闭合回合边界计算（无 API）
npm run probe:rewind-host         # 无窗口：fork 分支 + 原会话不变 + 锁流转
npm run probe:rewind-ui           # 无窗口：用户行 ↶ 按钮 + 命令菜单
npm run probe:metrics-reducer     # 无窗口：usage 去重/上下文快照/TPS 算法
npm run probe:metrics-replay      # 无窗口：真实会话回放验证
npm run probe:status-ui           # 无窗口：分段进度条 + TPS 渲染
npm run probe:reducer-perf        # 无窗口：60k 事件性能预算
npm run probe:lifecycle-state     # 无窗口：托盘状态/通知去重纯策略
npm run probe:tray-lifecycle      # 无窗口：关闭到托盘/恢复/去重/清理
npm run probe:main-smoke          # 无窗口：真实 main + Tray + Host 冒烟
npm run probe:ui           # 无窗口：React 渲染器引导（CSP/加载/bridge）
npm run probe:ui-render    # 无窗口：回放真实会话事件，断言 Markdown/思考/用户行已渲染

# 3. 验证脚本
npm run check:native       # sqlite 后端 ABI（node:sqlite 内置，无原生绑定）
npm run bench:ipc          # IPC 吞吐/延迟（burst + 100msg/s paced）
node scripts/replay-transcript.mjs   # 离线回放验证 core reducer（不耗 API）
```

> **密钥卫生**：`DEEPSEEK_API_KEY` 只从环境/`.env` 读取，`.env` 已被 gitignore。
> 不要把 key 粘进任何会提交的文件；一旦在聊天/截图里泄露，立即去平台轮换。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `DEEPSEEK_API_KEY` | — | 必填（env / .env），不会交互索取 |
| `DSH_CC_RESUME_SESSION` | — | resume 指定会话（与 TUI 的 dsh-cc.cmd 对齐） |
| `DSH_CC_SESSION_ROOT` | `~/.dsh-cc/sessions.sqlite` | 会话库路径，**勿改**否则与 TUI 失联 |
| `DSH_CC_DESKTOP_JSONL` | — | `=1` 时弃用 sqlite 改 jsonl（ABI 逃生门；会话不再与 TUI 共享） |
| `DSH_HOME` | `~/.dsh-cc-desktop` | 桌面端 profile/诊断目录（刻意独立于 TUI 的 ~/.dsh-cc） |
| `DSH_CC_PERSONA` / `CC_TUI_PERSONA` | coding agent | 双端共享 persona |

## M0 验收清单

- [x] `npm run headless "…"` 完成一轮流式对话（无 TTY）
- [x] `npm run desktop` 窗口内看到流式回复（纯文本即可）
- [x] `npm run check:native` 通过（已在 Windows x64 / Node 22.15 实机通过：node:sqlite 无原生绑定，ABI 免疫）；失败则用 JSONL 逃生门复跑并记录
- [x] `npm run bench:ipc` paced 段 max rtt < 50ms（实测 7.19ms；burst 78k 信封/秒）
- [x] 假 key boot 冒烟：cordis 树 headless 全量启动，DeepSeek 真实 401 穿透全链路（退出码 1）
- [x] `npm run probe:desktop`：Electron 运行时（内嵌 Node 24）boot 全通，packages/host 在 boot 后完好
- [x] TUI 会话 `--resume` 互通抽测（桌面发起 → `dsh-cc --resume` 接续）

## 已知限制（M0→M2）

- 会话锁只覆盖 **Desktop 实例之间**；TUI/Web 等其他客户端不在保护范围。
- 无开机启动、自动更新与签名：留到打包发布阶段。

## License

BSD-3-Clause（与 dsh-cc-tui 一致）
