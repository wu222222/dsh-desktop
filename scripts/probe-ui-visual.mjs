/** Capture the polished empty workspace with representative session data. */
import { app, BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

app.disableHardwareAcceleration()
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const entry = path.join(root, 'packages', 'desktop', 'dist', 'renderer', 'index.html')
const preload = path.join(root, 'packages', 'desktop', 'src', 'preload', 'preload.mjs')
const output = path.join(tmpdir(), 'dsh-desktop-workspace.png')
const pickerOutput = path.join(tmpdir(), 'dsh-desktop-model-picker.png')
const providersOutput = path.join(tmpdir(), 'dsh-desktop-provider-manager-v3.png')
if (!existsSync(entry)) process.exit(1)

app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false, width: 1440, height: 920, backgroundColor: '#0b0f14',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, preload },
  })
  win.webContents.on('did-finish-load', async () => {
    win.webContents.send('dsh-cc:host', { v: 1, type: 'hello', pid: 3210, nodeVersion: process.version, electron: true, sessionsRoot: '', dshHome: '' })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'session/attached', sessionId: '8b7dd61f-7b21-43ad-a77d-33b903ca2f77', resumed: false, cwd: 'F:\\vibeprojects\\dsh-desktop' })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'model/changed', sessionId: '8b7dd61f-7b21-43ad-a77d-33b903ca2f77', provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'permission/state', sessionId: '8b7dd61f-7b21-43ad-a77d-33b903ca2f77', current: 'workspace-write', options: [
      { value: 'read-only', name: 'Read only' }, { value: 'workspace-write', name: 'Workspace write' }, { value: 'danger-full-access', name: 'Full access' },
    ] })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'jobs/listed', sessionId: '8b7dd61f-7b21-43ad-a77d-33b903ca2f77', items: [
      { id: 'bash-1', kind: 'bash', label: 'npm run test', status: 'running', startedAt: Date.now() - 8200 },
    ] })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'subagents/listed', sessionId: '8b7dd61f-7b21-43ad-a77d-33b903ca2f77', items: [
      { id: 'reviewer-1', parentId: '8b7dd61f-7b21-43ad-a77d-33b903ca2f77', depth: 1, kind: 'child', activity: 'running', mode: 'continuable', label: 'UI Reviewer', hasChildren: false },
    ] })
    const sendEvent = (event) => win.webContents.send('dsh-cc:host', { v: 1, type: 'session/event', sessionId: '8b7dd61f-7b21-43ad-a77d-33b903ca2f77', event })
    sendEvent({ type: 'todo/write', seq: 1, data: { todos: [
      { content: '审计官方 Harness 能力', status: 'completed' },
      { content: '补齐 Desktop 高价值交互', status: 'in_progress' },
      { content: '完成全量回归', status: 'pending' },
    ] } })
    sendEvent({ type: 'goal/change', seq: 2, data: { operation: 'create', roundsStarted: 3, goal: { id: 'goal-1', revision: 1, objective: '补齐 Desktop 与 ds-harness 的关键差距', phase: 'active', maxGoalRounds: 12 } } })
    sendEvent({ type: 'turn/start', seq: 3, data: { turn: 1 } })
    sendEvent({ type: 'user/message', seq: 4, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '把缺少的官方能力接到桌面端，并保持界面简洁。' }] } })
    sendEvent({ type: 'tool/call', seq: 5, data: { turn: 1, step: 1, callId: 'edit-1', name: 'write', arguments: '{"path":"packages/desktop/src/ui/App.tsx"}' } })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'tool/presentation', sessionId: '8b7dd61f-7b21-43ad-a77d-33b903ca2f77', seq: 5, callId: 'edit-1', for: 'call', view: { card: 'diff', title: '更新桌面工作区', locations: [{ path: 'packages/desktop/src/ui/App.tsx' }], diffs: [{ path: 'packages/desktop/src/ui/App.tsx', oldText: '', newText: '/* Harness parity surfaces */' }] } })
    sendEvent({ type: 'tool/result', seq: 6, data: { turn: 1, step: 1, message: { source: { callId: 'edit-1' }, content: [{ isError: false, content: [{ type: 'text', text: 'updated' }] }] } } })
    sendEvent({ type: 'assistant/message', seq: 7, data: { turn: 1, step: 2, message: { content: [{ type: 'text', text: '已接通官方命令、工作上下文与交付文件，并保持服务商入口为轻量二级面板。' }] } } })
    sendEvent({ type: 'turn/end', seq: 8, data: { turn: 1, reason: { kind: 'completed' } } })
    win.webContents.send('dsh-cc:host', {
      v: 1, type: 'sessions/listed', requestId: 'visual', total: 5, offset: 0, limit: 20,
      items: [
        { sessionId: '8b7dd61f-7b21-43ad-a77d-33b903ca2f77', createdAt: Date.now(), cwd: 'F:\\vibeprojects\\dsh-desktop', title: '优化桌面端交互体验', source: 'desktop', live: true, persisted: true },
        { sessionId: '7b139fbd-192a-4519-baf3-8db3c2cb0e94', createdAt: Date.now() - 1800000, cwd: 'F:\\vibeprojects\\dsh-desktop', title: '长会话恢复与问题排查', source: 'dsh-web', live: false, persisted: true },
        { sessionId: 'c0ca6758-d468-4cc1-b01f-aaf6892065df', createdAt: Date.now() - 86400000, cwd: 'F:\\vibeprojects\\dsh', title: 'Harness 插件架构分析', source: 'dsh-web', live: false, persisted: true },
        { sessionId: 'ef9df98a-2001-41a8-bb9a-44e4057550db', createdAt: Date.now() - 172800000, cwd: 'F:\\vibeprojects\\dsh-desktop', title: '斜杠命令实现', source: 'desktop', live: false, persisted: true },
      ],
    })
    win.webContents.send('dsh-cc:host', {
      v: 1, type: 'providers/listed', requestId: 'visual-providers',
      items: [
        { id: 'deepseek-official', name: 'DeepSeek', active: true, configurable: true, models: [
          { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
          { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
        ], credential: { configured: true, writable: true, source: 'env' } },
        { id: 'openrouter', name: 'OpenRouter', active: true, configurable: true, declared: true, models: [
          { id: 'anthropic/claude-sonnet-4.6', name: 'Claude Sonnet 4.6' },
          { id: 'qwen/qwen3-coder', name: 'Qwen3 Coder' },
        ], credential: { configured: true, writable: true, source: 'file' } },
        { id: 'unused-dormant', name: 'Dormant Provider', active: false, configurable: true, models: [], credential: { configured: false, writable: true } },
      ],
    })
    await new Promise((resolve) => setTimeout(resolve, 800))
    const parityReport = await win.webContents.executeJavaScript(`(() => ({
      goal: !!document.querySelector('.goal-card'),
      todo: !!document.querySelector('.todo-card'),
      deliverables: document.querySelectorAll('.produced-files button').length,
      activity: document.querySelectorAll('.harness-activity > button').length,
      settingsEntry: !!document.querySelector('.composer-model-button'),
      viewTabs: [...document.querySelectorAll('[aria-label="会话视图"] [role="tab"]')].map((el) => el.textContent).join('/'),
    }))()`)
    console.log('[visual] harness parity:', JSON.stringify(parityReport))
    win.showInactive()
    await new Promise((resolve) => setTimeout(resolve, 300))
    const image = await win.webContents.capturePage()
    const { writeFile } = await import('node:fs/promises')
    await writeFile(output, image.toPNG())
    await win.webContents.executeJavaScript(`document.querySelector('.composer-model-button').click()`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    const report = await win.webContents.executeJavaScript(`(() => ({
      popover: !!document.querySelector('.settings-panel-unified') && document.querySelector('.settings-tabs .active')?.textContent === '设置',
      models: document.querySelectorAll('.model-option').length,
      groups: document.querySelectorAll('.model-group').length,
      oldCards: document.querySelectorAll('.provider-card').length,
      topbarPicker: document.querySelectorAll('.topbar .model-switch').length,
      dormantVisible: document.body.textContent.includes('Dormant Provider'),
    }))()`)
    console.log('[visual] compact picker:', JSON.stringify(report))
    const pickerImage = await win.webContents.capturePage()
    await writeFile(pickerOutput, pickerImage.toPNG())
    await win.webContents.executeJavaScript(`document.querySelector('.manage-providers').click()`)
    await new Promise((resolve) => setTimeout(resolve, 600))
    const managerReport = await win.webContents.executeJavaScript(`(() => ({
      title: document.querySelector('.model-popover-head strong')?.textContent,
      rows: document.querySelectorAll('.provider-row').length,
      addActions: document.querySelectorAll('.provider-add-row').length,
      forms: document.querySelectorAll('.compact-provider-form').length,
      dormantVisible: document.body.textContent.includes('Dormant Provider'),
    }))()`)
    console.log('[visual] compact provider manager:', JSON.stringify(managerReport))
    win.showInactive()
    await new Promise((resolve) => setTimeout(resolve, 250))
    const providersImage = await win.webContents.capturePage()
    await writeFile(providersOutput, providersImage.toPNG())
    console.log(output)
    console.log(pickerOutput)
    console.log(providersOutput)
    const ok = parityReport.goal && parityReport.todo && parityReport.deliverables === 1 && parityReport.activity === 2 && parityReport.settingsEntry && parityReport.viewTabs === '对话/轨迹' &&
      report.popover && report.models === 4 && report.groups === 2 && report.oldCards === 0 && report.topbarPicker === 0 && !report.dormantVisible &&
      managerReport.title === '服务商' && managerReport.rows === 2 && managerReport.addActions === 1 && managerReport.forms === 0 && !managerReport.dormantVisible
    app.exit(ok ? 0 : 1)
  })
  win.loadFile(entry)
})
