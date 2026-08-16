/** Read-only DSH Web archive + provider catalog integration probe. */
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

process.env.DEEPSEEK_API_KEY ??= 'sk-fake-web-provider-probe'
process.env.DSH_HOME = join(tmpdir(), `dsh-desktop-web-probe-${randomUUID()}`)
process.env.DSH_CC_SESSION_ROOT = join(process.env.DSH_HOME, 'desktop.sqlite')

const { startHost } = await import('../packages/desktop/src/main/host-process.mjs')
let host
let failures = 0
let requested = false

function check(name, ok) {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}`)
  if (!ok) failures++
}

const watchdog = setTimeout(() => {
  console.log('[FAIL] probe timed out')
  try { host?.shutdown() } catch {}
  app.exit(3)
}, 60_000)
watchdog.unref()

function finish() {
  clearTimeout(watchdog)
  try { host?.shutdown() } catch {}
  setTimeout(() => app.exit(failures === 0 ? 0 : 1), 800).unref()
}

function maybeFinish() {
  if (globalThis.previewDone && globalThis.providerDone && globalThis.configDone) finish()
}

app.whenReady().then(() => {
  host = startHost({
    onEvent(event) {
      if (event?.type === 'session/attached' && !requested) {
        requested = true
        host.send({ v: 1, type: 'sessions/list', requestId: 'web-list', offset: 0, limit: 10, query: '', source: 'dsh-web' })
        host.send({ v: 1, type: 'providers/list', requestId: 'providers' })
      }
      if (event?.type === 'sessions/listed' && event.requestId === 'web-list') {
        check('official DSH Web archive lists at least one session', event.items.length > 0)
        check('every external row is marked dsh-web and persisted', event.items.every((item) => item.source === 'dsh-web' && item.persisted))
        const target = event.items.find((item) => item.sessionId.includes('7b139fbd')) ?? event.items[0]
        if (target) host.send({ v: 1, type: 'session/preview', requestId: 'preview', sessionId: target.sessionId })
      }
      if (event?.type === 'session/previewed') {
        check('DSH Web session opens as read-only preview', event.source === 'dsh-web' && Array.isArray(event.events))
        check('preview contains a contiguous semantic event stream', event.events.length > 0 && event.events[0]?.seq === 0)
        globalThis.previewDone = true
        maybeFinish()
      }
      if (event?.type === 'providers/listed' && event.requestId === 'providers') {
        check('Harness provider directory is available', event.items.length > 0)
        check('provider wire never contains credential values', !JSON.stringify(event.items).toLowerCase().includes('apikey'))
        globalThis.providerDone = true
        host.send({
          v: 1, type: 'provider/add', requestId: 'add-provider',
          draft: {
            providerId: 'probe-openai', displayName: 'Probe OpenAI',
            baseURL: 'https://example.invalid/v1', api: 'openai-completions',
            modelIds: ['probe-model'], apiKey: 'sk-fake-provider-probe',
          },
        })
      }
      if (event?.type === 'provider/save-result' && event.requestId === 'add-provider') {
        check('custom OpenAI-compatible provider saves through official settings/credentials', event.status === 'ok')
      }
      if (event?.type === 'providers/listed' && event.requestId === 'add-provider') {
        const custom = event.items.find((item) => item.id === 'probe-openai')
        check('saved provider activates with its declared model', custom?.active === true && custom.models.some((model) => model.id === 'probe-model'))
        host.send({ v: 1, type: 'model/select', requestId: 'select-model', provider: 'probe-openai', model: 'probe-model' })
      }
      if (event?.type === 'command/result' && event.requestId === 'select-model') {
        check('provider/model selection is accepted for the next request', event.status === 'ok')
        globalThis.configDone = true
        maybeFinish()
      }
      if (event?.type === 'providers/list-error' || event?.type === 'sessions/list-error') {
        console.log('[FAIL]', event.message)
        failures++
        finish()
      }
    },
    onExit(code) {
      if (!globalThis.previewDone || !globalThis.providerDone || !globalThis.configDone) {
        console.log(`[FAIL] host exited early (${code})`)
        app.exit(1)
      }
    },
  })
})
