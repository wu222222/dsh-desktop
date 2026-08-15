/**
 * Electron utilityProcess entry. The main process forks this module; the
 * DSH cordis tree runs HERE, isolated from the window — a leaking agent
 * tree (dsh-cc-tui OOM'd twice in long sessions) must never take the UI
 * down with it.
 *
 * Transport: process.parentPort (MessagePort to main). stdout/stderr stay
 * free for boot diagnostics — main tees them to its console.
 *
 * Env pins MUST precede the dynamic imports below: dsh-app-boot reads the
 * environment on import.
 */

process.env.NODE_ENV ??= 'production'

import type { HostEvent } from '@dsh-cc/core'

/** AggregateError-aware flattener (cordis loader failures wrap per-entry
 * causes in `.errors` behind a wrapper error). */
function flattenError(error: unknown, depth = 0): string {
  if (error === null || error === undefined) return String(error)
  const message = error instanceof Error ? error.message : String(error)
  let out = message
  if (depth >= 5) return out
  const inner = (error as { errors?: unknown[] } | null)?.errors
  if (Array.isArray(inner)) {
    for (const e of inner) out += '\n  ↳ ' + flattenError(e, depth + 1).replace(/\n/g, '\n    ')
  }
  const cause = (error as { cause?: unknown } | null)?.cause
  if (cause !== undefined) out += '\n  cause: ' + flattenError(cause, depth + 1).replace(/\n/g, '\n  ')
  return out
}

function emitRaw(event: HostEvent): void {
  const parentPort = (process as unknown as { parentPort?: { postMessage(value: unknown): void } }).parentPort
  try {
    parentPort?.postMessage(event)
  } catch {
    // transport gone — fall through to stderr
  }
  process.stderr.write(`[host] ${event.type}: ${JSON.stringify(event).slice(0, 400)}\n`)
}

process.on('unhandledRejection', (error) => {
  emitRaw({
    v: 1,
    type: 'error',
    where: 'unhandledRejection',
    message: error instanceof Error ? (error.stack ?? error.message) : String(error),
  })
})

const { createPortBridge } = await import('./bridge-port.js')
const { setBridge } = await import('./bridge-slot.js')
const { bootDesktopHost, appendBootError } = await import('./boot.js')

const bridge = createPortBridge()
setBridge(bridge)

try {
  const host = await bootDesktopHost({
    log: (line) => process.stderr.write(`[boot] ${line}\n`),
  })
  bridge.emit({
    v: 1,
    type: 'hello',
    host: 'cc-desktop-host',
    pid: process.pid,
    nodeVersion: process.version,
    electron: true,
    dshHome: host.dshHome,
    sessionsRoot: host.sessionsRoot,
  })
} catch (error) {
  appendBootError(process.env.DSH_HOME ?? '', error)
  bridge.emit({
    v: 1,
    type: 'error',
    where: 'boot',
    message: flattenError(error),
  })
  // Give the main process a beat to receive the error envelope, then let
  // Electron observe the exit code.
  setTimeout(() => process.exit(1), 500)
}

// Keep the worker alive; the cordis tree owns the work.
await new Promise(() => {})
