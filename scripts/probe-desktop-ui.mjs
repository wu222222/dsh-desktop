/**
 * Offscreen renderer smoke test — loads the BUILT React renderer in an
 * Electron BrowserWindow (hidden) with the real preload, and verifies it
 * bootstraps: no console errors, no render crash, and `window.dshcc` is
 * exposed by the preload. Catches CSP / load-path / store-init regressions
 * without needing the Agent Host or a visible window.
 *
 *   npm run probe:ui
 *
 * exit 0 = renderer bootstraps · 1 = console error / crash / missing bridge.
 */
import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const entry = path.join(repoRoot, 'packages', 'desktop', 'dist', 'renderer', 'index.html')
const preload = path.join(repoRoot, 'packages', 'desktop', 'src', 'preload', 'preload.mjs')

if (!existsSync(entry)) {
  console.log('[ui-probe] FAIL — built renderer missing. Run `npm run ui:build` first.')
  process.exit(1)
}

const errors = []
function finish(code) {
  console.log(code === 0 ? '[ui-probe] PASS' : '[ui-probe] FAIL')
  app.exit(code)
}

app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      preload,
    },
  })
  win.webContents.on('console-message', (_e, level, message) => {
    // level >= 2 = warning/error
    if (level >= 2) errors.push(message)
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    errors.push(`render-process-gone: ${details.reason}`)
    finish(1)
  })
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    errors.push(`did-fail-load: ${code} ${desc}`)
    finish(1)
  })

  win.loadFile(entry)

  setTimeout(() => {
    win.webContents
      .executeJavaScript('typeof window.dshcc')
      .then((bridgeType) => {
        console.log(`[ui-probe] window.dshcc: ${bridgeType}`)
        console.log(`[ui-probe] console errors: ${errors.length ? errors.join(' | ') : 'none'}`)
        const ok = bridgeType === 'object' && errors.length === 0
        finish(ok ? 0 : 1)
      })
      .catch((error) => {
        errors.push(String(error))
        finish(1)
      })
  }, 2_500)
})
