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
    await new Promise((resolve) => setTimeout(resolve, 800))
    const image = await win.webContents.capturePage()
    await image.toPNG()
    const { writeFile } = await import('node:fs/promises')
    await writeFile(output, image.toPNG())
    console.log(output)
    app.exit(0)
  })
  win.loadFile(entry)
})
