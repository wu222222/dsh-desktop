import { applyTranscriptEvent, createTranscriptState } from '../packages/core/lib/transcript.js'

let failures = 0
function check(name, condition) {
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${name}`)
  if (!condition) failures++
}
const event = (type, seq, data = {}) => ({ type, seq, time: seq, data })

const complete = createTranscriptState()
for (const item of [
  event('turn/start', 1, { turn: 1 }),
  event('tool-workflow/run-start', 2, { runId: 'run-1', name: 'review-and-fix' }),
  event('tool-workflow/agent-start', 3, { runId: 'run-1', seq: 1, label: 'Review', phase: 'analysis', childId: 'child-a' }),
  event('tool-workflow/agent-start', 4, { runId: 'run-1', seq: 2, label: 'Fix', phase: 'implementation', childId: 'child-b' }),
  event('tool-workflow/agent-end', 5, { runId: 'run-1', seq: 1, outcome: 'completed' }),
  event('tool-workflow/agent-end', 6, { runId: 'run-1', seq: 2, outcome: 'failed' }),
  event('tool-workflow/run-end', 7, { runId: 'run-1', stopReason: 'error' }),
  event('turn/end', 8, { turn: 1, reason: { kind: 'completed' } }),
]) applyTranscriptEvent(complete, item)
const run = complete.rows.find((row) => row.kind === 'workflow')?.workflow
check('workflow run reconstructed from four durable event types', run?.name === 'review-and-fix' && run.members.length === 2)
check('member phase and child identity preserved', run?.members[0]?.phase === 'analysis' && run.members[0]?.childId === 'child-a')
check('member outcomes settle independently', run?.members[0]?.status === 'completed' && run.members[1]?.status === 'failed')
check('run error maps to failed without rewriting member outcomes', run?.status === 'failed')

const interrupted = createTranscriptState()
for (const item of [
  event('turn/start', 10, { turn: 2 }),
  event('tool-workflow/run-start', 11, { runId: 'run-2', name: 'partial' }),
  event('tool-workflow/agent-start', 12, { runId: 'run-2', seq: 1, label: 'Worker', childId: 'child-c' }),
  event('turn/end', 13, { turn: 2, reason: { kind: 'interrupted' } }),
]) applyTranscriptEvent(interrupted, item)
const partial = interrupted.rows.find((row) => row.kind === 'workflow')?.workflow
check('missing terminal events freeze run and members as interrupted', partial?.status === 'interrupted' && partial.members[0]?.status === 'interrupted')

console.log(`\n${failures === 0 ? 'WORKFLOW REDUCER PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
