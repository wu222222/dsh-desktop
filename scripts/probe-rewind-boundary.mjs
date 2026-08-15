/**
 * Rewind boundary unit probe — pure seed math without LLM/Electron:
 *
 *   node scripts/probe-rewind-boundary.mjs
 *
 * Verifies the closed-turn-only anchor rules:
 *   - first user message with no earlier turn/end is rejected;
 *   - a later user message seeds through the nearest earlier turn/end;
 *   - a turn/end anchor seeds through itself;
 *   - non-anchor event types and missing seq are rejected;
 *   - an unbalanced prefix (dangling tool call) is rejected.
 */
import { findRewindBoundary } from '../packages/host/lib/rewind.js'

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

const events = [
  { type: 'turn/start', seq: 0, time: 0, data: { turn: 1 } },
  { type: 'user/message', seq: 1, time: 1, data: { content: [] } },
  { type: 'assistant/message', seq: 2, time: 2, data: {} },
  { type: 'turn/end', seq: 3, time: 3, data: { reason: { kind: 'completed' } } },
  { type: 'turn/start', seq: 4, time: 4, data: { turn: 2 } },
  { type: 'user/message', seq: 5, time: 5, data: { content: [] } },
  { type: 'tool/call', seq: 6, time: 6, data: { callId: 't1', name: 'bash' } },
  { type: 'tool/result', seq: 7, time: 7, data: { message: { source: { callId: 't1' } } } },
  { type: 'assistant/message', seq: 8, time: 8, data: {} },
  { type: 'turn/end', seq: 9, time: 9, data: { reason: { kind: 'completed' } } },
]

const first = findRewindBoundary(events, 1)
check('first user message without closed turn is rejected', !first.ok && first.reason === 'no-closed-turn-before')

const second = findRewindBoundary(events, 5)
check('second user message anchors to nearest prior turn/end', second.ok && second.endSeq === 3 && second.seed.length === 4)
check('second user message seed contains first completed turn', second.ok && second.seed.some((e) => e.seq === 0) && second.seed.some((e) => e.seq === 3))

const turnEnd = findRewindBoundary(events, 3)
check('turn/end anchor is accepted', turnEnd.ok && turnEnd.endSeq === 3)

const missing = findRewindBoundary(events, 99)
check('missing seq is rejected', !missing.ok && missing.reason === 'missing-event')

const badAnchor = findRewindBoundary(events, 0)
check('turn/start is not a valid anchor', !badAnchor.ok && badAnchor.reason === 'invalid-anchor')

const unbalanced = [
  { type: 'turn/start', seq: 0, time: 0, data: {} },
  { type: 'user/message', seq: 1, time: 1, data: {} },
  { type: 'tool/call', seq: 2, time: 2, data: { callId: 't2', name: 'bash' } },
  { type: 'turn/end', seq: 3, time: 3, data: {} },
]
const badSeed = findRewindBoundary(unbalanced, 3)
check('dangling tool call is rejected', !badSeed.ok && badSeed.reason === 'unbalanced-seed')

console.log(`\n${failures === 0 ? 'REWIND BOUNDARY PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
