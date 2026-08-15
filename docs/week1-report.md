# dsh-cc-desktop — 第 1 周报告（M0）

> 日期：2026-08-15 · 环境：Windows 11 x64 · Node v22.15.0 · pnpm 11.21.0 · Electron 43.4.0
> 对应路线图：dsh-cc-tui 仓库 `docs/desktop-plan.md` 的 M0「钉子」里程碑。

## 一句话结论

**M0 的两颗钉子里，headless 钉子已在本机实打实钉穿**：整棵 DSH cordis 树在无 TTY
环境里冷启动成功，一条假 key 的 `你好` 打到了 DeepSeek 真实 API 并把 **401 认证错误**
完整地沿流式管线送回、持久化进 SQLite、以退出码 1 收尾——这正好证明从 boot 到
LLM 适配器的每一环都通了。Electron 窗口钉子已可构建可启动，窗口内的真实流式观感
需要你本机最后确认（见文末「只能由你完成的部分」）。

---

## 1. 本周交付（按依赖顺序）

### 1.1 三包骨架落成并可构建
- `packages/core`（`@dsh-cc/core`）：bridge 协议——`HostEvent` / `UiCommand` /
  `Bridge` 接口 / `toWireEvent`。全部 JSON 可序列化，为 stdio JSON-lines（headless）
  与 MessagePort（utilityProcess）双传输铺路。
- `packages/host`（`@dsh-cc/host`）：`cc-desktop-host` 插件 + boot 链路 + headless 钉子。
  boot 链路复刻 dsh-cc-tui `scripts/run.ts`，但把每个「源码快照锚点」换成 **npm 安装包锚点**
  （dsh-base 补丁层 → win32 补丁层 → `packages/host/cordis.patch.yml` 桌面层），不再需要
  DSH monorepo checkout。
- `packages/desktop`（`@dsh-cc/desktop`）：Electron 壳（零构建 ESM）。Main 进程负责窗口与
  IPC 中继；Agent Host 跑在 `utilityProcess.fork`（`execArgv: ['--expose-internals']`）里，
  崩溃/OOM 不拖垮 UI；Renderer 是 M0 spike 纯 DOM 窗口（Gentle Mist Blue 深色主题），
  react-dom 移植是 M2 的事。
- `tsc -b packages/core packages/host` 通过（`npm run build`，退出码 0）。

### 1.2 仓库配置修复：切到 pnpm（本周最大的坑，详见 §3）
- `.npmrc` → 保留 `auto-install-peers=true`（npm 兼容用），并明确注释：**pnpm ≥ 11 不再
  解析 `.npmrc`**。
- 全部 pnpm 设置迁入 `pnpm-workspace.yaml`：
  - `nodeLinker: hoisted` + `publicHoistPattern: ['*']` —— 产出 npm 风格**扁平树**。这是
    `dsh-app-boot` 的 `healProfilesModuleFallback` 的硬性要求（它 BFS 展平依赖闭包时
    **不做 realpath**，isolated/symlink 布局会让二跳依赖在遍历里消失）。
  - `autoInstallPeers: true`。
  - `allowBuilds`：electron / esbuild / node-pty / koffi / dsh-subprocess-local /
    @google/genai / protobufjs 全部放行（pnpm ≥ 10 默认拦截依赖生命周期脚本）。
- 依赖闭包安装：**538 包，pnpm 几十秒装完**（对照：npm 在这张 peer 图上 >175s 仍未解析完）。
- engines 从 `^22.19 || >=24` 放宽到 `^22.15 || >=24`（本机 22.15 全程通过）。

### 1.3 M0 钉子 A：headless boot 测试（**核心验收，已通过**）
命令：
```bat
set DEEPSEEK_API_KEY=sk-fake-...
npm run headless "你好"
```
观测到的完整事件链（来自会话 SQLite，逐条真实落库）：
```
permission/preset  → danger-full-access
sandbox/mode       → danger-full-access
approval/policy    → never
turn/start         → turn 1
request/header     → provider=deepseek-official model=deepseek-v4-flash reasoningEffort=max
request/context    → contextWindow=1000000
assistant/chunk    → finish reason=error  status=401  code=AUTH
                     "Authentication Fails, Your api key: ****0000 is invalid"
turn/end           → reason=error (AUTH 401)
```
`[boot] boot: cordis tree is up`，`[host] session created: 480a1830-…`，退出码 1。
**401 是预期且理想的结果**——它证明 boot、agent 工厂、agent-loop、llm-deepseek 适配器、
真实 HTTPS、流式解析、错误事件、SQLite 持久化、bridge 回传这一整条管线全部连通。真 key
下这同一根管子会直接吐出流式文本。

本周还顺手修了 headless 钉子的一个语义 bug：`turn/end` 携带错误原因时原来仍退出 0，
现在会以退出码 1 收尾并在 stderr 打 `[turn:error] (AUTH 401) …`——一个会隐藏 401 的
探针没有意义。

### 1.4 M0 钉子 B：Electron 窗口（可构建、可启动）
- `npm run desktop` = `electron packages/desktop`。Electron 43 **没有 postinstall**，
  二进制首次 `require` 才懒下载；本机已用 `npmmirror` 镜像手动跑
  `node node_modules/electron/install.js` 拉好（`dist/electron.exe` 就位）。
- preload 走 `contextBridge` 白名单（onEvent / send / cancel），renderer 纯 DOM 渲染流式 chunk。
- **窗口内的真实流式观感需要你本机跑一次确认**（见 §5）。

### 1.5 验证脚本
- `npm run check:native`：**通过**。`@deepseek-ai/dsh-session-persistence-sqlite` 在本机
  加载成功（node v22.15.0 / ABI 127 / win32-x64），导出 `SqliteSessionPersistence`、
  `SCHEMA_VERSION`、`default`。关键结论：该后端走 **node:sqlite（内置，实验性）**，
  **没有外部原生绑定**，因此 Electron/Node ABI 漂移对它天然免疫——这是选型时的关键赌注，
  现已实机验证。唯一提示是 `ExperimentalWarning: SQLite is an experimental feature`，
  无害。
- `npm run bench:ipc`：**通过**。burst 20000 chunk-sized 信封 255ms 完成
  （≈78.5k 信封/秒往返）；paced 100msg/s + 心跳 10s，max rtt **7.19ms**（预算 <50ms）。
  注：本周修了 bench 的一个真 bug——echo 处理器原来读 `echo.seq`（恒为 undefined，导致
  延迟统计恒 0、PASS 是空话），改为读 `echo.event.seq` 后数字才真实。

---

## 2. 会话互通（与 TUI 的共享存储）

桌面层补丁把 SQLite 存储路径钉死为 `DSH_CC_SESSION_ROOT ?? ~/.dsh-cc/sessions.sqlite`，
与 dsh-cc-tui 完全一致（已对照 dsh-cc-tui `cordis.patch.yml` 逐字核对）。桌面发起的会话
480a1830-… 就落在该库里，TUI 端 `dsh-cc --resume` 可见。`DSH_HOME` 刻意用
`~/.dsh-cc-desktop`（独立于 TUI 的 profile/诊断状态），但**会话库是共享的**——这是
「同一份会话存储」承诺的落点。`DSH_CC_DESKTOP_JSONL=1` 是 ABI 逃生门（弃 sqlite 改
jsonl，代价是会话不再与 TUI 共享）。

---

## 3. 本周踩的坑与解法（知识沉淀，按代价排序）

1. **npm 解析器在 @deepseek-ai peer 图上卡死（>175s 未完成）→ 改用 pnpm。**
   rc 线把兄弟包声明为 peerDependencies，npm 的解析器处理这张图极慢；pnpm 几十秒。
2. **pnpm ≥ 11 不再读 `.npmrc`。** 表现为 `.npmrc` 里写了 `node-linker=hoisted` 但装出来
   仍是 isolated。`pnpm config get node-linker` 返回 undefined 即为证据。设置必须写进
   `pnpm-workspace.yaml`（camelCase：`nodeLinker` / `autoInstallPeers` /
   `publicHoistPattern` / `allowBuilds`）。
3. **isolated/symlink 布局会打断 DSH loader 的二跳解析。** `healProfilesModuleFallback`
   BFS 展平依赖闭包时不做 realpath，isolated 布局下 zod/yaml/sharp 等二跳依赖在遍历里
   消失，导致 boot 时报一串 "Cannot find package 'zod' imported from …" 级别的错。
   解法：`nodeLinker: hoisted` + `publicHoistPattern: ['*']` 产出根节点扁平树，
   healer 的 node_modules 查找序即可命中。这是本周最隐蔽、代价最高的一个坑。
4. **`workspace:*` 协议。** host 依赖 core、desktop 依赖 host，必须写 `"workspace:*"`，
   否则 pnpm 会去 registry 找 `@dsh-cc/*` 报 ERR_PNPM_FETCH_404。
5. **pnpm ≥ 10 默认拦截依赖生命周期脚本（ERR_PNPM_IGNORED_BUILDS，退出码 1）。**
   必须在 `allowBuilds` 里逐个放行（node-pty 的 prebuild + conpty.dll、koffi 的 prebuild、
   esbuild、dsh-subprocess-local 的 spawn helper 都依赖这步）。
6. **Electron 43 无 postinstall，二进制懒下载。** 首次 require 才触发下载；国内网络用
   `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` +
   `node node_modules/electron/install.js` 预拉。
7. **bridge 的模块实例分裂。** boot 入口（tsx 跑 `src/`）和 Loader 经 `lib/` 引入的插件是
   两个模块实例，普通模块级 `let` 会让插件侧永远拿不到 bridge。解法：slot 挂在
   `globalThis[Symbol.for('dsh-cc.desktop.bridge')]` 上，进程全局唯一。
8. **node:sqlite 在 Node 22.15 上无需 flag（实验性但可用）。** 仅一条
   ExperimentalWarning。这正是选它而非 better-sqlite3 的原因——无原生绑定，ABI 免疫。
9. **HMR 需要 `--expose-internals`**，desktop 补丁层因此显式关闭 hmr；启动脚本保留该
   flag（`node --expose-internals --import tsx/esm …`）。

---

## 4. 当前可复现的最小路径

```bat
pnpm install                     :: 几十秒，退出码 0
npm run build                    :: tsc -b，退出码 0
npm run check:native             :: OK
npm run bench:ipc                :: PASS（paced max rtt 7.19ms）
set DEEPSEEK_API_KEY=sk-fake-...
npm run headless "你好"          :: cordis 树起来，真实 401，退出码 1
```

---

## 5. 只能由你本机完成的部分（我这边无法代劳）

1. **真 key 流式对话**：`setx DEEPSEEK_API_KEY sk-...`（或写入仓库根 `.env`）后
   `npm run headless "你好，介绍一下你自己"`，应看到**真实流式文本**逐字吐出、退出码 0。
   （假 key 已证明管线全通，真 key 只差认证这一步。）
2. **Electron 窗口观感**：`npm run desktop`，窗口内应看到流式回复渲染（M0 纯文本即可）。
3. **TUI resume 互通抽测**：桌面发起一个会话 → TUI 侧 `dsh-cc --resume <id>` 接续，
   验证共享 `~/.dsh-cc/sessions.sqlite` 双向可见。
4. sqlite 本机 ABI 已由 `check:native` 覆盖（走 node:sqlite，无外部原生绑定）——如果你在
   **另一台** Windows 机器上复跑，建议再跑一次 `npm run check:native` 留档。

---

## 6. 下一步（指向 M1）

- M1 起 `@dsh-cc/core` 承接 channel/commands 视图模型；问卷（ask_user_question）接线
  （当前模型提问会挂起）；会话锁（双端同开会话无锁）。
- 斜杠命令 / rewind / 状态栏指标排 M2–M3；react-dom 移植 Renderer 排 M2。

---

## 7. 补记：packages/host 凭空消失事件（Electron = Node 24 的 junction 陷阱）

**现象**：`npm run desktop` 启动时，boot 日志正常走到 loader 阶段后报
`Cannot find package '…\profiles\node_modules\@dsh-cc\host\index.js'`；同时发现
`packages/host/` 下**全部源码（src/、lib/、package.json、补丁 yml）被删空**。
得益于首个 commit 已入库，`git restore` 秒级找回。

**根因**（已用对照实验钉死）：
- boot.ts 的链接步骤对 `profiles\node_modules\@dsh-cc\host`（一个指向
  `packages/host` 的 junction）执行 `rmSync(…, { recursive: true })` 清理旧链接。
- **Node 22**（系统 node，headless 路径）：junction 被正确识别为符号链接，只删链接，
  目标无损——所以所有 headless 测试安然无恙。
- **Electron 43 内嵌的是 Node 24.18.1**：同样 `lstatSync().isSymbolicLink() === true`，
  但 `rmSync(recursive)` 会**穿透 junction 把目标目录内容一并删光**。桌面端每次启动
  都在删自己的宿主包——先删后导入，于是 loader 在空目录上摔出 legacy index.js 错误。

**修复**：`removeLinkOrDir()`（boot.ts）——信任 lstat、链接只 unlink、真目录才递归，
外加「目录若能被 unlink 则是 reparse point」的双保险；并在注释里刻下事故全文。

**附带发现/加固**：
- `pnpm install` 的 up-to-date 快路径**不会**补回被删的 project 级 workspace 链接
  （`--force` 也不会）——全量 wipe 重装才可靠。已照做。
- 新增 `npm run probe:desktop`（`scripts/probe-desktop-boot.mjs`）：无窗口地在
  Electron 运行时里跑完整 boot（假 key + 临时会话库），PASS：hello + session/attached，
  boot 后 packages/host 完好。这颗钉子以后每次动 boot 链路都应跑一遍——**系统 node
  通过 ≠ Electron 通过**，两者的 Node 大版本不同（22 vs 24）。
- 桌面端运行时是 Node 24：node:sqlite 探针在 Electron 内同样通过（session 正常落库）。
- PowerShell 里 `set X=…` 只设 shell 局部变量、不进环境；README 已改为
  `$env:DEEPSEEK_API_KEY = "…"` 优先的写法。
