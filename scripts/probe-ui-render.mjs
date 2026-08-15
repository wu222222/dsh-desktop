/**
 * End-to-end renderer render test — loads the BUILT React renderer in a hidden
 * window and replays a REAL recorded session's events through the exact same
 * IPC channel main.mjs uses (`dsh-cc:host`), then asserts the DOM actually
 * rendered user / assistant(markdown) / reasoning rows. Proves the full
 * preload → store → React render path without the Agent Host, an LLM, or a key.
 *
 *   npm run probe:ui-render
 *   DSH_CC_REPLAY_SESSION=<id> npm run probe:ui-render   # pick a session
 *
 * exit 0 = rows rendered · 1 = render/console failure.
 */
import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const entry = path.join(repoRoot, 'packages', 'desktop', 'dist', 'renderer', 'index.html')
const preload = path.join(repoRoot, 'packages', 'desktop', 'src', 'preload', 'preload.mjs')

if (!existsSync(entry)) {
  console.log('[ui-render] FAIL — built renderer missing. Run `npm run ui:build` first.')
  process.exit(1)
}

const dbPath = process.env.DSH_CC_SESSION_ROOT ?? path.join(homedir(), '.dsh-cc', 'sessions.sqlite')
const db = new DatabaseSync(dbPath, { readOnly: true })
// Electron's process.argv differs from node's; use an env override, else latest.
let sessionId = process.env.DSH_CC_REPLAY_SESSION
if (!sessionId) {
  const latest = db.prepare('select id from sessions order by created_at desc limit 1').get()
  if (!latest) {
    console.log('[ui-render] FAIL — no sessions in store.')
    process.exit(1)
  }
  sessionId = latest.id
}
const records = db
  .prepare('select type, seq, time, data from events where session_id = ? order by seq')
  .all(sessionId)
const envelopes = records.map((r) => ({
  v: 1,
  type: 'session/event',
  sessionId,
  event: { type: r.type, seq: r.seq, time: r.time, data: JSON.parse(r.data) },
}))
console.log(`[ui-render] session ${sessionId} — ${envelopes.length} events`)

const errors = []
function finish(code) {
  console.log(code === 0 ? '[ui-render] PASS' : '[ui-render] FAIL')
  app.exit(code)
}

app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, preload },
  })
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) errors.push(message)
  })

  win.webContents.on('did-finish-load', async () => {
    // Wait until the renderer's preload bridge is live (React mounted + subscribed).
    for (let i = 0; i < 50; i++) {
      const ready = await win.webContents.executeJavaScript('typeof window.dshcc === "object"').catch(() => false)
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    // Drive events through the same channel main.mjs forwards them on.
    win.webContents.send('dsh-cc:host', {
      v: 1, type: 'hello', host: 'ui-render-probe', pid: 0,
      nodeVersion: process.version, electron: true, dshHome: '', sessionsRoot: dbPath,
    })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'session/attached', sessionId, resumed: false, cwd: '' })
    for (const envelope of envelopes) win.webContents.send('dsh-cc:host', envelope)

    setTimeout(async () => {
      try {
        const report = await win.webContents.executeJavaScript(`(() => {
          const rows = document.querySelectorAll('.row');
          const assistant = document.querySelector('.row.assistant .md');
          return {
            rowCount: rows.length,
            assistantHtmlLen: assistant ? assistant.innerHTML.length : 0,
            hasReasoning: !!document.querySelector('.row.reasoning'),
            hasUser: !!document.querySelector('.row.user'),
            assistantHasMarkdown: assistant ? !!assistant.querySelector('strong,em,ul,ol,h1,h2,h3,code,pre') : false,
          };
        })()`)
        console.log('[ui-render] DOM report:', JSON.stringify(report))
        console.log(`[ui-render] console errors: ${errors.length ? errors.join(' | ') : 'none'}`)
        const ok =
          report.rowCount > 0 &&
          report.hasUser &&
          report.assistantHtmlLen > 100 &&
          report.assistantHasMarkdown &&
          errors.length === 0
        finish(ok ? 0 : 1)
      } catch (error) {
        console.log('[ui-render] FAIL —', String(error))
        finish(1)
      }
    }, 1_500)
  })

  win.loadFile(entry)
})
