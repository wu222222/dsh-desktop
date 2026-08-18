/**
 * Full desktop end-to-end probe — reproduces src/main/main.mjs wiring in a
 * hidden window: starts the Agent Host, forwards host→renderer events, relays
 * renderer→host commands, loads the built React renderer, then SIMULATES THE
 * USER TYPING into the composer and pressing Enter (real React controlled-input
 * path), and asserts the turn round-trips into the DOM. Uses a fake key, so the
 * turn ends in a 401 error turn — enough to prove the whole loop.
 *
 *   npm run probe:e2e
 * exit 0 = typed message round-tripped into the DOM · 1 = broken.
 */
import { app, BrowserWindow, ipcMain } from 'electron'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { existsSync, mkdtempSync } from 'node:fs'

app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')
app.commandLine.appendSwitch('disable-gpu-compositing')
app.commandLine.appendSwitch('in-process-gpu')

process.env.DEEPSEEK_API_KEY ??= 'sk-fake-e2e-000000'
const dshHome = mkdtempSync(path.join(tmpdir(), 'dsh-e2e-probe-'))
process.env.DSH_HOME = dshHome
process.env.DSH_DESKTOP_USER_DATA = dshHome
process.env.DSH_CC_SESSION_ROOT = path.join(dshHome, 'sessions.sqlite')

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const entry = path.join(repoRoot, 'packages', 'desktop', 'dist', 'renderer', 'index.html')
const preload = path.join(repoRoot, 'packages', 'desktop', 'src', 'preload', 'preload.mjs')

if (!existsSync(entry)) {
  console.log('[e2e] FAIL — built renderer missing. Run `npm run ui:build`.')
  process.exit(1)
}

const { startHost } = await import(
  pathToFileURL(path.join(repoRoot, 'packages', 'desktop', 'src', 'main', 'host-process.mjs')).href
)

let win
let host
let rendererReady = false
let attached = false
let sent = false
let sendPending = false
const errors = []

async function trySend() {
  if (!rendererReady || !attached || sent || sendPending) return
  sendPending = true
  console.log('[e2e] renderer ready + session attached — simulating typing + Enter')
  // Drive the real React controlled textarea: native value setter + input event,
  // then an Enter keydown (Composer sends on Enter without Shift).
  try {
    const result = await win.webContents.executeJavaScript(
      `(() => {
        const ta = document.querySelector('.composer textarea');
        if (!ta) return 'no-textarea';
        const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        set.call(ta, '你好，介绍一下你自己');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        return 'sent';
      })()`,
    )
    console.log('[e2e] composer simulation:', result)
    if (result === 'sent') sent = true
  } catch {
    // React may still be committing the first render; retry below.
  } finally {
    sendPending = false
  }
  if (!sent && !win.isDestroyed()) setTimeout(trySend, 100)
}

function finish(code) {
  console.log(code === 0 ? '[e2e] PASS' : '[e2e] FAIL')
  try { host?.shutdown() } catch {}
  setTimeout(() => app.exit(code), 1_500)
}

app.whenReady().then(() => {
  win = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, preload },
  })
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) errors.push(message)
  })

  const forward = (event) => {
    if (win && !win.isDestroyed()) win.webContents.send('dsh-cc:host', event)
    if (event && event.type === 'session/attached') {
      attached = true
      trySend()
    }
  }
  host = startHost({
    onEvent: forward,
    onExit: (code) => console.log(`[e2e] host exited early (code ${code})`),
  })
  ipcMain.on('dsh-cc:ui', (_ipcEvent, command) => {
    if (host) host.send(command)
  })

  win.webContents.on('did-finish-load', async () => {
    for (let i = 0; i < 60; i++) {
      const ready = await win.webContents
        .executeJavaScript('typeof window.dshcc === "object"')
        .catch(() => false)
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    rendererReady = true
    trySend()
  })

  win.loadFile(entry)

  // Give the (fake-key) turn time to round-trip, then inspect the DOM.
  setTimeout(async () => {
    try {
      const report = await win.webContents.executeJavaScript(
        `(() => {
          const rows = document.querySelectorAll('.row');
          const user = document.querySelector('.row.user');
          const assistant = document.querySelector('.row.assistant .md');
          const notices = [...document.querySelectorAll('.row.notice')].map((n) => n.textContent).join(' | ');
          return {
            rowCount: rows.length,
            hasUser: !!user,
            userText: user ? user.textContent.slice(0, 40) : '',
            assistantLen: assistant ? assistant.innerHTML.length : 0,
            notices,
            composerEmpty: !document.querySelector('.composer textarea').value,
          };
        })()`,
      )
      console.log('[e2e] DOM report:', JSON.stringify(report, null, 0))
      console.log(`[e2e] console errors: ${errors.length ? errors.join(' | ') : 'none'}`)
      const ok = report.hasUser && report.composerEmpty && errors.length === 0
      finish(ok ? 0 : 1)
    } catch (error) {
      console.log('[e2e] FAIL —', String(error))
      finish(1)
    }
  }, 18_000)
})
