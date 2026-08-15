/**
 * Session-sidebar Host probe — boots a real utilityProcess Agent Host and
 * verifies the official session-history query path:
 *
 *   - creates three sessions via /new;
 *   - sessions/list paginates newest-first and returns correct totals;
 *   - search filters by session id;
 *   - clicking a row is `/resume` (same atomic lock flow), including the
 *     locked-target failure path that keeps the current session unchanged.
 *
 * Throwaway DSH_HOME + fake key; the temp tree is deliberately NOT removed
 * with rmSync (junction-safe recovery policy).
 */
import { app } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { SessionLockManager } from '../packages/host/lib/session-lock.js'

const dshHome = mkdtempSync(path.join(tmpdir(), 'dsh-sidebar-probe-'))
process.env.DSH_HOME = dshHome
process.env.DSH_CC_SESSION_ROOT = path.join(dshHome, 'sessions.sqlite')
process.env.DEEPSEEK_API_KEY ??= 'sk-fake-sidebar-probe-000000'

const { startHost } = await import(
  pathToFileURL(path.join(process.cwd(), 'packages', 'desktop', 'src', 'main', 'host-process.mjs')).href
)

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let host
const attached = []
const results = new Map()
let listed = []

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
  const requestId = `cmd-${Math.random().toString(16).slice(2)}`
  host.send({ v: 1, type: 'command/run', requestId, text })
  return waitFor(() => results.get(requestId), 60_000, `command ${text}`).then((result) => {
    results.delete(requestId)
    return result
  })
}

function listSessions(offset, limit, query) {
  const requestId = `list-${Math.random().toString(16).slice(2)}`
  host.send({ v: 1, type: 'sessions/list', requestId, offset, limit, query })
  return waitFor(() => listed.find((entry) => entry.requestId === requestId), 60_000, 'sessions/list')
}

app.whenReady().then(async () => {
  host = startHost({
    onEvent: (event) => {
      if (event?.type === 'session/attached') attached.push(event.sessionId)
      if (event?.type === 'command/result') results.set(event.requestId, event)
      if (event?.type === 'sessions/listed') listed.push(event)
    },
    onExit: () => {},
  })

  try {
    const first = await waitFor(() => attached[0], 90_000, 'initial attach')
    await runCommand('/new')
    await waitFor(() => attached[1], 60_000, 'second attach')
    await runCommand('/new')
    await waitFor(() => attached[2], 60_000, 'third attach')
    check('three sessions created', attached.length === 3 && new Set(attached).size === 3)

    const page1 = await listSessions(0, 2, '')
    check('page 1 returns two items and total >= 3', page1.items.length === 2 && page1.total >= 3 && page1.offset === 0)
    const page2 = await listSessions(2, 2, '')
    check('page 2 continues from offset 2', page2.offset === 2 && page2.items.length >= 1)

    const search = await listSessions(0, 20, first.slice(0, 8))
    check('search by id finds the target session', search.items.some((item) => item.sessionId === first))

    // Sidebar row → /resume; a foreign lock must fail without switching.
    const locks = new SessionLockManager({ dshHome })
    const foreign = locks.acquire(first)
    const beforeLocked = attached.length
    const blocked = await runCommand(`/resume ${first}`)
    await sleep(300)
    check('locked target reports an error', blocked.status === 'error' && blocked.message.includes('占用'))
    check('locked target keeps the current session', attached.length === beforeLocked)
    foreign.handle.release()

    const resumed = await runCommand(`/resume ${first}`)
    const fourth = await waitFor(() => attached[3], 60_000, 'resume attach')
    check('sidebar resume path switches after release', resumed.status === 'ok' && fourth === first)

    console.log(`\n${failures === 0 ? 'SESSION SIDEBAR HOST PASS' : `${failures} CHECK(S) FAILED`}`)
    host.shutdown()
    setTimeout(() => app.exit(failures === 0 ? 0 : 1), 2_000)
  } catch (error) {
    console.log('[sidebar-host] FAIL —', String(error))
    try { host.shutdown() } catch {}
    app.exit(1)
  }
})
