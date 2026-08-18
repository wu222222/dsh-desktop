/**
 * Locked-session renderer probe — loads the built React renderer, injects a
 * `session/locked` envelope through the exact preload/IPC channel main.mjs
 * uses, and asserts the second-instance UX rendered:
 *
 *   - lock panel exists and names the owning PID/instance;
 *   - composer is disabled (no silent lock steal / no writes);
 *   - retry button is present.
 *
 *   npm run probe:lock-ui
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
  console.log('[lock-ui] FAIL — built renderer missing. Run `npm run ui:build` first.')
  process.exit(1)
}

const errors = []
app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, preload },
  })
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) errors.push(message)
  })

  win.webContents.on('did-finish-load', async () => {
    for (let i = 0; i < 50; i++) {
      const ready = await win.webContents.executeJavaScript('typeof window.dshcc === "object"').catch(() => false)
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    win.webContents.send('dsh-cc:host', {
      v: 1,
      type: 'hello',
      host: 'lock-ui-probe',
      pid: 0,
      nodeVersion: process.version,
      electron: true,
      dshHome: '',
      sessionsRoot: '',
    })
    win.webContents.send('dsh-cc:host', {
      v: 1,
      type: 'session/locked',
      sessionId: 'lock-probe-session',
      owner: {
        instanceId: 'owner-instance-1',
        pid: 12345,
        hostname: 'probe-host',
        acquiredAt: Date.now() - 5000,
        lastRenewAt: Date.now(),
        expiresAt: Date.now() + 15000,
      },
    })

    setTimeout(async () => {
      try {
        const report = await win.webContents.executeJavaScript(`(() => {
          const panel = document.querySelector('.lock-panel');
          const textarea = document.querySelector('.composer textarea');
          const retry = [...document.querySelectorAll('.lock-actions button')]
            .find((b) => b.textContent.trim() === '重试');
          return {
            hasPanel: !!panel,
            panelText: panel ? panel.textContent : '',
            composerDisabled: textarea ? textarea.disabled : null,
            hasRetry: !!retry,
            status: document.querySelector('.status-pill')?.textContent ?? '',
            statusLocked: document.querySelector('.status-pill')?.classList.contains('status-locked') ?? false,
          };
        })()`)
        console.log('[lock-ui] DOM report:', JSON.stringify(report))
        console.log(`[lock-ui] console errors: ${errors.length ? errors.join(' | ') : 'none'}`)
        const ok =
          report.hasPanel &&
          report.panelText.includes('PID 12345') &&
          report.panelText.includes('owner-instance-1') &&
          report.composerDisabled === true &&
          report.hasRetry &&
          report.status === '会话占用' &&
          report.statusLocked &&
          errors.length === 0
        console.log(ok ? '[lock-ui] PASS' : '[lock-ui] FAIL')
        app.exit(ok ? 0 : 1)
      } catch (error) {
        console.log('[lock-ui] FAIL —', String(error))
        app.exit(1)
      }
    }, 1_200)
  })

  win.loadFile(entry)
})
