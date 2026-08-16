import {
  applyToolPresentation,
  applyTranscriptEvent,
  createTranscriptState,
} from '../packages/core/lib/transcript.js'

let failures = 0
function check(name, condition) {
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${name}`)
  if (!condition) failures++
}

const state = createTranscriptState()
const event = (type, seq, data = {}) => ({ type, seq, time: seq, data })
applyTranscriptEvent(state, event('turn/start', 1, { turn: 1 }))
applyTranscriptEvent(state, event('tool/call', 2, { turn: 1, step: 1, callId: 'edit-1', name: 'write', arguments: '{}' }))
applyToolPresentation(state, 'edit-1', 'call', {
  card: 'diff',
  title: 'Write src/app.ts',
  locations: [{ path: 'src/app.ts' }],
  diffs: [{ path: 'src/app.ts', oldText: null, newText: 'export const ok = true\n' }],
})
applyTranscriptEvent(state, event('tool/result', 3, {
  turn: 1,
  step: 1,
  message: { source: { callId: 'edit-1' }, content: [{ isError: false, content: [{ type: 'text', text: 'ok' }] }] },
}))
applyToolPresentation(state, 'edit-1', 'result', {
  card: 'diff',
  diffs: [{ path: 'src/app.ts', oldText: '', newText: 'export const ok = true\n' }],
})
applyTranscriptEvent(state, event('assistant/message', 4, {
  turn: 1,
  step: 2,
  message: { content: [{ type: 'text', text: '完成。' }] },
}))
applyTranscriptEvent(state, event('turn/end', 5, { turn: 1, reason: { kind: 'completed' } }))

const tool = state.rows.find((row) => row.kind === 'tool')?.tool
const closing = state.rows.find((row) => row.kind === 'assistant')
check('official call title projected onto tool card', tool?.presentation?.title === 'Write src/app.ts')
check('result diff replaces pending diff', tool?.presentation?.diffs?.[0]?.oldText === '')
check('result projection retains call-time locations', tool?.presentation?.locations?.[0]?.path === 'src/app.ts')
check('successful mutation becomes one turn deliverable', closing?.deliverables?.join(',') === 'src/app.ts')

const failed = createTranscriptState()
applyTranscriptEvent(failed, event('turn/start', 10, { turn: 2 }))
applyTranscriptEvent(failed, event('tool/call', 11, { turn: 2, step: 1, callId: 'bad', name: 'write', arguments: '{}' }))
applyToolPresentation(failed, 'bad', 'call', { card: 'generic', title: 'Edit nope.ts', kind: 'edit', locations: [{ path: 'nope.ts' }] })
applyTranscriptEvent(failed, event('tool/result', 12, {
  message: { source: { callId: 'bad' }, content: [{ isError: true, content: [{ type: 'text', text: 'denied' }] }] },
}))
applyTranscriptEvent(failed, event('assistant/message', 13, { message: { content: [{ type: 'text', text: '失败。' }] } }))
applyTranscriptEvent(failed, event('turn/end', 14, { reason: { kind: 'completed' } }))
check('failed mutation never becomes a deliverable', failed.rows.every((row) => !row.deliverables?.length))
check('model-facing isError settles the tool card as failed', failed.rows.find((row) => row.kind === 'tool')?.tool?.status === 'error')

console.log(`\n${failures === 0 ? 'DELIVERABLES PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
