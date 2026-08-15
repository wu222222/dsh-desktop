/**
 * Status metrics UI probe — loads the built React renderer, injects a real
 * usage snapshot through the same IPC channel, and verifies:
 *
 *   - segmented context bar renders in/cache/out/free segments;
 *   - usage pair does not double the displayed totals;
 *   - measured TPS appears after a completed turn;
 *   - a new turn without usage falls back to explicit unknowns.
 *
 *   npm run probe:status-ui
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
  console.log('[status-ui] FAIL — built renderer missing. Run `npm run ui:build` first.')
  process.exit(1)
}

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
    const now = Date.now()
    const send = (event) => win.webContents.send('dsh-cc:host', event)
    send({ v: 1, type: 'hello', host: 'status-ui-probe', pid: 0, nodeVersion: process.version, electron: true, dshHome: '', sessionsRoot: '' })
    send({ v: 1, type: 'session/attached', sessionId: 'status-session', resumed: false, cwd: '' })
    send({ v: 1, type: 'session/event', sessionId: 'status-session', event: { type: 'turn/start', seq: 0, time: now - 1000, data: { turn: 1 } } })
    send({ v: 1, type: 'session/event', sessionId: 'status-session', event: { type: 'request/context', seq: 1, time: now - 990, data: { contextWindow: 1000000 } } })
    send({ v: 1, type: 'session/event', sessionId: 'status-session', event: { type: 'assistant/chunk', seq: 2, time: now - 900, data: { turn: 1, step: 1, chunk: { type: 'text-delta', text: 'a' } } } })
    send({ v: 1, type: 'session/event', sessionId: 'status-session', event: { type: 'assistant/chunk', seq: 3, time: now - 800, data: { turn: 1, step: 1, chunk: { type: 'text-delta', text: 'b' } } } })
    const usage = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 900, cacheWriteTokens: 100 }
    send({ v: 1, type: 'session/event', sessionId: 'status-session', event: { type: 'assistant/chunk', seq: 4, time: now - 700, data: { turn: 1, step: 1, chunk: { type: 'usage', usage } } } })
    send({ v: 1, type: 'session/event', sessionId: 'status-session', event: { type: 'assistant/message', seq: 5, time: now - 700, data: { turn: 1, step: 1, message: { content: [] }, usage } } })
    send({ v: 1, type: 'session/event', sessionId: 'status-session', event: { type: 'turn/end', seq: 6, time: now - 700, data: { reason: { kind: 'completed' } } } })
    await sleep(200)

    let report = await win.webContents.executeJavaScript(`(() => ({
      bar: !!document.querySelector('.contextbar'),
      segs: document.querySelectorAll('.contextbar .seg').length,
      label: document.querySelector('.contextbar-label')?.textContent ?? '',
      tps: document.querySelector('.tps')?.textContent ?? '',
    }))()`)
    check('context segmented bar renders', report.bar && report.segs === 4)
    check('context label is the latest request snapshot', report.label.includes('ctx') && report.label.includes('1.1k'))
    check('usage pair does not double totals', report.label.includes('1.1k') && !report.label.includes('2.2k'))
    check('measured TPS renders', report.tps.includes('tok/s') && report.tps !== 'tps —')

    send({ v: 1, type: 'session/event', sessionId: 'status-session', event: { type: 'turn/start', seq: 7, time: now, data: { turn: 2 } } })
    await sleep(120)
    report = await win.webContents.executeJavaScript(`(() => ({
      unknown: !!document.querySelector('.context-metric'),
      unknownText: document.querySelector('.context-metric')?.textContent ?? '',
      bar: !!document.querySelector('.contextbar'),
      barLabel: document.querySelector('.contextbar-label')?.textContent ?? '',
      tps: document.querySelector('.tps')?.textContent ?? '',
    }))()`)
    console.log('[status-ui] unknown-state DOM:', JSON.stringify(report))
    check('new turn without usage shows unknown context', report.unknown && report.unknownText.includes('未知'))
    check('streaming TPS is a dash, not fabricated', report.tps === 'tps —')

    console.log(`\n${failures === 0 ? 'STATUS UI PASS' : `${failures} CHECK(S) FAILED`}`)
    app.exit(failures === 0 ? 0 : 1)
  })

  win.loadFile(entry)
})
