/**
 * Rewind UI probe — verifies the transcript user row exposes the official
 * rewind anchor as a command:
 *
 *   - a user row with a seq renders a ↶ button;
 *   - clicking it sends `/rewind <seq>` through the command bridge;
 *   - it never sends a raw user message;
 *   - the slash menu includes /rewind with its argument hint.
 *
 *   npm run probe:rewind-ui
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
  console.log('[rewind-ui] FAIL — built renderer missing. Run `npm run ui:build` first.')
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
    win.webContents.send('dsh-cc:host', { v: 1, type: 'hello', host: 'rewind-ui-probe', pid: 0, nodeVersion: process.version, electron: true, dshHome: '', sessionsRoot: '' })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'session/attached', sessionId: 'rewind-session', resumed: false, cwd: '' })
    win.webContents.send('dsh-cc:host', {
      v: 1, type: 'session/event', sessionId: 'rewind-session',
      event: { type: 'user/message', seq: 5, time: Date.now(), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '回退锚点' }] } },
    })
    await sleep(150)
    let report = await win.webContents.executeJavaScript(`(() => ({
      userText: document.querySelector('.row.user .user-text')?.textContent ?? '',
      hasButton: !!document.querySelector('.row.user .rewind-btn'),
    }))()`)
    check('user row renders with a rewind button', report.userText.includes('回退锚点') && report.hasButton)

    await win.webContents.executeJavaScript(`document.querySelector('.rewind-btn').click()`)
    await sleep(100)
    const command = uiCommands.find((c) => c?.type === 'command/run')
    check('rewind button sends /rewind <seq>', command?.text === '/rewind 5')
    check('rewind button is not a user message', !uiCommands.some((c) => c?.type === 'send'))

    // Slash menu must expose the new command too.
    await win.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('.composer textarea');
      const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      set.call(ta, '/rew');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await sleep(80)
    report = await win.webContents.executeJavaScript(`(() => ({
      menu: [...document.querySelectorAll('.slash-item')].map((el) => el.textContent).join('|'),
      hint: document.querySelector('.slash-hint')?.textContent ?? '',
    }))()`)
    check('/rewind appears in the registry menu', report.menu.includes('/rewind <seq>'))
    check('/rewind shows its argument hint', report.hint.includes('/rewind <seq>'))

    console.log(`\n${failures === 0 ? 'REWIND UI PASS' : `${failures} CHECK(S) FAILED`}`)
    app.exit(failures === 0 ? 0 : 1)
  })

  win.loadFile(entry)
})
