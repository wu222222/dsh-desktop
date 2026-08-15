/**
 * Session-lock holder child process for cross-process tests.
 *
 *   node scripts/session-lock-holder.mjs <dshHome> <sessionId> <leaseMs> <holdMs> <readyFile>
 *
 * Acquires the lock, writes the owner JSON into <readyFile> as a readiness
 * signal, holds for <holdMs>, releases, and exits 0. Exit 1 = acquire failed.
 * The parent may also kill this process to simulate a crash.
 */
import { writeFileSync } from 'node:fs'
import { SessionLockManager } from '../packages/host/lib/session-lock.js'

const [dshHome, sessionId, leaseMs, holdMs, readyFile] = process.argv.slice(2)
if (!dshHome || !sessionId || !leaseMs || !holdMs || !readyFile) {
  console.error('usage: session-lock-holder.mjs <dshHome> <sessionId> <leaseMs> <holdMs> <readyFile>')
  process.exit(2)
}

const locks = new SessionLockManager({ dshHome, leaseMs: Number(leaseMs) })
const acquired = locks.acquire(sessionId)
if (!acquired.ok) {
  writeFileSync(readyFile, JSON.stringify({ error: acquired.reason }))
  process.exit(1)
}

writeFileSync(readyFile, JSON.stringify(acquired.owner))
setTimeout(() => {
  acquired.handle.release()
  process.exit(0)
}, Number(holdMs))
