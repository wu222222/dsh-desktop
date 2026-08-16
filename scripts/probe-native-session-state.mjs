import path from 'node:path'
import { NativeSessionState } from '../packages/desktop/src/main/native-session-state.mjs'

let failures = 0
function check(name, condition) {
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${name}`)
  if (!condition) failures++
}

const state = new NativeSessionState()
const cwd = path.resolve('F:/workspace/demo')
state.observe({ type: 'session/attached', sessionId: 'desktop-1', cwd })
state.observe({
  type: 'tool/presentation', sessionId: 'desktop-1', for: 'call', callId: 'ok',
  view: { card: 'diff', locations: [{ path: 'src/app.ts' }] },
})
state.observe({
  type: 'session/event', sessionId: 'desktop-1',
  event: { type: 'tool/result', data: { message: { source: { callId: 'ok' }, content: [{ isError: false }] } } },
})
check('successful mutation path is openable', state.openablePath('src/app.ts') === path.resolve(cwd, 'src/app.ts'))
check('renderer cannot open an arbitrary workspace path', state.openablePath('src/secret.ts') === undefined)

state.observe({
  type: 'tool/presentation', sessionId: 'desktop-1', for: 'call', callId: 'read',
  view: { card: 'generic', kind: 'read', locations: [{ path: 'src/read.ts' }] },
})
state.observe({
  type: 'session/event', sessionId: 'desktop-1',
  event: { type: 'tool/result', data: { message: { source: { callId: 'read' }, content: [{ isError: false }] } } },
})
check('read-only location never enters open allowlist', state.openablePath('src/read.ts') === undefined)

state.observe({
  type: 'tool/presentation', sessionId: 'desktop-1', for: 'call', callId: 'bad',
  view: { card: 'generic', kind: 'edit', locations: [{ path: 'src/bad.ts' }] },
})
state.observe({
  type: 'session/event', sessionId: 'desktop-1',
  event: { type: 'tool/result', data: { error: { code: 'DENIED' }, message: { source: { callId: 'bad' }, content: [{ isError: true }] } } },
})
check('failed mutation never enters open allowlist', state.openablePath('src/bad.ts') === undefined)

state.observe({ type: 'session/event', sessionId: 'desktop-1', event: { type: 'session/title', data: { title: 'Desktop work' } } })
const desktop = state.exportSnapshot('desktop-1')
check('Desktop export snapshot retains exact events and metadata', desktop?.title === 'Desktop work' && desktop.events.length === 4 && desktop.source === 'desktop')
state.observe({ type: 'session/previewed', sessionId: 'web-1', title: 'Web work', source: 'dsh-web', events: [{ type: 'user/message' }] })
const web = state.exportSnapshot('web-1')
check('DSH Web preview can be exported read-only', web?.source === 'dsh-web' && web.events.length === 1)

state.observe({ type: 'session/attached', sessionId: 'desktop-2', cwd })
check('session switch clears native path authority', state.openablePath('src/app.ts') === undefined)

console.log(`\n${failures === 0 ? 'NATIVE SESSION STATE PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
