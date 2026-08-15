/**
 * Offline replay of the core transcript reducer against a REAL recorded
 * session from the shared SQLite store. Proves the wire→view-model derivation
 * without burning an API key or booting the tree.
 *
 *   node scripts/replay-transcript.mjs [sessionId]
 *
 * Defaults to the latest session. Prints the derived rows/metrics/title and
 * runs a few hard assertions (text length, reasoning separation, injected
 * context filtered out, metrics sourced). Exits non-zero on failure.
 */
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createTranscriptState, foldTranscriptEvents } from '../packages/core/lib/transcript.js'

const dbPath = process.env.DSH_CC_SESSION_ROOT ?? join(homedir(), '.dsh-cc', 'sessions.sqlite')
const db = new DatabaseSync(dbPath, { readOnly: true })

let sessionId = process.argv[2]
if (!sessionId) {
  const latest = db.prepare('select id from sessions order by created_at desc limit 1').get()
  if (!latest) {
    console.error('no sessions in store — run a headless/desktop turn first')
    process.exit(2)
  }
  sessionId = latest.id
}
console.log(`replaying session ${sessionId} from ${dbPath}\n`)

const records = db
  .prepare('select type, seq, time, data from events where session_id = ? order by seq')
  .all(sessionId)

const wires = records.map((r) => ({
  type: r.type,
  seq: r.seq,
  time: r.time,
  data: JSON.parse(r.data),
}))
console.log(`events: ${wires.length}\n`)

const state = createTranscriptState()
foldTranscriptEvents(state, wires)

// ── render the derived view-model ──
for (const row of state.rows) {
  const label = row.kind.toUpperCase().padEnd(9)
  const stream = row.streaming ? ' (streaming)' : ''
  let body = row.text
  if (row.kind === 'tool' && row.tool) {
    body = `${row.tool.name}[${row.tool.status}] args=${row.tool.argsText}${row.tool.resultText ? ' → ' + row.tool.resultText : ''}${row.tool.errorText ? ' ERR ' + row.tool.errorText : ''}`
  }
  const flat = body.replace(/\s+/g, ' ').trim()
  console.log(`${label}${stream} ${flat.length > 120 ? flat.slice(0, 120) + '…' : flat}`)
}
console.log('\n── metrics ──')
console.log(
  `model=${state.metrics.model ?? '-'} provider=${state.metrics.provider ?? '-'} effort=${state.metrics.reasoningEffort ?? '-'}`,
)
console.log(
  `contextWindow=${state.metrics.contextWindow ?? '-'} totalIn=${state.metrics.totalInputTokens} totalOut=${state.metrics.totalOutputTokens}`,
)
if (state.metrics.lastUsage) console.log(`lastUsage=${JSON.stringify(state.metrics.lastUsage)}`)
console.log(`title=${state.title ?? '-'} working=${state.working} error=${state.error ?? '-'}`)

// ── assertions ──
const assistantRows = state.rows.filter((r) => r.kind === 'assistant')
const reasoningRows = state.rows.filter((r) => r.kind === 'reasoning')
const userRows = state.rows.filter((r) => r.kind === 'user')
const assistantText = assistantRows.map((r) => r.text).join('')

let failures = 0
function check(name, cond) {
  console.log(`\n[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}
check('derived at least one assistant row', assistantRows.length > 0)
check('assistant text non-trivial (>200 chars)', assistantText.length > 200)
check('reasoning separated into its own row(s)', reasoningRows.length > 0)
check(
  'reasoning text NOT mixed into assistant text',
  !/The user is asking/.test(assistantText),
)
check('at least one human user row', userRows.length >= 1)
check(
  'injected context NOT rendered as user rows',
  userRows.every((r) => !/Current runtime context/i.test(r.text)),
)
check('model sourced from request/header', typeof state.metrics.model === 'string' && state.metrics.model !== '')
check('contextWindow sourced from request/context', typeof state.metrics.contextWindow === 'number' && state.metrics.contextWindow > 0)
check('token usage accumulated', state.metrics.totalOutputTokens > 0)
check('no row left stuck streaming after replay', state.rows.every((r) => !r.streaming))

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
