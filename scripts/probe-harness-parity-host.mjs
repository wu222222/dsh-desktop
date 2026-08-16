/**
 * Harness parity Host probe. Boots the real Desktop Host against a throwaway
 * DSH_HOME and verifies that the new UI surfaces are backed by official
 * services rather than renderer-only state:
 *
 * - workspace membership, session/workspace rename, safe archive;
 * - the four bundled agent presets and blank-session recomposition;
 * - read-only Loader inventory plus the Desktop-owned external manifest.
 */
import { app } from 'electron'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { managedPluginPatches } from '../packages/host/lib/plugin-manifest.js'

const dshHome = mkdtempSync(path.join(tmpdir(), 'dsh-parity-probe-'))
process.env.DSH_HOME = dshHome
process.env.DSH_CC_SESSION_ROOT = path.join(dshHome, 'sessions.sqlite')
process.env.DEEPSEEK_API_KEY ??= 'sk-fake-parity-probe-000000'

app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')

const { startHost } = await import(
  pathToFileURL(path.join(process.cwd(), 'packages', 'desktop', 'src', 'main', 'host-process.mjs')).href
)

let failures = 0
function check(name, condition) {
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${name}`)
  if (!condition) failures++
}

const attached = []
const commandResults = new Map()
const sessionLists = new Map()
const pluginLists = new Map()
const pluginMutations = new Map()
const feedbackMutations = new Map()
let presetState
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

function request(type, payload = {}) {
  const requestId = `${type}-${Math.random().toString(16).slice(2)}`
  host.send({ v: 1, type, requestId, ...payload })
  return requestId
}

async function command(type, payload = {}) {
  const requestId = request(type, payload)
  const result = await waitFor(() => commandResults.get(requestId), 60_000, type)
  commandResults.delete(requestId)
  return result
}

async function listSessions() {
  const requestId = request('sessions/list', { offset: 0, limit: 50, query: '', source: 'desktop' })
  return waitFor(() => sessionLists.get(requestId), 60_000, 'sessions/list')
}

async function listPlugins() {
  const requestId = request('plugins/list')
  return waitFor(() => pluginLists.get(requestId), 60_000, 'plugins/list')
}

async function mutatePlugin(type, payload) {
  const requestId = request(type, payload)
  return waitFor(() => pluginMutations.get(requestId), 60_000, type)
}

app.whenReady().then(async () => {
  host = startHost({
    onEvent: (event) => {
      if (event?.type === 'session/attached') attached.push(event.sessionId)
      if (event?.type === 'command/result') {
        commandResults.set(event.requestId, event)
        if (event.status === 'error') console.log('[command:error]', event.command, event.message, event.detail ?? '')
      }
      if (event?.type === 'sessions/listed') sessionLists.set(event.requestId, event)
      if (event?.type === 'agent-presets/listed') presetState = event
      if (event?.type === 'plugins/listed') pluginLists.set(event.requestId, event)
      if (event?.type === 'plugins/mutation-result') pluginMutations.set(event.requestId, event)
      if (event?.type === 'message-feedback/mutation-result') feedbackMutations.set(event.requestId, event)
      if (event?.type === 'error') console.log('[host:error]', event.where, event.message)
    },
    onExit: () => {},
  })

  try {
    const firstSession = await waitFor(() => attached[0], 90_000, 'initial attach')
    await waitFor(() => presetState, 60_000, 'agent preset inventory')

    const presetIds = new Set(presetState.items.map((item) => item.id))
    check('official standard/code/minimal/cordis presets are mounted',
      ['standard', 'code', 'minimal', 'cordis'].every((id) => presetIds.has(id)))
    check('new session starts blank with the standard preset',
      presetState.blank === true && presetState.current === 'standard')

    const initial = await listSessions()
    const initialRow = initial.items.find((item) => item.sessionId === firstSession)
    check('session is attached to an official cwd workspace',
      Boolean(initialRow?.workspaceId && initialRow.workspacePath && initial.workspaces.length === 1))

    const rename = await command('session/rename', { sessionId: firstSession, title: 'Parity renamed session' })
    const afterRename = await listSessions()
    check('session rename is persisted through session/title',
      rename.status === 'ok' && afterRename.items.find((item) => item.sessionId === firstSession)?.title === 'Parity renamed session')

    const workspaceId = afterRename.items.find((item) => item.sessionId === firstSession)?.workspaceId
    const workspaceRename = await command('workspace/rename', { workspaceId, title: 'Parity workspace' })
    const afterWorkspaceRename = await listSessions()
    check('workspace title is durable and returned with grouped sessions',
      workspaceRename.status === 'ok' && afterWorkspaceRename.items.find((item) => item.sessionId === firstSession)?.workspaceTitle === 'Parity workspace')

    const attachCount = attached.length
    const select = await command('agent-presets/select', { agentPreset: 'cordis' })
    if (select.status === 'ok') {
      await waitFor(() => presetState?.current === 'cordis' ? presetState : undefined, 60_000, 'cordis selected')
    }
    check('blank-session mode switch recomposes the same Agent', select.status === 'ok' && attached.length === attachCount)
    check('creative mode selection is durably reflected by the preset service', presetState.current === 'cordis')

    const feedbackRequestId = request('message-feedback/put', {
      sessionId: firstSession,
      messageId: 'not-an-assistant-message',
      rating: 'positive',
      ifVersion: null,
    })
    const rejectedFeedback = await waitFor(
      () => feedbackMutations.get(feedbackRequestId), 60_000, 'message feedback rejection',
    )
    check('official message-feedback service rejects a non-assistant target',
      rejectedFeedback.status === 'error' && rejectedFeedback.message.includes('助手消息'))

    const archive = await command('session/archive', { sessionId: firstSession })
    const replacement = await waitFor(() => attached[1], 60_000, 'replacement session after archive')
    const afterArchive = await listSessions()
    check('deleting the current session atomically switches to a replacement', archive.status === 'ok' && replacement !== firstSession)
    check('safe archive hides the old session without a persistence delete API',
      !afterArchive.items.some((item) => item.sessionId === firstSession) && afterArchive.items.some((item) => item.sessionId === replacement))

    const inventory = await listPlugins()
    check('official Cordis Loader inventory is exposed read-only',
      inventory.items.length > 10 && inventory.items.some((item) => !item.managed && item.fiberPhase === 'active'))

    const saved = await mutatePlugin('plugins/save', {
      entryId: 'probe-plugin', moduleName: '@example/not-installed', enabled: false, config: { probe: true },
    })
    const afterSave = await listPlugins()
    const managed = afterSave.items.find((item) => item.entryId === 'probe-plugin')
    check('external plugin is recorded in the Desktop-owned manifest',
      saved.status === 'ok' && managed?.managed === true && managed.enabled === false && managed.restartRequired === true)
    const manifest = JSON.parse(readFileSync(path.join(dshHome, 'desktop-plugins.json'), 'utf8'))
    check('plugin manifest is versioned and preserves JSON configuration',
      manifest.version === 1 && manifest.plugins[0]?.config?.probe === true)
    check('managed plugins use an isolated Cordis runtime id namespace',
      managedPluginPatches(dshHome)[0]?.insert?.[0]?.id === 'cc-external-probe-plugin')

    const shadowId = inventory.items.find((item) => !item.managed)?.entryId
    const shadow = await mutatePlugin('plugins/save', {
      entryId: shadowId, moduleName: '@example/shadow', enabled: false,
    })
    check('Desktop refuses to shadow a builtin/profile plugin id', shadow.status === 'error')

    const removed = await mutatePlugin('plugins/remove', { entryId: 'probe-plugin' })
    const afterRemove = await listPlugins()
    check('removing a managed entry keeps source code untouched and clears only the manifest row',
      removed.status === 'ok' && !afterRemove.items.some((item) => item.entryId === 'probe-plugin'))

    console.log(`\n${failures === 0 ? 'HARNESS PARITY HOST PASS' : `${failures} CHECK(S) FAILED`}`)
    host.shutdown()
    setTimeout(() => app.exit(failures === 0 ? 0 : 1), 2_000)
  } catch (error) {
    console.log('[parity-host] FAIL —', String(error))
    try { host.shutdown() } catch {}
    app.exit(1)
  }
})
