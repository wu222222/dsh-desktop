/**
 * Transcript metrics replay probe.
 *
 * Default: deterministic anonymized fixture (safe for CI and empty profiles).
 * Real-session diagnostic: pass a session id or DSH_CC_REPLAY_SESSION.
 *
 *   npm run probe:metrics-replay
 *   npm run probe:metrics-replay -- <sessionId>
 */
import { createTranscriptState, foldTranscriptEvents } from '../packages/core/lib/transcript.js'
import { REPLAY_EXPECTED } from './fixtures/replay-session.mjs'
import { deduplicatedUsage, loadReplaySource, usageOf } from './replay-source.mjs'

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

let source
try {
  source = loadReplaySource()
} catch (error) {
  console.error(`[metrics-replay] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}

console.log(`replaying ${source.events.length} events from ${source.sessionId} (${source.label})`)
const state = createTranscriptState()
foldTranscriptEvents(state, source.events)

const deduped = deduplicatedUsage(source.events)
check('session contains usage observations', deduped.observations.length > 0)
check('usage totals equal unique turn/step observations',
  state.metrics.totalInputTokens === deduped.inputTokens
  && state.metrics.totalOutputTokens === deduped.outputTokens)

if (source.mode === 'fixture') {
  check('fixture contains the duplicated usage pair', deduped.observations.length === 2 && deduped.unique.size === 1)
  check('usage pair counts input/output exactly once',
    state.metrics.totalInputTokens === REPLAY_EXPECTED.inputTokens
    && state.metrics.totalOutputTokens === REPLAY_EXPECTED.outputTokens)
  const context = state.metrics.context
  check('context snapshot contains exact disjoint fixture segments',
    context.status === 'known'
    && context.window === REPLAY_EXPECTED.contextWindow
    && context.inputTokens === REPLAY_EXPECTED.inputTokens
    && context.cacheTokens === REPLAY_EXPECTED.cacheReadTokens + REPLAY_EXPECTED.cacheWriteTokens
    && context.outputTokens === REPLAY_EXPECTED.outputTokens)
  check('TPS is measured from the fixture text interval',
    state.metrics.tpsStatus === 'measured' && state.metrics.tpsLast === REPLAY_EXPECTED.tps)
} else {
  const terminal = [...source.events].reverse().find((event) => event.type === 'turn/end')
  const terminalKind = terminal?.data?.reason?.kind
  if (terminalKind === 'error' || terminalKind === 'aborted' || terminalKind === 'interrupted') {
    check(`terminal ${terminalKind} turn maps to TPS error`, state.metrics.tpsStatus === 'error')
  } else if (terminalKind === 'completed') {
    check('completed real turn has measured or unknown TPS',
      state.metrics.tpsStatus === 'measured' || state.metrics.tpsStatus === 'unknown')
  } else {
    check('open/legacy real turn retains a valid TPS state',
      ['streaming', 'measured', 'unknown', 'error'].includes(state.metrics.tpsStatus))
  }
  if (state.metrics.tpsStatus === 'measured') {
    check('measured real-session TPS is positive and finite',
      Number.isFinite(state.metrics.tpsLast) && state.metrics.tpsLast > 0)
  }
  const lastUsage = [...source.events].reverse().map(usageOf).find((usage) => usage !== undefined)
  check('real-session usage fields remain non-negative',
    lastUsage !== undefined
    && [lastUsage.inputTokens, lastUsage.outputTokens, lastUsage.cacheReadTokens, lastUsage.cacheWriteTokens]
      .filter((value) => value !== undefined)
      .every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0))
}

console.log('\nmetrics:', JSON.stringify(state.metrics, (_key, value) => (value instanceof Set || value instanceof Map ? undefined : value)))
console.log(`\n${failures === 0 ? 'METRICS REPLAY PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
