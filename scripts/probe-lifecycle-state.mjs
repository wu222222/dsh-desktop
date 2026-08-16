/**
 * Lifecycle state/notification policy probe — pure rules, no Electron.
 *
 *   node scripts/probe-lifecycle-state.mjs
 */
import {
  appUserModelId,
  foldLifecycleEvent,
  questionNotificationKey,
  turnNotificationKey,
  turnNotificationMessage,
} from '../packages/desktop/src/main/lifecycle.mjs'

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

check('dev and packaged AppUserModelID differ', appUserModelId(false) !== appUserModelId(true) && appUserModelId(false).endsWith('.dev'))

const ctx = { state: 'idle', agentWorking: false }
foldLifecycleEvent(ctx, { type: 'agent/status', status: 'running' })
check('running status derives working', ctx.state === 'working')
foldLifecycleEvent(ctx, { type: 'question/ask', key: 'q1', question: { id: 'q' } })
check('question derives question state', ctx.state === 'question')
foldLifecycleEvent(ctx, { type: 'agent/status', status: 'running' })
check('agent status does not overwrite question', ctx.state === 'question')
foldLifecycleEvent(ctx, { type: 'question/dismiss' })
check('question dismiss returns to working while agent runs', ctx.state === 'working')
foldLifecycleEvent(ctx, { type: 'session/event', event: { type: 'turn/end', data: { reason: { kind: 'error' } } } })
check('error turn derives error state', ctx.state === 'error')
foldLifecycleEvent(ctx, { type: 'session/event', event: { type: 'turn/start', data: { turn: 2 } } })
check('next turn clears error state', ctx.state === 'working')

check('turn key is stable', turnNotificationKey('s1', 3) === 's1:turn:3')
check('turn key rejects malformed turn', turnNotificationKey('s1', '3') === undefined)
check('question key uses stable panel key', questionNotificationKey({ sessionId: 's', key: '1-0' }) === 's:1-0')
check('question key falls back to question id', questionNotificationKey({ sessionId: 's', question: { id: 'q' } }) === 's:q')
check('turn completed notification is safe', turnNotificationMessage('completed')?.body === '回合完成')
check('turn failure notification is safe', turnNotificationMessage('error')?.body === '回合失败')
check('non-completed/error turns do not notify', turnNotificationMessage('aborted') === undefined)

console.log(`\n${failures === 0 ? 'LIFECYCLE STATE PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
