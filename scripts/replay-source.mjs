import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { REPLAY_FIXTURE_EVENTS, REPLAY_FIXTURE_ID } from './fixtures/replay-session.mjs'

const require = createRequire(import.meta.url)

export class ReplaySourceError extends Error {
  constructor(message, options) {
    super(message, options)
    this.name = 'ReplaySourceError'
  }
}

/**
 * Default to the deterministic fixture. A session id opts into diagnostic
 * replay of the user's SQLite store; argv wins over the environment.
 */
export function loadReplaySource(sessionArg = process.argv[2]) {
  const sessionId = sessionArg?.trim() || process.env.DSH_CC_REPLAY_SESSION?.trim()
  if (!sessionId) {
    return {
      mode: 'fixture',
      sessionId: REPLAY_FIXTURE_ID,
      label: 'bundled anonymized fixture',
      events: [...REPLAY_FIXTURE_EVENTS],
    }
  }

  const dbPath = process.env.DSH_CC_SESSION_ROOT ?? join(homedir(), '.dsh-cc', 'sessions.sqlite')
  const { DatabaseSync } = require('node:sqlite')
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
  } catch (error) {
    throw new ReplaySourceError(`cannot open replay database ${dbPath}`, { cause: error })
  }

  try {
    const exists = db.prepare('select id from sessions where id = ? limit 1').get(sessionId)
    if (!exists) throw new ReplaySourceError(`session ${sessionId} does not exist in ${dbPath}`)
    const rows = db
      .prepare('select type, seq, time, data from events where session_id = ? order by seq')
      .all(sessionId)
    if (rows.length === 0) throw new ReplaySourceError(`session ${sessionId} has no events in ${dbPath}`)

    const events = rows.map((row) => {
      try {
        return { type: row.type, seq: row.seq, time: row.time, data: JSON.parse(row.data) }
      } catch (error) {
        throw new ReplaySourceError(`session ${sessionId} contains invalid JSON at event seq ${row.seq}`, { cause: error })
      }
    })
    return { mode: 'database', sessionId, label: dbPath, events }
  } catch (error) {
    if (error instanceof ReplaySourceError) throw error
    throw new ReplaySourceError(
      `cannot read session ${sessionId} from ${dbPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  } finally {
    db.close()
  }
}

export function usageOf(event) {
  return event?.data?.chunk?.usage ?? event?.data?.usage
}

/** Sum the first usage observation for each durable turn/step key. */
export function deduplicatedUsage(events) {
  const unique = new Map()
  for (const event of events) {
    const usage = usageOf(event)
    if (!usage || typeof usage.outputTokens !== 'number') continue
    const turn = event.data?.turn
    const step = event.data?.step
    const key = typeof turn === 'number' && typeof step === 'number'
      ? `${turn}:${step}`
      : `seq:${String(event.seq)}`
    if (!unique.has(key)) unique.set(key, usage)
  }
  return {
    observations: events.filter((event) => usageOf(event) !== undefined),
    unique,
    inputTokens: [...unique.values()].reduce((sum, item) => sum + finiteToken(item.inputTokens), 0),
    outputTokens: [...unique.values()].reduce((sum, item) => sum + finiteToken(item.outputTokens), 0),
  }
}

function finiteToken(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}
