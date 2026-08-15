/**
 * Host slash-command probe — boots a REAL Electron utilityProcess Agent Host
 * and drives commands through the same MessagePort bridge main.mjs uses.
 *
 *   electron scripts/probe-command-host.mjs
 *
 * Covers Host execution semantics:
 *   - /new creates a new session and releases the previous session lock;
 *   - /resume locks the target first, then switches; failure-free path here;
 *   - unknown command and missing-argument errors never touch the model;
 *   - /model (no args) reports the official model list;
 *   - /help reports the registry text.
 *
 * Fake API key, throwaway DSH_HOME and session store — no user data touched.
 */
import { app } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { SessionLockManager } from '../packages/host/lib/session-lock.js'

const dshHome = mkdtempSync(path.join(tmpdir(), 'dsh-command-probe-'))
process.env.DSH_HOME = dshHome
process.env.DSH_CC_SESSION_ROOT = path.join(dshHome, 'sessions.sqlite')
process.env.DEEPSEEK_API_KEY ??= 'sk-fake-command-probe-000000'

const { startHost } = await import(
  pathToFileURL(path.join(process.cwd(), 'packages', 'desktop', 'src', 'main', 'host-process.mjs')).href
)

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

let host
let attached = []
const pendingResults = new Map()
let bootErrors = []

function waitFor(predicate, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const timer = setInterval(() => {
      const value = predicate()
      if (value !== undefined) {
        clearInterval(timer)
        resolve(value)
      } else if (Date.now() > deadline) {
        clearInterval(timer)
        reject(new Error(`timeout: ${label}`))
      }
    }, 50)
  })
}

function runCommand(text) {
  const requestId = `req-${Math.random().toString(16).slice(2)}`
  host.send({ v: 1, type: 'command/run', requestId, text })
  return waitFor(() => pendingResults.get(requestId), 60_000, `command ${text}`).then((result) => {
    pendingResults.delete(requestId)
    return result
  })
}

const watchdog = setTimeout(() => {
  console.log('[command-host] FAIL — global timeout')
  app.exit(3)
}, 180_000)
watchdog.unref()

app.whenReady().then(async () => {
  host = startHost({
    onEvent: (event) => {
      if (event?.type === 'session/attached') {
        attached.push(event.sessionId)
        console.log(`[command-host] attached: ${event.sessionId} (${event.resumed ? 'resumed' : 'new'})`)
      }
      if (event?.type === 'command/result') {
        pendingResults.set(event.requestId, event)
        console.log(`[command-host:result] ${event.command}: ${event.status} — ${event.message}`)
      }
      if (event?.type === 'error') bootErrors.push(event)
    },
    onExit: (code) => {
      console.log(`[command-host] host exited (${code})`)
      if (failures === 0 && attached.length < 3) app.exit(1)
    },
  })

  try {
    const first = await waitFor(() => (attached.length >= 1 ? attached[0] : undefined), 90_000, 'initial attach')
    console.log(`[command-host] initial session ${first}`)

    const newResult = await runCommand('/new')
    check('/new reports success', newResult.status === 'ok')
    const second = await waitFor(() => (attached.length >= 2 ? attached[1] : undefined), 60_000, 'new attach')
    check('/new switches to a different session', second !== first)

    const locks = new SessionLockManager({ dshHome })
    const oldLock = locks.acquire(first)
    check('/new released the previous session lock', oldLock.ok)
    if (oldLock.ok) oldLock.handle.release()
    const newLock = locks.acquire(second)
    check('/new keeps the new session locked', !newLock.ok && newLock.reason === 'locked')

    const resumeResult = await runCommand(`/resume ${first}`)
    check('/resume reports success', resumeResult.status === 'ok')
    const third = await waitFor(() => (attached.length >= 3 ? attached[2] : undefined), 60_000, 'resume attach')
    check('/resume returns to the target session', third === first)
    const resumedLock = locks.acquire(first)
    check('/resume keeps the target session locked', !resumedLock.ok && resumedLock.reason === 'locked')
    const releasedSecond = locks.acquire(second)
    check('/resume released the previous session lock', releasedSecond.ok)
    if (releasedSecond.ok) releasedSecond.handle.release()

    const unknown = await runCommand('/nope')
    check('unknown command reports an error', unknown.status === 'error' && unknown.message.includes('未知命令'))

    const missing = await runCommand('/resume')
    check('missing argument reports an error', missing.status === 'error' && missing.message.includes('缺少参数'))

    const modelResult = await runCommand('/model')
    check('/model lists models through the official adapter', modelResult.status === 'ok' && modelResult.message.includes('当前模型'))

    const helpResult = await runCommand('/help')
    check('/help returns the registry text', helpResult.status === 'ok' && helpResult.message.includes('/new') && helpResult.message.includes('/compact'))

    check('no boot errors observed', bootErrors.length === 0)
    console.log(`\n${failures === 0 ? 'COMMAND HOST PASS' : `${failures} CHECK(S) FAILED`}`)
    host.shutdown()
    setTimeout(() => app.exit(failures === 0 ? 0 : 1), 2_000)
  } catch (error) {
    console.log('[command-host] FAIL —', String(error))
    try { host.shutdown() } catch {}
    app.exit(1)
  }
})
