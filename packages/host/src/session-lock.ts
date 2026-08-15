/**
 * Desktop-only session locks.
 *
 * Scope (deliberate):
 *  - Protects MULTIPLE dsh-cc-desktop host processes from attaching two
 *    agents to the same session and interleaving event appends. The official
 *    SQLite schema is never touched; state lives under this Desktop's own
 *    `$DSH_HOME/session-locks/`.
 *  - One lock per session id; independent sessions never contend.
 *  - Directory-based claim (`mkdir` is atomic on the local filesystem), with
 *    owner metadata + timestamp in `owner.json` and periodic lease renewal.
 *  - A crashed instance simply stops renewing: after `leaseMs` the stale lock
 *    is reclaimed by the next opener. No manual cleanup needed.
 *
 * A lock is NOT a SQLite concurrency claim — SQLite already handles
 * transactions. It is an agent-attachment claim: two live agent loops writing
 * the same session would semantically interleave (tools, turns, reasoning).
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

export interface SessionLockOwner {
  v: 1
  sessionId: string
  instanceId: string
  pid: number
  hostname: string
  acquiredAt: number
  lastRenewAt: number
  expiresAt: number
}

export interface SessionLockOptions {
  /** Desktop state root (already pinned to ~/.dsh-cc-desktop by boot). */
  dshHome: string
  /** Lease length in ms. Default 15s. */
  leaseMs?: number
  /** Renewal cadence in ms. Default leaseMs / 3. */
  renewIntervalMs?: number
  /** Injectable clock for tests. */
  now?: () => number
  /** Called when a renewal discovers the lock was reclaimed. */
  onLost?: (sessionId: string) => void
}

export type AcquireLockResult =
  | { ok: true; handle: SessionLockHandle; owner: SessionLockOwner }
  | { ok: false; reason: 'locked'; owner?: SessionLockOwner }
  | { ok: false; reason: 'error'; message: string }

export class SessionLockHandle {
  private released = false
  private timer: NodeJS.Timeout | undefined

  constructor(
    readonly sessionId: string,
    readonly instanceId: string,
    readonly lockDir: string,
    readonly ownerPath: string,
    private readonly acquiredAt: number,
    private readonly leaseMs: number,
    private readonly renewIntervalMs: number,
    private readonly now: () => number,
    private readonly onLost?: (sessionId: string) => void,
  ) {
    this.timer = setInterval(() => this.renew(), renewIntervalMs)
    this.timer.unref?.()
  }

  /** Refresh the lease. No-op after release. */
  renew(): void {
    if (this.released) return
    // Detect a reclaimed lock before refreshing: if the directory vanished
    // or someone else owns it, stop and notify the host.
    const current = readOwner(this.ownerPath)
    if (current !== undefined && current.instanceId !== this.instanceId) {
      this.stop()
      this.onLost?.(this.sessionId)
      return
    }
    const owner: SessionLockOwner = {
      v: 1,
      sessionId: this.sessionId,
      instanceId: this.instanceId,
      pid: process.pid,
      hostname: hostname(),
      acquiredAt: this.acquiredAt,
      lastRenewAt: this.now(),
      expiresAt: this.now() + this.leaseMs,
    }
    try {
      writeOwner(this.ownerPath, owner)
    } catch {
      // The directory is the claim; metadata failure only degrades the
      // diagnostics and may shorten recovery to the dir mtime fallback.
    }
  }

  /** Stop renewing without deleting the lock (used by tests to simulate a
   * crashed process whose OS-level file lock survived but heartbeat died). */
  stopRenewing(): void {
    this.stop()
  }

  /** Release the lock; idempotent and ownership-checked. */
  release(): void {
    if (this.released) return
    this.stop()
    this.released = true
    const current = readOwner(this.ownerPath)
    // Only delete when the metadata is ours or already gone. Never delete a
    // directory that a racing reclaimer handed to another instance.
    if (current === undefined || current.instanceId === this.instanceId) {
      try {
        rmSync(this.lockDir, { recursive: true, force: true })
      } catch {
        // Best effort: expiry reclaims it anyway.
      }
    }
  }

  private stop(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }
}

export class SessionLockManager {
  readonly root: string
  readonly leaseMs: number
  readonly renewIntervalMs: number
  readonly now: () => number
  readonly onLost?: (sessionId: string) => void

  constructor(options: SessionLockOptions) {
    this.root = join(options.dshHome, 'session-locks')
    this.leaseMs = options.leaseMs ?? 15_000
    this.renewIntervalMs = options.renewIntervalMs ?? Math.max(1_000, Math.floor(this.leaseMs / 3))
    this.now = options.now ?? Date.now
    this.onLost = options.onLost
  }

  /** Atomically claim the session lock (mkdir), reaping stale leases first. */
  acquire(sessionId: string): AcquireLockResult {
    mkdirSync(this.root, { recursive: true })
    const key = createHash('sha256').update(sessionId).digest('hex').slice(0, 32)
    const lockDir = join(this.root, `${key}.lock`)
    const ownerPath = join(lockDir, 'owner.json')

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        mkdirSync(lockDir)
        let owner: SessionLockOwner
        try {
          owner = this.writeInitialOwner(sessionId, ownerPath)
        } catch (error) {
          // Never leave a metadata-less directory behind: expiry would
          // recover it, but only after a full lease — clean it now.
          try {
            rmSync(lockDir, { recursive: true, force: true })
          } catch {
            // Best effort.
          }
          throw error
        }
        const handle = new SessionLockHandle(
          sessionId,
          owner.instanceId,
          lockDir,
          ownerPath,
          owner.acquiredAt,
          this.leaseMs,
          this.renewIntervalMs,
          this.now,
          this.onLost,
        )
        return { ok: true, handle, owner }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EEXIST') {
          return { ok: false, reason: 'error', message: error instanceof Error ? error.message : String(error) }
        }
        const existing = readOwner(ownerPath)
        if (existing !== undefined && existing.expiresAt > this.now()) {
          return { ok: false, reason: 'locked', owner: existing }
        }
        // No owner metadata (write crashed mid-claim) or lease expired.
        // Fall back to the directory mtime for the no-metadata case, then
        // reap and retry exactly once.
        if (existing === undefined) {
          try {
            const age = this.now() - statSync(lockDir).mtimeMs
            if (age < this.leaseMs) {
              return { ok: false, reason: 'locked' }
            }
          } catch {
            // Directory vanished between mkdir EEXIST and stat: retry.
          }
        }
        try {
          rmSync(lockDir, { recursive: true, force: true })
        } catch {
          // A competing reclaimer won the race — retry will read it.
        }
      }
    }
    return { ok: false, reason: 'error', message: `could not claim session lock for "${sessionId}"` }
  }

  private writeInitialOwner(sessionId: string, ownerPath: string): SessionLockOwner {
    const instanceId = randomUUID()
    const now = this.now()
    const owner: SessionLockOwner = {
      v: 1,
      sessionId,
      instanceId,
      pid: process.pid,
      hostname: hostname(),
      acquiredAt: now,
      lastRenewAt: now,
      expiresAt: now + this.leaseMs,
    }
    writeOwner(ownerPath, owner)
    return owner
  }
}

function readOwner(ownerPath: string): SessionLockOwner | undefined {
  try {
    const parsed = JSON.parse(readFileSync(ownerPath, 'utf8')) as Partial<SessionLockOwner> | null
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      parsed.v !== 1 ||
      typeof parsed.instanceId !== 'string' ||
      typeof parsed.expiresAt !== 'number'
    ) {
      return undefined
    }
    return parsed as SessionLockOwner
  } catch {
    return undefined
  }
}

function writeOwner(ownerPath: string, owner: SessionLockOwner): void {
  writeFileSync(ownerPath, JSON.stringify(owner))
}
