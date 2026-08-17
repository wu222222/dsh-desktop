/**
 * Main-process smoke probe — imports the REAL main.mjs, so the production
 * wiring runs exactly as `npm run desktop` does:
 *
 *   - AppUserModelID set,
 *   - BrowserWindow created and loaded,
 *   - REAL Tray constructed (Windows taskbar/tray),
 *   - utilityProcess Host forked,
 *   - then app.quit() walks the full before-quit/window-all-closed cleanup.
 *
 * Fake key + throwaway DSH_HOME; no user data touched.
 *
 *   electron scripts/probe-main-smoke.mjs
 */
import { app, BrowserWindow } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Keep this probe deterministic even when Electron's GPU process fails before
// the imported production main module gets a chance to configure the app.
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')
app.commandLine.appendSwitch('disable-gpu-compositing')
app.commandLine.appendSwitch('in-process-gpu')

const dshHome = mkdtempSync(path.join(tmpdir(), 'dsh-main-smoke-'))
process.env.DSH_HOME = dshHome
process.env.DSH_DESKTOP_USER_DATA = dshHome
process.env.DSH_CC_SESSION_ROOT = path.join(dshHome, 'sessions.sqlite')
process.env.DEEPSEEK_API_KEY ??= 'sk-fake-main-smoke-000000'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

await import('../packages/desktop/src/main/main.mjs')

app.whenReady().then(async () => {
  let win
  try {
    for (let i = 0; i < 80; i++) {
      win = BrowserWindow.getAllWindows()[0]
      if (win !== undefined && !win.webContents.isLoading()) break
      await sleep(100)
    }
    check('real main creates one window', win !== undefined)
    check('window title is the packaged desktop title', win?.getTitle() === 'dsh-cc desktop')

    // Give the host a moment to reach readiness before quit.
    await sleep(3_000)
    console.log(failures === 0 ? '[main-smoke] PASS' : '[main-smoke] FAIL')
    app.quit()
  } catch (error) {
    console.log('[main-smoke] FAIL —', String(error))
    app.exit(1)
  }
})

app.on('will-quit', () => {
  // Main's before-quit cleanup runs first; nothing else to assert here.
})
