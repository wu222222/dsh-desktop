# dsh-cc-desktop

Claude Code 级 **DeepSeek Harness 桌面客户端**。本仓库是独立 Desktop 产品，运行时只依赖
[DeepSeek Harness 官方包](https://github.com/deepseek-ai/deepseek-harness)，不修改或打包任何第三方 TUI 仓库。

> 状态：核心桌面链路、问卷、会话锁、命令、回溯、指标、托盘、统一会话导航、多服务商模型、
> 官方工作上下文、图片附件、交付文件、Agent/Workflow 活动视图、工作区会话管理、
> 四种 Agent 模式、插件清单、事件轨迹与逐消息反馈均已接通。
> 定位与完整路线图见本仓库 `docs/desktop-plan.md`。
> 与官方 Web 的逐项差距及取舍见 `docs/harness-parity.md`。
> 差异化：不做官方 Web UI 的壳 —— 目标是全生态唯一的 CC 级交互桌面端。

## 架构（M0→M2 形态）

```
Electron App
├─ Main Process        窗口 / 托盘 / 通知 / IPC 中继 / 生命周期（src/main）
├─ Utility Process     Agent Host：in-process boot 整棵 DSH cordis 树，
│                      无 TTY、无 HTTP 端口（崩溃隔离，OOM 不拖垮 UI）
│                      + Desktop-only 会话锁（attach/resume 前按 sessionId 加锁）
└─ Renderer            Vite + React 19（src/ui → dist/renderer）：Markdown 流式、
                       思考折叠、工具卡片、问卷面板、锁占用提示、统一会话导航、
                       DSH Web 只读预览、轻量模型选择、官方命令/Goal/Plan/Permission/Todo、
                       图片附件、交付文件、Jobs/Subagents/Workflow、上下文/TPS、
                       Agent 模式、插件管理、事件轨迹、逐消息反馈

三包结构（pnpm workspaces）：
packages/core      @dsh-cc/core     bridge 协议 + transcript reducer + 命令注册表（唯一真源）
packages/host      @dsh-cc/host     cc-desktop-host 插件 + boot 链路 + 命令执行器
packages/desktop   @dsh-cc/desktop  Electron 壳 + React 渲染层（Vite 构建）
```

**视图派生只写一份**：`packages/core/src/transcript.ts` 把序列化 `session/event` 流折叠成
行/状态/指标。渲染层只消费该状态。

boot 锚点全部来自 **Harness 官方 npm 安装包**（无需源码快照）：dsh-base 补丁层 → windows 补丁层（win32）→
`packages/host/cordis.patch.yml` 桌面层。

**统一会话导航**：Desktop 自有会话来自 SQLite（`DSH_CC_SESSION_ROOT ??
~/.dsh-cc/sessions.sqlite`），可 resume/rewind；官方 `dsh web` 的 JSONL/Zstd 会话从
`~/.dsh/sessions` 只读列出与预览。Desktop 不会对 Web 会话加锁、attach Agent 或追加事件，
所以不会与正在运行的 Web 客户端形成第二写入者。

**模型与服务商**：输入框旁的轻量选择器读取 `ctx.llm.listProviders()` / `listModels()`，
默认只展示已启用服务商的可用模型；服务商管理和新增 OpenAI 兼容端点放在二级页面，避免
日常切换被配置细节淹没。端点写入官方 `llm-pi-ai` settings namespace，API Key 交给
`ctx.credentials` 保存。Bridge 只回传 configured/source/writable 等事实，永不回显密钥。

**会话锁（Desktop-only）**：锁状态放在本项目的 `$DSH_HOME/session-locks/`，不修改
SQLite schema。按 `sessionId` 建立，记录 PID/instance/时间戳并定期续租；崩溃后租约
过期自动回收。第二个 Desktop 实例打开已占用会话时显示占用者并禁用输入，绝不静默抢锁。
该锁约束的是「两个 Agent 同时向同一会话追加事件造成的语义交错」，不是 SQLite 事务。

**斜杠命令**：命令注册表在 `packages/core/src/commands.ts`，同时驱动解析、`/help`
输出和渲染层菜单。命令经 `command/run` 走 Host 执行器，**不会作为普通用户消息发给模型**。
菜单还会合并当前 Agent 的官方 `ctx.commands.list()` 目录；`/goal`、`/plan`、`/permission`、
`/feedback` 等由 `ctx.commands.execute()` 执行，不在 Desktop 复制业务逻辑。

**附件与交付文件**：图片草稿支持粘贴、拖放和选择文件，Host 先通过官方 attachment service
校验并内容寻址保存，Session 日志只记录 `sha256:` 引用。工具卡使用官方
`presentCall/presentResult` render intent；完成回合只把成功的 edit/diff `locations` 列为交付文件。
原生打开由 Electron Main 执行，Renderer 只能请求当前会话成功 mutation 的精确白名单路径。

**工作区**：顶栏可通过 Electron 原生目录对话框选择目录；Host 校验绝对目录后先创建并锁定
带该 immutable `SessionHeader.cwd` 的新会话，成功 attach 后才释放旧会话锁。取消、非法目录或
创建失败都保持原会话在线。

| 命令 | 语义 |
|---|---|
| `/help` | 展示命令、说明和参数 |
| `/new` | 先获取并锁定新 sessionId，成功后释放旧锁并切换 |
| `/resume <sessionId>` | 先锁定目标会话再切换；失败保持当前会话 |
| `/compact` | 仅调用官方 `ctx.compaction.compactNow()`；无后端时明确报错 |
| `/model [modelId]` | 无参数列出模型；带参数走官方 `installModelSelection()`，下一请求生效，不改历史 |
| `/rewind <seq>` | 只允许已闭合回合锚点；用户消息截止到其之前最近的 `turn/end`，用官方 fork seed 创建新分支，原会话永不删除/截断 |

**会话历史侧栏**：支持全部 / Desktop / DSH Web 来源筛选、分页和搜索，并通过官方
`dsh-workspace` 按 canonical cwd 分组。Desktop 会话和工作区可重命名；“删除”调用的是官方
工作区归档语义，日志不会物理抹除。删除当前会话时会先创建、锁定并切换到替代会话，再归档旧会话。
点击 Desktop 行复用 `/resume <sessionId>` 原子切换；点击 DSH Web 行进入只读预览，并可一键返回仍在线的 Desktop 会话。

**Agent 模式**：输入区可选择官方 `standard`（标准）、`code`（PTC）、`minimal`（极简）、
`cordis`（创造）四种真实 preset。它们改变的是每个 Agent 的工具、Skills、提示词和工作流组合，
不是前端标签。空白会话可由官方 roster 原地 recompose；已有回合时会创建新会话，原历史保持不变。
创造模式需要的 dynamic Cordis runner/inspect 服务挂在 Host 平面，可真实启用自修改工具集。

**插件系统**：设置页读取真实 Cordis Loader inventory。随 Harness/profile 启动的内置条目只读，
避免 UI 破坏产品组合；外部条目写入 `$DSH_HOME/desktop-plugins.json`，可增删/启停并在下次重启加载。
Desktop 不联网下载插件，模块必须已经安装或是明确的本地说明符；移除清单项不会删除源码。

**轨迹与消息反馈**：顶栏 Trajectory 面板可搜索、展开当前会话的原始事件 JSON，DOM 最多保留
最近 1000 个匹配项。每条已完成助手消息支持好评/改进意见和可选备注，数据写入官方
`message-feedback` sidecar，以 `messageId + version` 做 CAS，不污染模型会话历史。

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
npm run probe:attachment-host  # 无窗口：官方图片持久化 + 日志引用/授权回读
npm run probe:attachment-ui    # 无窗口：图片草稿 + 历史懒加载/灯箱
npm run probe:deliverables     # 无窗口：官方工具展示 + 成功编辑交付文件
npm run probe:native-session-state # 无窗口：原生打开白名单 + 会话 JSON 导出
npm run probe:workflow-reducer # 无窗口：Workflow run/phase/member 持久化重建
npm run probe:session-sidebar-host # 无窗口：会话列表分页/搜索 + 锁冲突下切换保持当前
npm run probe:session-sidebar-ui   # 无窗口：侧栏渲染 + 行点击复用 /resume
npm run probe:harness-parity-host  # 无窗口：工作区/归档/四模式/创造模式/插件/消息反馈
npm run probe:harness-parity-ui    # 无窗口：分组动作 + 模式/插件/轨迹/逐消息反馈 UI
npm run probe:web-provider-host    # 无窗口：DSH Web 只读预览 + 服务商配置/模型切换
npm run probe:rewind-boundary     # 无窗口：闭合回合边界计算（无 API）
npm run probe:rewind-host         # 无窗口：fork 分支 + 原会话不变 + 锁流转
npm run probe:rewind-ui           # 无窗口：用户行 ↶ 按钮 + 命令菜单
npm run probe:metrics-reducer     # 无窗口：usage 去重/上下文快照/TPS 算法
npm run probe:metrics-replay      # 无窗口：脱敏固定事件回放；加 -- <sessionId> 可诊断真实会话
npm run probe:status-ui           # 无窗口：分段进度条 + TPS 渲染
npm run probe:reducer-perf        # 无窗口：60k 事件性能预算
npm run probe:lifecycle-state     # 无窗口：托盘状态/通知去重纯策略
npm run probe:tray-lifecycle      # 无窗口：关闭到托盘/恢复/去重/清理
npm run probe:main-smoke          # 无窗口：真实 main + Tray + Host 冒烟
npm run probe:ui           # 无窗口：React 渲染器引导（CSP/加载/bridge）
npm run probe:ui-render    # 无窗口：回放真实会话事件，断言 Markdown/思考/用户行已渲染
npm run probe:ui-visual    # 隐藏窗口截图到系统临时目录，供视觉回归检查

# 3. 验证脚本
npm run check:native       # sqlite 后端 ABI（node:sqlite 内置，无原生绑定）
npm run bench:ipc          # IPC 吞吐/延迟（burst + 100msg/s paced）
node scripts/replay-transcript.mjs   # 固定事件离线回放（不耗 API）
node scripts/replay-transcript.mjs <sessionId> # 显式回放真实 SQLite 会话
```

> **密钥卫生**：官方 DeepSeek 可从环境读取；模型面板添加的服务商密钥只交给 Harness
> credentials provider，settings 里仅存 credential reference。`.env` 已被 gitignore。
> 不要把 key 粘进任何会提交的文件；一旦在聊天/截图里泄露，立即去平台轮换。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `DEEPSEEK_API_KEY` | — | 必填（env / .env），不会交互索取 |
| `DSH_CC_RESUME_SESSION` | — | 启动时 resume 指定的 Desktop 会话 |
| `DSH_CC_SESSION_ROOT` | `~/.dsh-cc/sessions.sqlite` | Desktop 自有会话库路径 |
| `DSH_CC_REPLAY_SESSION` | — | 两个离线回放脚本要诊断的真实会话 ID；未设置则使用脱敏固定事件 |
| `DSH_CC_DESKTOP_JSONL` | — | `=1` 时将 Desktop 存储改为 JSONL（ABI 逃生门） |
| `DSH_HOME` | `~/.dsh-cc-desktop` | Desktop profile / settings / credentials / 诊断目录 |
| `DSH_WEB_SESSION_ROOT` | `~/.dsh/sessions` | 官方 DSH Web JSONL/Zstd 会话只读目录 |
| `DSH_CC_PERSONA` / `CC_TUI_PERSONA` | coding agent | 双端共享 persona |

## M0 验收清单

- [x] `npm run headless "…"` 完成一轮流式对话（无 TTY）
- [x] `npm run desktop` 窗口内看到流式回复（纯文本即可）
- [x] `npm run check:native` 通过（已在 Windows x64 / Node 22.15 实机通过：node:sqlite 无原生绑定，ABI 免疫）；失败则用 JSONL 逃生门复跑并记录
- [x] `npm run bench:ipc` paced 段 max rtt < 50ms（实测 7.19ms；burst 78k 信封/秒）
- [x] 假 key boot 冒烟：cordis 树 headless 全量启动，DeepSeek 真实 401 穿透全链路（退出码 1）
- [x] `npm run probe:desktop`：Electron 运行时（内嵌 Node 24）boot 全通，packages/host 在 boot 后完好
- [x] 官方 DSH Web JSONL/Zstd 会话只读列出与预览

## 已知限制（M0→M2）

- 会话锁只覆盖 **Desktop 实例之间**；TUI/Web 等其他客户端不在保护范围。
- 无开机启动、自动更新与签名：留到打包发布阶段。

## License

BSD-3-Clause（与 dsh-cc-tui 一致）
