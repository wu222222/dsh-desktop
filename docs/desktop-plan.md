# dsh-cc-desktop 实施计划

> DeepSeek Harness 的 Claude Code 级桌面客户端 —— 与 dsh-cc-tui 共享同一颗 core，
> 同一份会话存储。TUI 管情怀与键盘，桌面端管鼠标、图片与 diff。
>
> 状态：规划稿 v1 · 2026-08-15 · 基于 dsh-cc-tui 源码调研 + 生态竞品调研

---

## 0. 定位与差异化

**生态现状**（2026-08-15 调研）：

| 项目 | 路线 | 弱点（= 我们的机会） |
|---|---|---|
| anywhere-labs/deepseek-harness-desktop（2.9k★） | Electron 43 薄包装官方 `dsh web`：`ELECTRON_RUN_AS_NODE=1` 起子进程，readiness 行解析后加载 URL | UI 就是官方 Web UI，无交互差异化 |
| paean-ai/deeptide-rs（1k★ 系） | Rust 单二进制 + egui，GUI 是 CLI 引擎的薄窗 | 非 DSH 生态；但「双端共享引擎/配置/会话」理念值得吸收 |
| dsh-web-ui / DSH-better-sidebar | 官方 Web UI 插件化增强 | 受限于官方 Web UI 的交互上限 |

**我们的卡位**：全生态唯一实现了 CC 级交互模型（实时工作状态行、上下文进度条、
TPS 仪表、时间回溯、问卷、完整斜杠命令）的代码库是 dsh-cc-tui。把它搬上桌面，
就是市场上没有的品类。**不做官方 Web UI 的壳。**

**已确认的决策**（用户拍板）：
1. 技术路线：**Electron 内嵌 cordis agent 树 + react-dom 渲染**（不走 dsh web 子进程）
2. 与 TUI 关系：**抽共享 core 包，双端并行演进**
3. MVP 范围：**TUI 功能 1:1 + 桌面增强**
4. 平台：**Windows 优先，架构预留跨平台**

---

## 1. 调研结论：可复用性实测

对 dsh-cc-tui（约 3.8 万行 TS）的逐层耦合扫描：

| 层 | 文件 | 规模 | 终端耦合 |
|---|---|---|---|
| 插件面 | `src/index.ts` | 65 行 | 无（Config schema + apply 委托） |
| 装配层 | `src/plugin.ts` | 148 行 | 仅 L25 一处 `isTTY` 检查 |
| 视图模型层 | `src/channel.ts` + `commands.ts` + `history.ts` + `questions.ts` + `sessionHistory.ts` + `activityPrefs.ts` | ~2,500+ 行 | **零**：纯 cordis 服务消费 + 状态派生 |
| UI 组件层 | `src/components/` + `src/screens/` | ~1.0 万行 | 极低：仅 4 文件用 `useInput`/`useStdin`（Chat/PromptInput/AskUserQuestionPanel/ThemeProvider），3 文件用 raw Ansi（Markdown/MarkdownTable/StatusMetrics） |
| 渲染内核 | `src/ink/` + `src/native-ts/yoga-layout/` | ~2.5 万行 | 完全终端专属，**桌面端整体放弃，不迁移** |

关键事实：
- `channel.ts` 从 `session/event` 流派生 `ChatRow`/`ToolRow`/`TokenUsage`/activity
  快照，全部是纯数据结构 —— 天生可序列化、可跨进程。
- 启动链路：`scripts/run.ts` 经 `@deepseek-ai/dsh-app-boot` 的 `boot()` 组合
  dsh-base → dsh-working-activity → cc-tui 三层补丁树，与 TTY 无关；桌面端主进程
  可原样走这条链路，只需一个**不渲染、不检查 TTY** 的宿主插件替代 cc-tui。
- 会话存储 `~/.dsh-cc/sessions`（jsonl）+ `last-used.json` 是文件级共享的 ——
  **桌面端与 TUI 天然互相可见对方的会话**，这是竞品都没有的杀手锏。
- Markdown 依赖 `marked` + `highlight.js`（已是 deps）—— 桌面端直接渲 HTML，
  比 TUI 的 ANSI 渲染更简单更好看。
- ⚠️ 已知风险：`run.ts` 内 heap watchtower 注释记载真实长会话 2 次 OOM
  （19–42 分钟涨至 ~4GB）。桌面端必须从第一天继承内存监控。

---

## 2. 总体架构

### 2.1 进程模型（三进程）

```
┌─────────────────────────── Electron App ───────────────────────────┐
│                                                                     │
│  Main Process（窗口/托盘/生命周期/设置/快捷键）                        │
│    │  spawn                                                         │
│    ▼                                                                │
│  Utility Process「Agent Host」 ← 推荐用 utilityProcess，崩溃隔离      │
│    ├─ @deepseek-ai/dsh-app-boot boot()（复刻 scripts/run.ts 链路）   │
│    ├─ cordis 树：dsh-base 全家 + working-activity + cc-desktop-host │
│    ├─ cc-desktop-host 插件：resolveAgent + createChannel +          │
│    │   QuestionStore（无 TTY 检查、无渲染，纯宿主）                    │
│    └─ MessagePort 桥：状态快照/增量事件 ⇄ 命令调用                     │
│    ▲                                                                │
│    │ IPC (contextBridge, 白名单 API)                                 │
│    ▼                                                                │
│  Renderer Process「UI」                                              │
│    ├─ React 19 + react-dom（Vite 构建）                              │
│    ├─ core 的 reducer/store 镜像（useSyncExternalStore）             │
│    └─ 组件库：Ink 组件的 DOM 移植版 + 桌面原生增强                      │
└─────────────────────────────────────────────────────────────────────┘
```

选 utilityProcess 而非主进程内嵌的理由：TUI 有 OOM 前科，agent 树泄漏时
UI 必须活着报错并可重启；这也是竞品 host-supervisor 想解决的同类问题，
我们用进程隔离一次性解决。

### 2.2 共享 core 包（双端并行的地基）

新包 `dsh-cc-core`（仓库内 `packages/core`），从 dsh-cc-tui 原样搬出：

```
packages/core/src/
├─ channel/        ← channel.ts（视图模型派生）+ 全部类型（ChatRow/ToolRow/…）
├─ commands/       ← commands.ts（本地命令注册表 + 执行语义）
├─ sessions/       ← sessionHistory.ts + history.ts（resume 列表/last-used）
├─ questions/      ← questions.ts（QuestionStore，ask_user_question 排队）
├─ prefs/          ← activityPrefs.ts 等偏好持久化
├─ bridge/         ← 【新增】宿主↔UI 协议：事件类型 + 命令类型 + reducer
└─ metrics/        ← 上下文进度条分段算法（最大余数法）/TPS/sparkline 纯计算
```

改造原则：
- **TUI 不回归**：dsh-cc-tui 改为依赖 core，Ink 渲染层保持逐字节一致；
  现有 `scripts/verify-*.mjs` 验证脚本族全部保持绿。
- core 不依赖 React：store 用显式可序列化的 action 流描述状态变更，
  TUI 和桌面端各自用自己的方式订阅（TUI 可直接同步消费，桌面端过 IPC）。

### 2.3 桥协议（bridge）

**Host → UI**（事件流，全部可 JSON 序列化）：
- `snapshot`：初始全量状态（rows/status/tokens/metrics/todos/goal/…）
- `row/*`：行增删改（流式 chunk、工具卡片状态机、折叠/恢复）
- `status/*` `metrics/*` `activity/*`：状态栏三件套增量
- `question/ask` `question/abort`：问卷弹出/中断
- `session/*`：切换/回放/compact/rewind 完成通知
- `error/oom-watch`：heap watchtower 阈值告警（UI 弹提示）

**UI → Host**（命令调用，一一对应 TUI 现有能力）：
`send / interrupt / slash(name,args) / resume(id) / rewind(seq) / newSession /
switchModel / setThinking / answerQuestion / abortQuestion / loadOlder /
export / addDir / setActivityFrames …`

实现要点：高频流式 chunk 做 16–33ms 批合并；activity 沿用 500ms 快照节拍；
renderer 侧用 core 的 reducer 应用事件 —— **派生逻辑只写一份**。

### 2.4 UI 移植映射表

| TUI（Ink） | 桌面端（react-dom） |
|---|---|
| `<Box>` + Yoga 布局 | `<div>` + CSS flexbox（语义一一对应） |
| `<Text color="subtle">` 主题键 | CSS variables（Gentle Mist Blue 浅色/深色两套色卡照搬） |
| `useInput` 键盘流 | 全局 keydown + focus 管理；**CC 快捷键全集保留**（键盘优先 UX 不丢） |
| `cli-highlight` ANSI 高亮 | `highlight.js` 直出 HTML（已有依赖） |
| `MarkdownTable` ANSI 表格 | 真 HTML `<table>`（桌面端反而更简单） |
| `ScrollBox` + 布局级虚拟化 | 原生滚动 + windowing（react-virtuoso 或自研，沿用"屏外只留高度占位"思想） |
| 像素鲸鱼/块状大字/流光 | 精灵帧导出为 PNG 序列或 SVG，CSS/canvas 动画；鲸鱼进标题栏区域 |
| OSC 11 终端背景探测选色 | 跟随系统亮暗 + 手动覆盖（`CC_TUI_THEME` 语义保留） |
| Ctrl+V 文件路径插入（PowerShell） | 原生拖拽文件进输入框 + 粘贴图片（桌面红利） |

### 2.5 桌面增强项（MVP 范围内）

1. 鼠标全选/复制（原生）、工具卡片点击展开、斜杠菜单可点选
2. 会话管理侧栏：resume 列表 + last-used 排序（core 直接复用）+ 会话搜索
3. 图片：消息内图片渲染、截图粘贴作为输入
4. 文件 diff 查看器：write/edit 工具结果渲染为彩色 diff（竞品 deeptide-rs 的
   对齐项，我们有 fs-observation 数据更完整）
5. 系统托盘：工作状态行常驻（`嗯…让我捋捋 · 改改 src/channel.ts · 12s`），
   回合完成系统通知（失焦时）
6. 首次运行向导：API Key 录入 → OS keychain（不落明文 env）

---

## 3. 仓库与工程结构

新仓库 `dsh-cc-desktop`（与 dsh-cc-tui 平级，同为个人账号下独立仓库；
core 以 npm 包形式被两个仓库消费，或三包同仓 —— **建议三包同仓 monorepo**，
TUI 的现有独立仓库改为镜像/归档，避免双仓 core 同步地狱）：

```
dsh-cc/                        pnpm workspace
├─ packages/
│  ├─ core/                    dsh-cc-core（上述）
│  ├─ tui/                     dsh-cc-tui 原样迁入（依赖 core）
│  └─ desktop/
│     ├─ main/                 Electron 主进程（窗口/托盘/设置/更新）
│     ├─ host/                 cc-desktop-host 插件 + boot 装配（utilityProcess 入口）
│     ├─ preload/              contextBridge 白名单
│     └─ renderer/             Vite + React 19 + react-dom
├─ scripts/                    复用 leak-hunt/heap 分析脚本族
└─ docs/
```

工程基线（对齐生态惯例）：TypeScript 6、pnpm、tsdown/tsc 编译、vitest、
oxlint、lefthook。Electron 版本对齐生态验证过的 43.x。

打包：electron-builder；Windows 出 NSIS 安装器 + portable 双产物；
macOS/Linux 配置预留（target 先只启用 win）。agent 树依赖打进 asar；
⚠️ `@deepseek-ai/dsh-session-persistence-sqlite` 是原生模块，
M0 必须验证 electron-rebuild ABI（当前默认配置走 jsonl 可绕开，作为 Plan B）。

---

## 4. 里程碑（单人节奏，约 8 周）

### M0 可行性钉子（第 1 周）
- [ ] Electron + utilityProcess 里 boot() 起 cordis 树，无 TTY 跑通一轮对话
- [ ] 原生模块 ABI 验证（sqlite；不行则锁 jsonl 配置）
- [ ] IPC 吞吐验证：模拟 100 tok/s 流式 + 500ms activity 节拍，测批合并延迟
- **出口标准**：Electron 窗口里打印出 agent 的流式回复（纯文本即可）

### M1 core 抽取（第 2 周）
- [ ] channel/commands/sessions/questions/prefs/metrics 搬入 core
- [ ] 定义 bridge 协议（事件/命令/reducer）
- [ ] dsh-cc-tui 切换为依赖 core，verify-* 脚本族全绿，TUI 行为零变化
- **出口标准**：TUI 发版一次，用户无感

### M2 渲染骨架（第 3 周）
- [ ] renderer 工程 + 主题变量（Gentle Mist Blue 双色系）
- [ ] 消息列表（user/assistant/tool 卡片）+ 流式渲染 + 中断
- [ ] 输入框：Enter/Shift+Enter、@文件补全、斜杠菜单雏形
- [ ] 会话侧栏：resume/新建/last-used 排序

### M3 功能对齐（第 4–5 周）
- [ ] 思考流式展开/折叠、Ctrl+O 详情、工具卡片状态机
- [ ] 状态栏：上下文分段进度条、TPS gauge/sparkline、缓存命中、working line
- [ ] 问卷面板（多选/自定义/Esc 中断 → ASK_ABORTED）
- [ ] rewind 时间回溯、/compact、/model fork 续聊、命令全集
- [ ] Markdown/表格/代码高亮 HTML 化

### M4 桌面增强（第 6 周）
- [ ] 鼠标交互全集（选择/复制/点击展开）
- [ ] 图片输入与渲染、文件拖拽
- [ ] diff 查看器、托盘 + 系统通知
- [ ] 首取向导 + keychain 存 key

### M5 打包发布（第 7 周）
- [ ] electron-builder win 产物（NSIS + portable）、图标/元数据
- [ ] heap watchtower 移植 + 48h 长挂机内存压测（预算：≤1GB RSS）
- [ ] 自动更新通道（electron-updater + GitHub Releases）
- [ ] README/截图/发布（对齐 TUI 的公测徽章风格，双端联动宣传）

### M6 缓冲与跨平台预备（第 8 周）
- [ ] 修 beta 反馈；macOS target 打通（签名/公证流程调研）

---

## 5. 风险登记

| 风险 | 等级 | 对策 |
|---|---|---|
| core 抽取导致 TUI 回归 | 高 | M1 以 verify-* 脚本族 + 一次真实发版为闸门；抽取期间 TUI 冻结新功能 |
| 长会话内存泄漏（TUI 两次 OOM 前科） | 高 | day-1 移植 heap watchtower；renderer 强制虚拟化；M5 做 48h 压测并设 RSS 预算 |
| @deepseek-ai/* 处于 rc 阶段快速漂移 | 高 | lockfile 钉死版本，跟随 rc 节奏集中升级（沿用 6ea0ebd 的适配流程） |
| 原生 sqlite 模块 ABI | 中 | M0 验证；默认配置切 jsonl 兜底 |
| IPC 序列化吞吐 | 中 | 批合并 + 增量事件；M0 压测定参数 |
| 双端同时打开同一会话冲突 | 中 | 会话文件锁/占用标记（last-used.json 扩展），后进者只读提示 |
| Windows 打包签名/SmartScreen | 低 | 先便携版 + 安装器并行分发，签名证书后置 |
| 安全面：agent 可执行 bash/写文件 | — | 与 TUI 完全一致，不新增暴露面；**不监听任何端口**（比 dsh web 壳方案更小）；key 进 keychain |

---

## 6. 命名与发布策略

- 仓库/产品名：**dsh-cc-desktop**（延续 dsh-cc 前缀：`dsh-cc` cmd → `dsh-cc.cmd`）
- npm 包名尽快占位：`dsh-cc-core` / `dsh-cc-desktop`
  （竞品已抢注 `@deepseek-ai/dsh-desktop` 一类名字，勿依赖官方 scope）
- 与 anywhere-labs 的关系：差异化共存，README 友情链接互挂（对方 README
  已收录 dsh-TUI，生态氛围友好）；若官方后续收编桌面端，我们凭 core +
  双端会话互通的架构有谈判筹码。

## 7. 本周第一步（M0 前置）

1. 本计划评审定稿（当前文档）
2. 建仓 dsh-cc-desktop，pnpm workspace + 三包骨架
3. 写 M0 钉子：`packages/host` 最小 boot + utilityProcess + 一条消息往返
