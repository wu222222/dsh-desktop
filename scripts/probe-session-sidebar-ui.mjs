/**
 * Session-sidebar UI probe — loads the built React renderer, injects a
 * `sessions/listed` envelope through the real preload/IPC channel, and
 * asserts the sidebar renders the page, current badge, pagination, search
 * input, and that clicking a row reuses `/resume` (command/run), never a
 * raw user message.
 *
 *   npm run probe:session-sidebar-ui
 */
import { app, BrowserWindow, ipcMain } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const entry = path.join(repoRoot, 'packages', 'desktop', 'dist', 'renderer', 'index.html')
const preload = path.join(repoRoot, 'packages', 'desktop', 'src', 'preload', 'preload.mjs')

if (!existsSync(entry)) {
  console.log('[sidebar-ui] FAIL — built renderer missing. Run `npm run ui:build` first.')
  process.exit(1)
}

const uiCommands = []
ipcMain.on('dsh-cc:ui', (_event, command) => uiCommands.push(command))

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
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

    win.webContents.send('dsh-cc:host', {
      v: 1, type: 'hello', host: 'sidebar-ui-probe', pid: 0, nodeVersion: process.version,
      electron: true, dshHome: '', sessionsRoot: '',
    })
    win.webContents.send('dsh-cc:host', {
      v: 1, type: 'session/attached', sessionId: 'session-current', resumed: false, cwd: 'C:\\work',
    })
    await win.webContents.executeJavaScript(`document.querySelector('.sidebar-toggle').click()`)
    win.webContents.send('dsh-cc:host', {
      v: 1,
      type: 'sessions/listed',
      requestId: 'r1',
      total: 3,
      offset: 0,
      limit: 2,
      items: [
        {
          sessionId: 'session-current', createdAt: Date.now() - 1000, cwd: 'C:\\work',
          title: '当前会话', live: true, persisted: true,
        },
        {
          sessionId: 'session-other', createdAt: Date.now() - 2000, cwd: 'C:\\other',
          title: '另一个会话', live: false, persisted: true,
        },
      ],
    })

    await sleep(150)
    const report = await win.webContents.executeJavaScript(`(() => ({
      open: !!document.querySelector('.session-sidebar'),
      items: [...document.querySelectorAll('.sidebar-item')].map((el) => el.textContent),
      current: document.querySelectorAll('.sidebar-item.current').length,
      hasSearch: !!document.querySelector('.sidebar-search input'),
      pager: document.querySelector('.sidebar-pager')?.textContent ?? '',
    }))()`)
    check('sidebar opens from topbar button', report.open)
    check('two listed sessions render', report.items.length === 2)
    check('current session is marked', report.current === 1)
    check('search input and pager render', report.hasSearch && report.pager.includes('/ 2'))

    await win.webContents.executeJavaScript(`(() => {
      const buttons = [...document.querySelectorAll('.sidebar-item')];
      buttons.find((b) => b.textContent.includes('另一个会话')).click();
    })()`)
    await sleep(100)
    const command = uiCommands.find((c) => c?.type === 'command/run')
    check('row click reuses /resume', command?.text === '/resume session-other')
    check('row click is not a user message', !uiCommands.some((c) => c?.type === 'send'))

    console.log(`\n${failures === 0 ? 'SESSION SIDEBAR UI PASS' : `${failures} CHECK(S) FAILED`}`)
    app.exit(failures === 0 ? 0 : 1)
  })

  win.loadFile(entry)
})
