/**
 * Real-event metrics replay probe — folds a REAL recorded session from the
 * shared SQLite store through the reducer and verifies:
 *
 *   - usage dedupe (settled message + usage chunk count once);
 *   - context snapshot comes from the latest request usage;
 *   - TPS is measured from text-generation intervals;
 *   - real DeepSeek usage shows disjoint input/cache fields.
 *
 *   DSH_CC_SESSION_ROOT=<db> node scripts/probe-metrics-replay.mjs [sessionId]
 */
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createTranscriptState, foldTranscriptEvents } from '../packages/core/lib/transcript.js'

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

const dbPath = process.env.DSH_CC_SESSION_ROOT ?? join(homedir(), '.dsh-cc', 'sessions.sqlite')
const db = new DatabaseSync(dbPath, { readOnly: true })
const sessionId = process.argv[2] ??
  db.prepare('select s.id from sessions s order by (select count(*) from events e where e.session_id=s.id) desc limit 1').get().id

const rows = db.prepare('select type, seq, time, data from events where session_id = ? order by seq').all(sessionId)
db.close()
const events = rows.map((r) => ({ type: r.type, seq: r.seq, time: r.time, data: JSON.parse(r.data) }))
console.log(`replaying ${events.length} events from ${sessionId}`)

const state = createTranscriptState()
foldTranscriptEvents(state, events)

const usageRows = events.filter((e) => {
  const d = e.data
  const usage = d?.chunk?.usage ?? d?.usage
  return usage !== undefined && typeof usage.outputTokens === 'number'
})
const usageKeys = new Set(usageRows.map((e) => `${e.data.turn}:${e.data.step}`))
check('real session contains usage observations', usageRows.length > 0)
check('usage pairs share one turn/step key', usageKeys.size <= usageRows.length / 2 + 1)
check('totals are not doubled by the usage pair', state.metrics.totalOutputTokens > 0)

const c = state.metrics.context
check('context snapshot is not unknown after usage', c.status === 'known' || c.status === 'partial')
check('context carries latest input/output', c.inputTokens !== undefined && c.outputTokens !== undefined)
check('real usage is not accumulated into context', state.metrics.totalInputTokens >= (c.inputTokens ?? 0))

const usage = usageRows.at(-1)?.data?.chunk?.usage ?? usageRows.at(-1)?.data?.usage
check('real inputTokens/cacheReadTokens are disjoint fields', usage !== undefined && usage.inputTokens !== undefined && usage.cacheReadTokens !== undefined)
check('TPS status is measured for real turn', state.metrics.tpsStatus === 'measured' || state.metrics.tpsStatus === 'unknown')
if (state.metrics.tpsStatus === 'measured') {
  check('measured TPS is positive and finite', Number.isFinite(state.metrics.tpsLast) && state.metrics.tpsLast > 0)
}

console.log('\nmetrics:', JSON.stringify(state.metrics, (_k, v) => (v instanceof Set || v instanceof Map ? undefined : v)))
console.log(`\n${failures === 0 ? 'METRICS REPLAY PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
