# Desktop 与 DeepSeek Harness Web 能力差距

审计基线：`deepseek-ai/deepseek-harness` 官方 npm 包 `0.1.0-rc.6`，2026-08-16。
对照对象是官方 Web composition（`dsh-web-app/cordis.patch.yml`）及各 UI 包 README；本项目只修改
`dsh-desktop`，不修改本机 `F:\vibeprojects\dsh` 或任何第三方 TUI。

## 结论

Desktop 已覆盖日常编码主链路，并在本轮补齐了官方命令/工作上下文、图片附件、工具展示与交付文件、
后台任务/子 Agent/Workflow 可视化和会话导出。剩余差距主要是深度诊断视图、每条消息反馈、工作区切换及
插件/预设管理；Web 的 HTTP/LAN/浏览器下载设施不是 Desktop 产品缺陷，不应机械移植。

## 能力矩阵

| 能力 | 官方 ds-harness Web | Desktop 当前状态 | 处理 |
|---|---|---|---|
| Agent 流式对话、思考、工具调用 | 有 | 有 | 已完成 |
| 会话持久化、搜索、切换 | JSONL/Zstd | Desktop SQLite + DSH Web 只读预览 | 已完成；双写隔离 |
| Goal / Plan / Permission / Todo | 官方命令与专用组件 | 官方事件折叠、上下文卡片、输入区控件 | **本轮补齐** |
| 动态命令目录 | Host 每 Agent 发布 | 合并本地原子命令与 `ctx.commands.list/execute` | **本轮补齐** |
| 图片附件 | 粘贴/选择、内容寻址、历史画廊 | 粘贴/拖放/选择、官方 attachment store、懒加载/灯箱 | **本轮补齐** |
| 工具专用展示 | terminal/diff/read/search/web cards | 官方 `presentCall/presentResult` 投影；diff/terminal/路径卡 | **本轮补齐** |
| 交付文件 | 成功 mutation locations、可打开 | 回合级去重清单；Main 成功路径白名单后原生打开 | **本轮补齐** |
| 后台 Jobs | Header 只读列表 | 有数据才出现；运行/停止/完成记录与时长 | **本轮补齐** |
| 子 Agent 目录 | 可展开树与子会话导航 | 完整后代目录、层级/模式/活动状态；暂只读 | 部分完成 |
| Workflow run | 四类持久化事件重建卡片 | Run/Phase/Member 状态卡；缺终止事件标为 interrupted | **本轮补齐** |
| 会话导出 | Web ZIP（JSONL、附件、后代） | 当前所选 Desktop/DSH Web 事件快照 JSON | 部分完成；SQLite 无官方 raw ZIP exporter |
| 多服务商模型 | Models 页面 | 轻量模型选择 + 二级 OpenAI-compatible 配置 | 已完成 |
| ask_user_question | 问卷 UI | 批量问卷、键盘/鼠标、abort | 已完成 |
| Compact / Rewind | compact；Web 无 Desktop 锁语义 | 官方 compact + 原子 fork rewind | Desktop 更完整 |
| Context/TPS | token meter | 分段上下文 + 真实完成后 TPS | 已完成 |
| Tray/系统通知 | 浏览器通知语义 | 四态托盘、去重隐私通知 | Desktop 原生能力 |
| Trajectory | 虚拟化事件账本、时间概览/缩放 | 普通 transcript 已保留工具/推理；无独立诊断视图 | 待补 |
| 每消息 Like/Dislike/Note | sidecar CAS 服务 | `/feedback` 会话反馈已有；逐消息控件未接 | 待补 |
| Skills / `@` 引用 | 输入触发器与候选 | Agent 能使用 skills；输入框无候选 UI | 待补 |
| 工作区选择 | Web directory picker | 原生目录选择；新会话以所选 cwd 建立并原子切换 | **本轮补齐** |
| Agent presets / 插件清单 | Settings/Plugins 页面 | 仅模型服务商管理 | 待补；优先只读清单再开放变更 |
| 自动更新、签名、安装器 | 部署形态相关 | 未打包 | M5 |

## 不应照搬的 Web 专属层

- HTTP server、LAN authority、浏览器 transport 与 reconnect 页面；Desktop 使用 Electron IPC/Utility Process。
- 浏览器 download controller、`HEAD` 预检和浏览器保存行为；Desktop 使用原生保存对话框。
- 浏览器插件 roster/HMR 和页面路由壳；Desktop 只需展示与管理真实 Harness composition。
- Web native-open handshake；Desktop 的 Main Process 直接承担原生打开，但只接受成功 mutation 的精确白名单。

## 后续优先级

1. Trajectory 诊断视图：Host 分页读取事件，Renderer 虚拟化；不能把长会话一次载入 DOM。
2. 每消息反馈：挂载官方 sidecar，按 messageId/version 做 CAS，不写入模型历史。
3. 子 Agent 冷/热会话只读导航，以及 Skills/`@` 候选。
4. Agent preset / plugin inventory 和 M5 打包更新。

## 本轮验证入口

- `probe:command-host` / `probe:command-ui`：动态命令、Goal/Plan/Permission/Todo、Jobs/Subagents、工作区原子切换。
- `probe:attachment-host` / `probe:attachment-ui`：内容寻址图片、日志无 base64/路径、历史懒加载。
- `probe:deliverables`：官方 presentation 合并、成功 mutation 才成为交付文件。
- `probe:native-session-state`：原生打开白名单、会话切换撤权、Desktop/DSH Web 导出快照。
- `probe:workflow-reducer`：四类 Workflow 事件与中断恢复。
