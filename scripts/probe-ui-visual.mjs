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
    const image = await win.webContents.capturePage()
    const { writeFile } = await import('node:fs/promises')
    await writeFile(output, image.toPNG())
    await win.webContents.executeJavaScript(`document.querySelector('.composer-model-button').click()`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    const report = await win.webContents.executeJavaScript(`(() => ({
      popover: !!document.querySelector('.model-popover'),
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
    const ok = report.popover && report.models === 4 && report.groups === 2 && report.oldCards === 0 && report.topbarPicker === 0 && !report.dormantVisible &&
      managerReport.title === '服务商' && managerReport.rows === 2 && managerReport.addActions === 1 && managerReport.forms === 0 && !managerReport.dormantVisible
    app.exit(ok ? 0 : 1)
  })
  win.loadFile(entry)
})
