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
 *   - the official Harness directory exposes goal/plan/permission/feedback;
 *   - official commands mutate their durable domain events without becoming prompts;
 *   - /help reports the registry text.
 *
 * Fake API key, throwaway DSH_HOME and session store — no user data touched.
 */
import { app } from 'electron'
import { mkdirSync, mkdtempSync } from 'node:fs'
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
let attachedMeta = []
const pendingResults = new Map()
let bootErrors = []
let commandDirectories = []
let sessionEvents = []
let jobDirectories = []
let subagentDirectories = []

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
        attachedMeta.push(event)
        console.log(`[command-host] attached: ${event.sessionId} (${event.resumed ? 'resumed' : 'new'})`)
      }
      if (event?.type === 'command/result') {
        pendingResults.set(event.requestId, event)
        console.log(`[command-host:result] ${event.command}: ${event.status} — ${event.message}`)
      }
      if (event?.type === 'commands/listed') commandDirectories.push(event)
      if (event?.type === 'jobs/listed') jobDirectories.push(event)
      if (event?.type === 'subagents/listed') subagentDirectories.push(event)
      if (event?.type === 'session/event') sessionEvents.push(event.event)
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
    const directory = await waitFor(
      () => commandDirectories.find((item) => item.sessionId === first),
      30_000,
      'Harness command directory',
    )
    const officialNames = directory.items.map((item) => item.name)
    check('official command directory exposes goal/plan/permission/feedback',
      ['goal', 'plan', 'permission', 'feedback'].every((name) => officialNames.includes(name)))
    check('Desktop-owned compact is not duplicated in the official menu', !officialNames.includes('compact'))
    const jobs = await waitFor(() => jobDirectories.find((item) => item.sessionId === first), 30_000, 'Harness jobs mirror')
    const subagents = await waitFor(() => subagentDirectories.find((item) => item.sessionId === first), 30_000, 'Harness subagent directory')
    check('official jobs mirror is scoped to the attached session', Array.isArray(jobs.items))
    check('official subagent directory is scoped to the attached session', Array.isArray(subagents.items))

    const planOn = await runCommand('/plan')
    check('/plan executes through the official registry', planOn.status === 'ok')
    await waitFor(() => sessionEvents.find((event) => event.type === 'plan/mode' && event.data?.active === true), 10_000, 'plan on event')
    const planOff = await runCommand('/plan off')
    check('/plan off executes through the official registry', planOff.status === 'ok')
    await waitFor(() => sessionEvents.find((event) => event.type === 'plan/mode' && event.data?.active === false), 10_000, 'plan off event')

    const goalCreate = await runCommand('/goal Verify Desktop Harness parity')
    check('/goal creates a durable official goal', goalCreate.status === 'ok')
    await waitFor(() => sessionEvents.find((event) => event.type === 'goal/change' && event.data?.operation === 'create'), 10_000, 'goal create event')
    const goalPause = await runCommand('/goal pause')
    check('/goal pause uses the same official goal domain', goalPause.status === 'ok')
    await runCommand('/goal clear')

    const permission = await runCommand('/permission workspace-write')
    check('/permission switches the official session preset', permission.status === 'ok')
    await waitFor(() => sessionEvents.find((event) => event.type === 'permission/preset' && event.data?.preset === 'workspace-write'), 10_000, 'permission event')

    const feedback = await runCommand('/feedback Desktop command bridge probe')
    check('/feedback records official session feedback', feedback.status === 'ok')
    await waitFor(() => sessionEvents.find((event) => event.type === 'feedback/record'), 10_000, 'feedback event')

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

    const workspace = path.join(dshHome, 'selected-workspace')
    mkdirSync(workspace)
    host.send({ v: 1, type: 'workspace/new', requestId: 'workspace-new', cwd: workspace })
    const workspaceResult = await waitFor(() => pendingResults.get('workspace-new'), 60_000, 'workspace/new')
    const workspaceSession = await waitFor(() => attachedMeta[3], 60_000, 'workspace attach')
    check('native workspace request creates a new session', workspaceResult.status === 'ok' && workspaceSession.sessionId !== first)
    check('new session uses the selected immutable cwd', workspaceSession.cwd === path.resolve(workspace))
    const releasedBeforeWorkspace = locks.acquire(first)
    check('workspace switch releases the previous session lock', releasedBeforeWorkspace.ok)
    if (releasedBeforeWorkspace.ok) releasedBeforeWorkspace.handle.release()

    host.send({ v: 1, type: 'workspace/new', requestId: 'workspace-bad', cwd: 'relative/path' })
    const badWorkspace = await waitFor(() => pendingResults.get('workspace-bad'), 30_000, 'bad workspace/new')
    check('forged relative workspace is rejected without switching', badWorkspace.status === 'error' && attachedMeta.length === 4)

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
