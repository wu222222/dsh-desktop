/** Renderer/preload probe for the Harness parity surfaces. */
import { app, BrowserWindow, ipcMain } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const entry = path.join(repoRoot, 'packages', 'desktop', 'dist', 'renderer', 'index.html')
const preload = path.join(repoRoot, 'packages', 'desktop', 'src', 'preload', 'preload.mjs')
if (!existsSync(entry)) {
  console.log('[parity-ui] FAIL — built renderer missing')
  process.exit(1)
}

const uiCommands = []
ipcMain.on('dsh-cc:ui', (_event, command) => uiCommands.push(command))

let failures = 0
function check(name, condition) {
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${name}`)
  if (!condition) failures++
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, preload },
  })

  win.webContents.on('did-finish-load', async () => {
    for (let i = 0; i < 50; i++) {
      if (await win.webContents.executeJavaScript('typeof window.dshcc === "object"').catch(() => false)) break
      await sleep(100)
    }

    const send = (event) => win.webContents.send('dsh-cc:host', { v: 1, ...event })
    send({ type: 'hello', host: 'parity-ui-probe', pid: 0, nodeVersion: process.version, electron: true, dshHome: '', sessionsRoot: '' })
    send({ type: 'session/attached', sessionId: 'session-current', resumed: false, cwd: 'C:\\work\\alpha' })
    send({ type: 'session/event', sessionId: 'session-current', event: { seq: 0, type: 'session/title', data: { title: 'Current session' } } })
    send({ type: 'session/event', sessionId: 'session-current', event: {
      seq: 1, type: 'assistant/message', data: {
        message: { id: 'assistant-message-1', content: [{ type: 'text', text: 'A finalized assistant reply.' }] },
      },
    } })
    send({
      type: 'sessions/listed', requestId: 'sessions-1', total: 3, offset: 0, limit: 20,
      workspaces: [
        { id: 'workspace-alpha', title: 'Alpha project', path: 'C:\\work\\alpha', sessionIds: ['session-current', 'session-old'] },
        { id: 'web:C:\\work\\beta', title: 'DSH Web · beta', path: 'C:\\work\\beta', sessionIds: ['web-session'] },
      ],
      items: [
        { sessionId: 'session-current', createdAt: Date.now(), cwd: 'C:\\work\\alpha', title: 'Current session', source: 'desktop', live: true, persisted: true, workspaceId: 'workspace-alpha', workspaceTitle: 'Alpha project', workspacePath: 'C:\\work\\alpha', agentPreset: 'standard' },
        { sessionId: 'session-old', createdAt: Date.now() - 1000, cwd: 'C:\\work\\alpha', title: 'Old session', source: 'desktop', live: false, persisted: true, workspaceId: 'workspace-alpha', workspaceTitle: 'Alpha project', workspacePath: 'C:\\work\\alpha', agentPreset: 'cordis' },
        { sessionId: 'web-session', createdAt: Date.now() - 2000, cwd: 'C:\\work\\beta', title: 'Web read only', source: 'dsh-web', live: false, persisted: true, workspaceId: 'web:C:\\work\\beta', workspaceTitle: 'DSH Web · beta', workspacePath: 'C:\\work\\beta' },
      ],
    })
    send({
      type: 'agent-presets/listed', sessionId: 'session-current', current: 'standard', blank: true,
      items: [
        { id: 'standard', name: '标准模式', description: '完整编码 Agent', trust: 'system', isDefault: true },
        { id: 'code', name: 'PTC 模式', description: '程序化工具调用', trust: 'system', isDefault: false },
        { id: 'minimal', name: '极简模式', description: '最小工具集', trust: 'system', isDefault: false },
        { id: 'cordis', name: '创造模式', description: '可读取与创作 Harness 组合', trust: 'system', isDefault: false },
      ],
    })
    send({
      type: 'plugins/listed', requestId: 'plugins-1', items: [
        { entryId: 'builtin-tools', moduleName: '@deepseek-ai/dsh-tools', enabled: true, fiberPhase: 'active', managed: false },
        { entryId: 'my-plugin', moduleName: '@example/my-plugin', enabled: false, fiberPhase: null, managed: true, restartRequired: true },
      ],
    })
    send({ type: 'message-feedback/listed', sessionId: 'session-current', items: [] })
    await sleep(250)

    const sidebar = await win.webContents.executeJavaScript(`(() => {
      const rows = [...document.querySelectorAll('.sidebar-item-row')];
      return {
        groups: [...document.querySelectorAll('.workspace-group-head strong')].map((el) => el.textContent),
        rows: rows.length,
        actions: document.querySelectorAll('.session-row-actions').length,
        webActions: rows.find((row) => row.textContent.includes('Web read only'))?.querySelectorAll('.session-row-actions').length ?? -1,
        agentButton: document.querySelector('.composer-agent-button')?.textContent ?? '',
      };
    })()`)
    check('sessions are grouped under workspace headings', sidebar.groups.includes('Alpha project') && sidebar.groups.includes('DSH Web · beta'))
    check('Desktop sessions have actions while DSH Web stays read-only', sidebar.rows === 3 && sidebar.actions === 2 && sidebar.webActions === 0)
    check('current Agent mode is visible beside the composer', sidebar.agentButton.includes('标准模式'))

    await win.webContents.executeJavaScript(`document.querySelector('.composer-agent-button').click()`)
    await sleep(80)
    const presets = await win.webContents.executeJavaScript(`(() => ({
      open: !!document.querySelector('[aria-label="Agent 模式"]'),
      cards: [...document.querySelectorAll('.preset-card strong')].map((el) => el.textContent),
      selected: document.querySelectorAll('.preset-card.selected').length,
    }))()`)
    check('Agent picker renders all four official modes', presets.open && ['标准模式', 'PTC 模式', '极简模式', '创造模式'].every((name) => presets.cards.includes(name)))
    check('Agent picker marks the current composition', presets.selected === 1)
    await win.webContents.executeJavaScript(`document.querySelector('[aria-label="Agent 模式"] header button').click()`)

    await win.webContents.executeJavaScript(`document.querySelector('.composer-model-button').click()`)
    await sleep(60)
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('.settings-tabs button')].find((el) => el.textContent.includes('插件设置')).click()`)
    await sleep(80)
    const plugins = await win.webContents.executeJavaScript(`(() => ({
      settingsOpen: !!document.querySelector('[aria-label="设置"]'),
      activeTab: document.querySelector('.settings-tabs .active')?.textContent ?? '',
      contentOpen: !!document.querySelector('[aria-label="插件管理"]'),
      rows: document.querySelectorAll('.plugin-row').length,
      readonly: document.querySelectorAll('.readonly-label').length,
      managedButtons: document.querySelectorAll('.plugin-row button').length,
      warning: document.querySelector('.plugin-warning')?.textContent ?? '',
    }))()`)
    check('plugin settings live in the unified settings window', plugins.settingsOpen && plugins.activeTab === '插件设置' && plugins.contentOpen)
    check('plugin panel separates builtin inventory from managed entries', plugins.rows === 2 && plugins.readonly === 1 && plugins.managedButtons === 2)
    check('plugin panel explains local-code authority and restart semantics', plugins.warning.includes('本地代码') && plugins.warning.includes('重启'))
    await win.webContents.executeJavaScript(`document.querySelector('[aria-label="设置"] header button').click()`)

    await win.webContents.executeJavaScript(`document.querySelector('.new-chat').click()`)
    await sleep(60)
    const newSession = await win.webContents.executeJavaScript(`!!document.querySelector('[aria-label="新建会话"]')`)
    check('new session dialog opens from sidebar', newSession)
    await win.webContents.executeJavaScript(`document.querySelector('[aria-label="新建会话"] header button').click()`)
    await sleep(40)
    const composerMetrics = await win.webContents.executeJavaScript(`document.querySelectorAll('.composer-metrics > *').length > 0`)
    check('context/tps metrics live below composer', composerMetrics)

    send({ type: 'subagents/listed', sessionId: 'session-current', items: [
      { id: 'child-1', parentId: 'session-current', depth: 1, kind: 'child', activity: 'running', mode: 'continuable', label: 'UI Reviewer', hasChildren: false },
    ] })
    send({ type: 'skills/listed', sessionId: 'session-current', items: [
      { name: 'review', description: 'Review the code' },
    ] })
    await sleep(80)
    await win.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('.composer textarea');
      const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      set.call(ta, '@');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await sleep(80)
    const atMenu = await win.webContents.executeJavaScript(`(() => ({
      open: !!document.querySelector('.slash-menu.reference-menu'),
      text: document.querySelector('.slash-menu.reference-menu')?.textContent ?? '',
    }))()`)
    check('composer @ trigger lists continuable subagents', atMenu.open && atMenu.text.includes('UI Reviewer'))
    await win.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('.composer textarea');
      const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      set.call(ta, '/rev');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await sleep(80)
    const skillMenu = await win.webContents.executeJavaScript(`document.querySelector('.slash-menu')?.textContent ?? ''`)
    check('composer / trigger lists human-invocable skills', skillMenu.includes('/review'))
    await win.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('.composer textarea');
      const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      set.call(ta, '');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await sleep(40)

    const kbdCount = await win.webContents.executeJavaScript(`document.querySelectorAll('kbd').length`)
    check('keyboard hint elements are rendered', kbdCount >= 1)
    await win.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))`)
    await sleep(40)
    check('Ctrl+N shortcut sends /new command', uiCommands.some((item) => item.type === 'command/run' && item.text === '/new'))

    const viewTabs = await win.webContents.executeJavaScript(`(() => ({
      labels: [...document.querySelectorAll('[aria-label="会话视图"] [role="tab"]')].map((el) => el.textContent),
      selected: document.querySelector('[aria-label="会话视图"] [aria-selected="true"]')?.dataset.view,
      trajectoryIsUtility: [...document.querySelectorAll('.topbar .workspace-btn')].some((el) => el.textContent.includes('轨迹')),
    }))()`)
    check('conversation views use the official Web-style tab rail', viewTabs.labels.join('/') === '对话/轨迹' && viewTabs.selected === 'chat' && !viewTabs.trajectoryIsUtility)
    await win.webContents.executeJavaScript(`document.querySelector('[aria-label="会话视图"] [data-view="trajectory"]').click()`)
    await sleep(80)
    const trajectory = await win.webContents.executeJavaScript(`(() => ({
      open: !!document.querySelector('[aria-label="会话轨迹"]'),
      text: document.querySelector('[aria-label="会话轨迹"]')?.textContent ?? '',
      selected: document.querySelector('[aria-label="会话视图"] [aria-selected="true"]')?.dataset.view,
    }))()`)
    check('raw event trajectory is available without browser-only APIs', trajectory.open && trajectory.text.includes('session/title') && trajectory.selected === 'trajectory')
    await win.webContents.executeJavaScript(`document.querySelector('.trajectory-event')?.click()`)
    await sleep(80)
    const trajectoryInspector = await win.webContents.executeJavaScript(`!!document.querySelector('.trajectory-inspector')`)
    check('trajectory event opens inspector', trajectoryInspector)
    await win.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await sleep(60)
    const trajectoryClosed = await win.webContents.executeJavaScript(`!document.querySelector('[aria-label="会话轨迹"]')`)
    check('Escape closes trajectory', trajectoryClosed)
    const copyActions = await win.webContents.executeJavaScript(`document.querySelectorAll('.copy-btn').length`)
    check('assistant messages expose copy action', copyActions >= 1)
    await win.webContents.executeJavaScript(`document.querySelector('.copy-btn')?.click()`)
    await sleep(80)
    const copyFeedback = await win.webContents.executeJavaScript(`document.querySelector('.copy-btn')?.textContent ?? ''`)
    check('copy button gives visual feedback', copyFeedback === '✓' || copyFeedback === '已复制')

    await win.webContents.executeJavaScript(`document.querySelector('.message-feedback-actions button').click()`)
    await sleep(80)
    check('assistant thumbs-up uses the durable message-feedback bridge', uiCommands.some((item) =>
      item.type === 'message-feedback/put' && item.messageId === 'assistant-message-1' && item.rating === 'positive' && item.ifVersion === null))
    send({
      type: 'message-feedback/listed', sessionId: 'session-current',
      items: [{ messageId: 'assistant-message-1', rating: 'positive', version: 'feedback-version-1', createdAt: 1, updatedAt: 1 }],
    })
    await sleep(80)
    const selectedFeedback = await win.webContents.executeJavaScript(`document.querySelectorAll('.message-feedback-actions button.selected').length`)
    check('persisted message rating is reflected on the transcript row', selectedFeedback === 1)
    await win.webContents.executeJavaScript(`document.querySelector('.message-feedback-actions button.selected').click()`)
    await sleep(80)
    check('clicking an active rating sends versioned delete', uiCommands.some((item) =>
      item.type === 'message-feedback/delete' && item.ifVersion === 'feedback-version-1'))

    await win.webContents.executeJavaScript(`(() => {
      window.prompt = () => 'Renamed from UI';
      document.querySelector('.session-row-actions button[title="重命名会话"]').click();
      document.querySelector('.workspace-group-head button[title="重命名工作区"]').click();
      window.confirm = () => true;
      document.querySelector('.session-row-actions button[title="删除（安全归档）"]').click();
    })()`)
    await sleep(100)
    check('session rename crosses the preload command boundary', uiCommands.some((item) => item.type === 'session/rename' && item.title === 'Renamed from UI'))
    check('workspace rename crosses the preload command boundary', uiCommands.some((item) => item.type === 'workspace/rename' && item.title === 'Renamed from UI'))
    check('delete action sends safe archive rather than a raw message', uiCommands.some((item) => item.type === 'session/archive') && !uiCommands.some((item) => item.type === 'send'))

    console.log(`\n${failures === 0 ? 'HARNESS PARITY UI PASS' : `${failures} CHECK(S) FAILED`}`)
    app.exit(failures === 0 ? 0 : 1)
  })

  win.loadFile(entry)
})
