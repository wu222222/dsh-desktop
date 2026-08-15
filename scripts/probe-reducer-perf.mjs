/**
 * Reducer performance probe — folds a synthetic 60k-event session through
 * both the live path and the replay-coalescing path. Budget is intentionally
 * generous (CI variance), but the probe guards against accidental O(n²)
 * regressions and verifies the fold does not leave open streaming rows.
 *
 *   node scripts/probe-reducer-perf.mjs
 */
import { createTranscriptState, applyTranscriptEvent, foldTranscriptEvents } from '../packages/core/lib/transcript.js'

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

const events = []
const now = 1_700_000_000_000
for (let turn = 1; turn <= 20; turn++) {
  events.push({ type: 'turn/start', seq: events.length, time: now + events.length, data: { turn } })
  events.push({ type: 'user/message', seq: events.length, time: now + events.length, data: { source: { kind: 'user' }, content: [{ type: 'text', text: `message ${turn}` }] } })
  for (let i = 0; i < 3_000; i++) {
    events.push({ type: 'assistant/chunk', seq: events.length, time: now + events.length, data: { turn, step: 1, chunk: { type: 'text-delta', text: 'x' } } })
  }
  events.push({ type: 'assistant/chunk', seq: events.length, time: now + events.length, data: { turn, step: 1, chunk: { type: 'usage', usage: { inputTokens: 10, outputTokens: 3000, cacheReadTokens: 100 } } } })
  events.push({ type: 'turn/end', seq: events.length, time: now + events.length, data: { reason: { kind: 'completed' } } })
}

let t0 = process.hrtime.bigint()
const live = createTranscriptState()
for (const event of events) applyTranscriptEvent(live, event)
const liveMs = Number(process.hrtime.bigint() - t0) / 1e6
check('live fold of 60k events under 2s', liveMs < 2_000)
check('live fold settles all rows', live.rows.every((row) => row.streaming !== true))

t0 = process.hrtime.bigint()
const replayed = createTranscriptState()
foldTranscriptEvents(replayed, events)
const replayMs = Number(process.hrtime.bigint() - t0) / 1e6
check('replay fold of 60k events under 2s', replayMs < 2_000)
check('replay fold produces same output totals', replayed.metrics.totalOutputTokens === live.metrics.totalOutputTokens)

console.log(`live=${liveMs.toFixed(1)}ms replay=${replayMs.toFixed(1)}ms events=${events.length}`)
console.log(`\n${failures === 0 ? 'REDUCER PERF PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
