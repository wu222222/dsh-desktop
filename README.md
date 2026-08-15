# dsh-cc-desktop

Claude Code 级 **DeepSeek Harness 桌面客户端** —— 与 [dsh-cc-tui](https://github.com/ccch1mneyyy/dsh-TUI)
共享同一颗 core、同一份会话存储。TUI 管情怀与键盘，桌面端管鼠标、图片与 diff。

> 状态：**M0 钉子**（第 1 周交付）。定位与完整路线图见 dsh-cc-tui 仓库 `docs/desktop-plan.md`。
> 差异化：不做官方 Web UI 的壳 —— 目标是全生态唯一的 CC 级交互桌面端。

## 架构（M0 形态）

```
Electron App
├─ Main Process        窗口 / IPC 中继 / 生命周期（src/main）
├─ Utility Process     Agent Host：in-process boot 整棵 DSH cordis 树，
│                      无 TTY、无 HTTP 端口（崩溃隔离，OOM 不拖垮 UI）
└─ Renderer            M0 spike 窗口（纯 DOM；react-dom 移植是 M2）

三包结构（npm workspaces）：
packages/core      @dsh-cc/core     bridge 协议（M1 起承接 channel/commands 视图模型）
packages/host      @dsh-cc/host     cc-desktop-host 插件 + boot 链路 + headless 钉子
packages/desktop   @dsh-cc/desktop  Electron 壳（零构建 ESM）
```

boot 链路复刻 dsh-cc-tui `scripts/run.ts`，但锚点全部换成 **npm 安装包**
（无需 DSH 源码快照）：dsh-base 补丁层 → windows 补丁层（win32）→
`packages/host/cordis.patch.yml` 桌面层。

**会话互通**：桌面层 SQLite 存储路径与 TUI 完全相同
（`DSH_CC_SESSION_ROOT ?? ~/.dsh-cc/sessions.sqlite`），两端会话互相可见、可 resume。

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

# 2. M0 钉子 B：Electron 窗口流式输出
npm run desktop
npm run probe:desktop   # 无窗口版桌面 boot 探针（假 key + 临时会话库，可随时跑）

# 3. M0 验证脚本
npm run check:native    # sqlite 后端 ABI（node:sqlite 内置，无原生绑定）
npm run bench:ipc       # IPC 吞吐/延迟（burst + 100msg/s paced）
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

- [ ] `npm run headless "…"` 完成一轮流式对话（无 TTY）
- [ ] `npm run desktop` 窗口内看到流式回复（纯文本即可）
- [x] `npm run check:native` 通过（已在 Windows x64 / Node 22.15 实机通过：node:sqlite 无原生绑定，ABI 免疫）；失败则用 JSONL 逃生门复跑并记录
- [x] `npm run bench:ipc` paced 段 max rtt < 50ms（实测 7.19ms；burst 78k 信封/秒）
- [x] 假 key boot 冒烟：cordis 树 headless 全量启动，DeepSeek 真实 401 穿透全链路（退出码 1）
- [x] `npm run probe:desktop`：Electron 运行时（内嵌 Node 24）boot 全通，packages/host 在 boot 后完好
- [ ] TUI 会话 `--resume` 互通抽测（桌面发起 → `dsh-cc --resume` 接续）

## 已知限制（M0）

- 问卷（ask_user_question）未接线：模型提问会挂起，M2 随 core 抽取补齐。
- 斜杠命令/rewind/状态栏指标：M2–M3。
- 双端同时打开同一会话无锁：M2 加会话锁，当前请单端使用。
- Electron 壳暂无托盘/自动更新/签名：M5。

## License

BSD-3-Clause（与 dsh-cc-tui 一致）
