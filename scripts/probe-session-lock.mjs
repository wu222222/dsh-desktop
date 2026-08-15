/**
 * Session-lock probe — verifies the Desktop-only per-session lock:
 *
 *   node scripts/probe-session-lock.mjs
 *
 * Covers:
 *   1. same-session contention between two lock managers (and ownership info);
 *   2. normal release hand-over;
 *   3. different sessions locking in parallel;
 *   4. periodic lease renewal;
 *   5. REAL cross-process contention + release (spawned holder process);
 *   6. crash recovery (killed holder, lease expires, next opener reclaims).
 *
 * Uses a throwaway DSH_HOME; the official SQLite store is never touched.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SessionLockManager } from '../packages/host/lib/session-lock.js'

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const holder = join(here, 'scripts', 'session-lock-holder.mjs')
const dshHome = mkdtempSync(join(tmpdir(), 'dsh-lock-probe-'))

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForFile(file, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (!existsSync(file)) {
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${file}`)
    await sleep(25)
  }
}

async function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null) return child.exitCode
  return new Promise((resolve2, reject) => {
    const timer = setTimeout(() => reject(new Error('child did not exit')), timeoutMs)
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve2(code)
    })
  })
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

// 1+2+3: in-process contention, release, independent sessions.
const a = new SessionLockManager({ dshHome })
const b = new SessionLockManager({ dshHome })
const a1 = a.acquire('session-1')
const b1 = b.acquire('session-1')
check('second manager cannot acquire an occupied session', a1.ok && !b1.ok && b1.reason === 'locked')
check('locked result carries the owner identity', b1.reason === 'locked' && b1.owner?.instanceId === a1.owner.instanceId)

const b2 = b.acquire('session-2')
check('different sessions lock independently', b2.ok === true)
a1.handle.release()
const c = new SessionLockManager({ dshHome })
const c1 = c.acquire('session-1')
check('released session can be acquired by another manager', c1.ok === true)
c1.handle.release()
b2.handle.release()

// 4: renewal advances lastRenewAt/expiresAt.
const d = new SessionLockManager({ dshHome, leaseMs: 600, renewIntervalMs: 200 })
const d1 = d.acquire('renew-me')
const before = d1.owner
await sleep(300)
const renewed = readJson(join(dshHome, 'session-locks', `${hashKey('renew-me')}.lock`, 'owner.json'))
check('lease is renewed while held', renewed.lastRenewAt > before.lastRenewAt && renewed.expiresAt > before.expiresAt)
d1.handle.release()

// 5: real cross-process contention + normal release.
const readyCross = join(dshHome, 'ready-cross.json')
const cross = spawn(process.execPath, [holder, dshHome, 'cross-process', '2000', '1500', readyCross], { stdio: 'ignore' })
await waitForFile(readyCross, 8_000)
const crossOwner = readJson(readyCross)
const e = new SessionLockManager({ dshHome })
const eBlocked = e.acquire('cross-process')
check('live child process blocks the parent process', !eBlocked.ok && eBlocked.owner?.pid === crossOwner.pid)
const eOther = e.acquire('cross-other')
check('parent can lock a different session while child holds one', eOther.ok === true)
eOther.handle.release()
const crossExit = await waitForExit(cross, 8_000)
check('holder child exits cleanly', crossExit === 0)
const eAfter = e.acquire('cross-process')
check('lock is available after the holder releases', eAfter.ok === true)
eAfter.handle.release()

// 6: crash recovery — kill the holder, wait past the lease, reclaim.
const readyCrash = join(dshHome, 'ready-crash.json')
const crash = spawn(process.execPath, [holder, dshHome, 'crash-me', '400', '30000', readyCrash], { stdio: 'ignore' })
await waitForFile(readyCrash, 8_000)
crash.kill()
await waitForExit(crash, 8_000)
const f = new SessionLockManager({ dshHome })
const fBlocked = f.acquire('crash-me')
check('crashed lease is not silently stolen before expiry', !fBlocked.ok && fBlocked.reason === 'locked')
await sleep(600)
const fReclaimed = f.acquire('crash-me')
check('expired lock from crashed process is reclaimed automatically', fReclaimed.ok === true)
fReclaimed.handle.release()

rmSync(dshHome, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'SESSION LOCK PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)

function hashKey(sessionId) {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 32)
}
