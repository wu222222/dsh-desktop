/**
 * Offline replay of the core transcript reducer.
 *
 * Default: deterministic anonymized fixture. Pass a session id (or set
 * DSH_CC_REPLAY_SESSION) to inspect one real SQLite session without applying
 * fixture-specific assumptions to it.
 */
import { createTranscriptState, foldTranscriptEvents } from '../packages/core/lib/transcript.js'
import {
  REPLAY_ASSISTANT_SENTINEL,
  REPLAY_EXPECTED,
  REPLAY_INJECTED_SENTINEL,
  REPLAY_REASONING_SENTINEL,
} from './fixtures/replay-session.mjs'
import { deduplicatedUsage, loadReplaySource } from './replay-source.mjs'

let source
try {
  source = loadReplaySource()
} catch (error) {
  console.error(`[replay] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}

console.log(`replaying session ${source.sessionId} from ${source.label}`)
console.log(`events: ${source.events.length}\n`)

const state = createTranscriptState()
foldTranscriptEvents(state, source.events)

for (const row of state.rows) {
  const label = row.kind.toUpperCase().padEnd(9)
  const stream = row.streaming ? ' (streaming)' : ''
  let body = row.text
  if (row.kind === 'tool' && row.tool) {
    body = `${row.tool.name}[${row.tool.status}] args=${row.tool.argsText}${row.tool.resultText ? ` → ${row.tool.resultText}` : ''}${row.tool.errorText ? ` ERR ${row.tool.errorText}` : ''}`
  }
  const flat = body.replace(/\s+/g, ' ').trim()
  console.log(`${label}${stream} ${flat.length > 120 ? `${flat.slice(0, 120)}…` : flat}`)
}

console.log('\n── metrics ──')
console.log(`model=${state.metrics.model ?? '-'} provider=${state.metrics.provider ?? '-'} effort=${state.metrics.reasoningEffort ?? '-'}`)
console.log(`contextWindow=${state.metrics.contextWindow ?? '-'} totalIn=${state.metrics.totalInputTokens} totalOut=${state.metrics.totalOutputTokens}`)
if (state.metrics.lastUsage) console.log(`lastUsage=${JSON.stringify(state.metrics.lastUsage)}`)
console.log(`title=${state.title ?? '-'} working=${state.working} error=${state.error ?? '-'}`)

const assistantRows = state.rows.filter((row) => row.kind === 'assistant')
const reasoningRows = state.rows.filter((row) => row.kind === 'reasoning')
const userRows = state.rows.filter((row) => row.kind === 'user')
const assistantText = assistantRows.map((row) => row.text).join('')
const reasoningText = reasoningRows.map((row) => row.text).join('')
const userText = userRows.map((row) => row.text).join('\n')
const deduped = deduplicatedUsage(source.events)

let failures = 0
function check(name, cond) {
  console.log(`\n[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

check('replay loaded at least one event', source.events.length > 0)
check('usage totals equal unique turn/step observations',
  state.metrics.totalInputTokens === deduped.inputTokens
  && state.metrics.totalOutputTokens === deduped.outputTokens)

if (source.mode === 'fixture') {
  check('fixture assistant answer is rendered', assistantText.includes(REPLAY_ASSISTANT_SENTINEL))
  check('fixture reasoning is separated',
    reasoningText.includes(REPLAY_REASONING_SENTINEL)
    && !assistantText.includes(REPLAY_REASONING_SENTINEL))
  check('plugin-injected context is filtered from user rows', !userText.includes(REPLAY_INJECTED_SENTINEL))
  check('fixture model/provider are sourced from request metadata',
    state.metrics.model === REPLAY_EXPECTED.model && state.metrics.provider === REPLAY_EXPECTED.provider)
  check('fixture context window is sourced from request/context',
    state.metrics.contextWindow === REPLAY_EXPECTED.contextWindow)
  check('fixture usage pair is accumulated once',
    state.metrics.totalInputTokens === REPLAY_EXPECTED.inputTokens
    && state.metrics.totalOutputTokens === REPLAY_EXPECTED.outputTokens)
} else {
  const hasDirectUser = source.events.some((event) => event.type === 'user/message'
    && (event.data?.source?.kind === undefined || event.data.source.kind === 'user'))
  const hasAssistant = source.events.some((event) => event.type === 'assistant/message'
    || (event.type === 'assistant/chunk' && event.data?.chunk?.type === 'text-delta'))
  const hasReasoning = source.events.some((event) => event.type === 'assistant/chunk'
    && event.data?.chunk?.type === 'reasoning-delta')
  if (hasDirectUser) check('real direct-user events derive user rows', userRows.length > 0)
  if (hasAssistant) check('real assistant events derive assistant rows', assistantRows.length > 0)
  if (hasReasoning) check('real reasoning events derive separate reasoning rows', reasoningRows.length > 0)

  const lastContext = [...source.events].reverse().find((event) => event.type === 'request/context'
    && typeof event.data?.contextWindow === 'number')
  if (lastContext) check('real context window matches the latest request/context',
    state.metrics.contextWindow === lastContext.data.contextWindow)
}

const lastTurnStart = source.events.findLastIndex((event) => event.type === 'turn/start')
const lastTurnEnd = source.events.findLastIndex((event) => event.type === 'turn/end')
if (lastTurnStart < 0 || lastTurnEnd > lastTurnStart) {
  check('closed replay leaves no row streaming', state.rows.every((row) => !row.streaming))
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
