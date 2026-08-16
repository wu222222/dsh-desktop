/**
 * Rewind Host probe — real Electron utilityProcess Agent Host, fake key.
 *
 * Drives TWO closed turns, then:
 *   - /rewind <first-user-seq> fails (no closed turn before it);
 *   - /rewind <second-user-seq> creates an official seed fork;
 *   - the new branch is locked, the original lock is released;
 *   - the ORIGINAL session log is byte-for-byte unchanged (SQLite count);
 *   - the new branch contains only the first closed turn;
 *   - /resume returns to the original session, still intact.
 *
 * Throwaway DSH_HOME + session store; no recursive temp cleanup (junction-safe).
 */
import { app } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { SessionLockManager } from '../packages/host/lib/session-lock.js'

const dshHome = mkdtempSync(path.join(tmpdir(), 'dsh-rewind-probe-'))
process.env.DSH_HOME = dshHome
process.env.DSH_CC_SESSION_ROOT = path.join(dshHome, 'sessions.sqlite')
// Always fake: this probe verifies persistence/fork semantics and must never
// spend a caller's real API key or depend on network latency.
process.env.DEEPSEEK_API_KEY = 'sk-fake-rewind-probe-000000'

const { startHost } = await import(
  pathToFileURL(path.join(process.cwd(), 'packages', 'desktop', 'src', 'main', 'host-process.mjs')).href
)

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const attached = []
const eventsBySession = new Map()
const results = new Map()
let host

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
  const requestId = `rew-${Math.random().toString(16).slice(2)}`
  host.send({ v: 1, type: 'command/run', requestId, text })
  return waitFor(() => results.get(requestId), 90_000, `command ${text}`).then((result) => {
    results.delete(requestId)
    return result
  })
}

function sendMessage(text) {
  host.send({ v: 1, type: 'send', text })
}

function userMessages(sessionId) {
  return (eventsBySession.get(sessionId) ?? []).filter(
    (e) => e.type === 'user/message' && e.data?.source?.kind === 'user',
  )
}

function waitTurnEnd(sessionId, count) {
  return waitFor(
    () => {
      const turns = (eventsBySession.get(sessionId) ?? []).filter((e) => e.type === 'turn/end')
      return turns.length >= count ? turns[count - 1] : undefined
    },
    90_000,
    `turn/end ${count}`,
  )
}

app.whenReady().then(async () => {
  host = startHost({
    onEvent: (event) => {
      if (event?.type === 'session/attached') {
        attached.push(event.sessionId)
        eventsBySession.set(event.sessionId, [])
      }
      if (event?.type === 'session/event') {
        const list = eventsBySession.get(event.sessionId) ?? []
        list.push(event.event)
        eventsBySession.set(event.sessionId, list)
      }
      if (event?.type === 'command/result') results.set(event.requestId, event)
    },
    onExit: () => {},
  })

  try {
    const originalId = await waitFor(() => attached[0], 90_000, 'initial attach')
    sendMessage('第一轮')
    await waitTurnEnd(originalId, 1)
    const firstUserSeq = userMessages(originalId)[0]?.seq
    check('first user message captured', typeof firstUserSeq === 'number')

    sendMessage('第二轮')
    await waitTurnEnd(originalId, 2)
    const secondUserSeq = userMessages(originalId)[1]?.seq
    check('second user message captured', typeof secondUserSeq === 'number')

    const originalEventsBefore = (eventsBySession.get(originalId) ?? []).length
    const dbPath = process.env.DSH_CC_SESSION_ROOT
    const countOriginal = () => {
      const db = new DatabaseSync(dbPath, { readOnly: true })
      const row = db.prepare('select count(*) n from events where session_id = ?').get(originalId)
      db.close()
      return Number(row.n)
    }
    // Persistence is write-behind; wait for the durable log to catch up to the
    // live log before taking the integrity baseline.
    await waitFor(() => (countOriginal() >= originalEventsBefore ? true : undefined), 30_000, 'durable flush')
    const originalDurableBefore = countOriginal()

    const blocked = await runCommand(`/rewind ${firstUserSeq}`)
    check('rewind to first message is rejected', blocked.status === 'error' && blocked.message.includes('没有已闭合回合'))
    check('failed rewind does not create a branch', attached.length === 1)

    const beforeRewind = attached.length
    const rewindResult = await runCommand(`/rewind ${secondUserSeq}`)
    const branchId = await waitFor(() => attached[beforeRewind], 90_000, 'rewind attach')
    check('/rewind reports success', rewindResult.status === 'ok')
    check('rewind creates a different branch', branchId !== originalId)

    const locks = new SessionLockManager({ dshHome })
    const oldLock = locks.acquire(originalId)
    check('original lock is released after successful rewind', oldLock.ok)
    if (oldLock.ok) oldLock.handle.release()
    const branchLock = locks.acquire(branchId)
    check('new branch owns an independent lock', !branchLock.ok && branchLock.reason === 'locked')

    const branchEvents = eventsBySession.get(branchId) ?? []
    const branchHasFirstTurn = branchEvents.some((e) => e.type === 'turn/start')
    const branchHasSecondMessage = branchEvents.some(
      (e) => e.type === 'user/message' && String(JSON.stringify(e.data ?? {})).includes('第二轮'),
    )
    check('new branch contains the first closed turn', branchHasFirstTurn)
    check('new branch excludes the second turn', !branchHasSecondMessage)
    check('new branch is shorter than the original log', branchEvents.length < originalEventsBefore)

    const originalDurableAfter = countOriginal()
    check('original durable event count is unchanged', originalDurableBefore === originalDurableAfter)
    check('original live session remained resumable', (await runCommand(`/resume ${originalId}`)).status === 'ok')
    await waitFor(() => attached[attached.length - 1] === originalId, 60_000, 'resume original')

    const invalid = await runCommand('/rewind 999999')
    check('invalid target seq reports error', invalid.status === 'error' && invalid.message.includes('不存在'))

    console.log(`\n${failures === 0 ? 'REWIND HOST PASS' : `${failures} CHECK(S) FAILED`}`)
    host.shutdown()
    setTimeout(() => app.exit(failures === 0 ? 0 : 1), 2_000)
  } catch (error) {
    console.log('[rewind-host] FAIL —', String(error))
    try { host.shutdown() } catch {}
    app.exit(1)
  }
})
