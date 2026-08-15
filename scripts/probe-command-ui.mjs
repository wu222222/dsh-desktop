/**
 * Command-menu renderer probe — loads the built React renderer in a hidden
 * window and verifies the slash-command UX without a host:
 *
 *   - typing `/` opens the registry-driven menu (all five commands);
 *   - `/resume ` shows the argument hint;
 *   - `/help` opens the registry help panel (and is NOT a user message);
 *   - an unknown command renders a local error (and is NOT sent to a host);
 *   - `/model` reaches the command bridge as `command/run`, never as `send`.
 *
 *   npm run probe:command-ui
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
  console.log('[command-ui] FAIL — built renderer missing. Run `npm run ui:build` first.')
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

  const type = async (text) => {
    await win.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('.composer textarea');
      const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      set.call(ta, ${JSON.stringify(text)});
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return ta.value;
    })()`)
  }

  const key = async (keyName) => {
    await win.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('.composer textarea');
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(keyName)}, bubbles: true, cancelable: true }));
    })()`)
  }

  const dom = () =>
    win.webContents.executeJavaScript(`(() => ({
      menuItems: [...document.querySelectorAll('.slash-item')].map((el) => el.textContent),
      hint: document.querySelector('.slash-hint')?.textContent ?? '',
      helpOpen: !!document.querySelector('.help-panel'),
      notices: [...document.querySelectorAll('.row.notice')].map((el) => el.textContent).join(' | '),
      userRows: document.querySelectorAll('.row.user').length,
      composer: document.querySelector('.composer textarea')?.value ?? '',
    }))()`)

  win.webContents.on('did-finish-load', async () => {
    for (let i = 0; i < 50; i++) {
      if (await win.webContents.executeJavaScript('typeof window.dshcc === "object"').catch(() => false)) break
      await sleep(100)
    }

    await type('/')
    await sleep(50)
    let report = await dom()
    check('typing / opens the registry menu', report.menuItems.length === 5)
    check('menu shows /help and /new', report.menuItems.some((t) => t.includes('/help')) && report.menuItems.some((t) => t.includes('/new')))

    await type('/resume ')
    await sleep(50)
    report = await dom()
    check('argument hint appears for /resume', report.hint.includes('<sessionId>'))

    await type('/help')
    await key('Enter')
    await sleep(100)
    report = await dom()
    check('/help opens the registry help panel', report.helpOpen)
    check('/help is not sent as a user message', report.userRows === 0)
    await key('Escape')
    await sleep(50)
    report = await dom()
    check('Escape closes the help panel', !report.helpOpen)

    await type('/nope')
    await key('Enter')
    await sleep(100)
    report = await dom()
    check('unknown command renders a local error', report.notices.includes('未知命令 /nope'))
    check('unknown command is not a user message', report.userRows === 0)

    const before = uiCommands.length
    await type('/model')
    await key('Enter')
    await sleep(100)
    report = await dom()
    const command = uiCommands[before]
    check('/model reaches the command bridge', command?.type === 'command/run' && command?.text === '/model')
    check('no model command leaked as a user message', report.userRows === 0)

    console.log(`\n${failures === 0 ? 'COMMAND UI PASS' : `${failures} CHECK(S) FAILED`}`)
    app.exit(failures === 0 ? 0 : 1)
  })

  win.loadFile(entry)
})
