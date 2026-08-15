/**
 * Metrics reducer probe — pure algorithm verification:
 *   - usage chunk + settled message for the same turn/step count ONCE;
 *   - context snapshot uses latest request usage, not cumulative totals;
 *   - TPS counts only text-generation time (reasoning/tool gaps excluded);
 *   - missing usage stays unknown; error turns never fabricate TPS;
 *   - out-of-order timestamps degrade safely;
 *   - compaction marks the context snapshot unknown again.
 */
import { createTranscriptState, applyTranscriptEvent } from '../packages/core/lib/transcript.js'

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

const ev = (type, seq, time, data = {}) => ({ type, seq, time, data })

// 1. Deduplicated usage + known context + TPS.
{
  const state = createTranscriptState()
  for (const e of [
    ev('turn/start', 0, 1000, { turn: 1 }),
    ev('request/header', 1, 1010, { header: { config: { model: 'm', provider: 'p' } } }),
    ev('request/context', 2, 1011, { contextWindow: 1000000 }),
    ev('assistant/chunk', 3, 1200, { turn: 1, step: 1, chunk: { type: 'text-delta', text: 'a' } }),
    ev('assistant/chunk', 4, 1400, { turn: 1, step: 1, chunk: { type: 'text-delta', text: 'b' } }),
    ev('assistant/chunk', 5, 1600, { turn: 1, step: 1, chunk: { type: 'usage', usage: { inputTokens: 10, outputTokens: 50, cacheReadTokens: 90, cacheWriteTokens: 0 } } }),
    ev('assistant/message', 6, 1600, { turn: 1, step: 1, message: { content: [] }, usage: { inputTokens: 10, outputTokens: 50, cacheReadTokens: 90, cacheWriteTokens: 0 } }),
    ev('turn/end', 7, 1600, { reason: { kind: 'completed' } }),
  ]) applyTranscriptEvent(state, e)

  check('usage pair counts output once', state.metrics.totalOutputTokens === 50)
  check('usage pair counts input once', state.metrics.totalInputTokens === 10)
  const c = state.metrics.context
  check('context snapshot is known from latest request', c.status === 'known')
  check('context segments are disjoint', c.inputTokens === 10 && c.cacheTokens === 90 && c.outputTokens === 50 && c.window === 1000000)
  check('TPS measured from generation time', state.metrics.tpsStatus === 'measured' && state.metrics.tpsLast === 250)
}

// 2. Reasoning + tool wait excluded.
{
  const state = createTranscriptState()
  for (const e of [
    ev('turn/start', 0, 0, { turn: 1 }),
    ev('assistant/chunk', 1, 100, { turn: 1, step: 1, chunk: { type: 'reasoning-delta', text: 'r' } }),
    ev('assistant/chunk', 2, 2000, { turn: 1, step: 1, chunk: { type: 'text-delta', text: 'a' } }),
    ev('assistant/chunk', 3, 2100, { turn: 1, step: 1, chunk: { type: 'text-delta', text: 'b' } }),
    ev('tool/call', 4, 2500, { callId: 't', name: 'bash' }),
    ev('tool/result', 5, 6000, { message: { source: { callId: 't' } } }),
    ev('assistant/chunk', 6, 7000, { turn: 1, step: 2, chunk: { type: 'text-delta', text: 'c' } }),
    ev('assistant/chunk', 7, 7100, { turn: 1, step: 2, chunk: { type: 'text-delta', text: 'd' } }),
    ev('assistant/chunk', 8, 7100, { turn: 1, step: 2, chunk: { type: 'usage', usage: { inputTokens: 0, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 } } }),
    ev('turn/end', 9, 7100, { reason: { kind: 'completed' } }),
  ]) applyTranscriptEvent(state, e)
  check('TPS excludes reasoning and tool wait', state.metrics.tpsStatus === 'measured' && state.metrics.tpsLast === 100)
}

// 3. Missing usage stays unknown.
{
  const state = createTranscriptState()
  for (const e of [
    ev('turn/start', 0, 0),
    ev('assistant/chunk', 1, 100, { chunk: { type: 'text-delta', text: 'x' } }),
    ev('turn/end', 2, 200, { reason: { kind: 'completed' } }),
  ]) applyTranscriptEvent(state, e)
  check('no usage → context unknown', state.metrics.context.status === 'unknown')
  check('no tokens → TPS unknown', state.metrics.tpsStatus === 'unknown' && state.metrics.tpsLast === undefined)
}

// 4. Error turn never fabricates TPS.
{
  const state = createTranscriptState()
  for (const e of [
    ev('turn/start', 0, 0),
    ev('assistant/chunk', 1, 100, { chunk: { type: 'text-delta', text: 'x' } }),
    ev('turn/end', 2, 200, { reason: { kind: 'error', error: { message: 'boom' } } }),
  ]) applyTranscriptEvent(state, e)
  check('error turn → tps error', state.metrics.tpsStatus === 'error' && state.metrics.tpsLast === undefined)
}

// 5. Out-of-order timestamps never produce a negative/oversized interval.
{
  const state = createTranscriptState()
  for (const e of [
    ev('turn/start', 0, 100),
    ev('assistant/chunk', 1, 200, { turn: 1, step: 1, chunk: { type: 'text-delta', text: 'a' } }),
    ev('assistant/chunk', 2, 150, { turn: 1, step: 1, chunk: { type: 'text-delta', text: 'b' } }),
    ev('assistant/chunk', 3, 200, { turn: 1, step: 1, chunk: { type: 'usage', usage: { inputTokens: 0, outputTokens: 10, cacheReadTokens: 0 } } }),
    ev('turn/end', 4, 200, { reason: { kind: 'completed' } }),
  ]) applyTranscriptEvent(state, e)
  check('out-of-order time stays safe', state.metrics.tpsStatus !== 'error')
}

// 6. Compaction invalidates the stale snapshot.
{
  const state = createTranscriptState()
  for (const e of [
    ev('request/context', 0, 0, { contextWindow: 1000000 }),
    ev('assistant/chunk', 1, 10, { chunk: { type: 'usage', usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 } } }),
    ev('compaction/summary', 2, 20, {}),
  ]) applyTranscriptEvent(state, e)
  check('compaction marks context unknown', state.metrics.context.status === 'unknown')
}

console.log(`\n${failures === 0 ? 'METRICS REDUCER PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
