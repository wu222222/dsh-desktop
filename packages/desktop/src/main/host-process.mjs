/**
 * Agent Host supervisor — fork the cordis tree into an Electron
 * utilityProcess and own its lifecycle (readiness, unexpected exit).
 *
 * Design parity with the competitor's host-supervisor: bounded readiness,
 * escalation on shutdown, loud diagnostics. Difference: our host runs
 * IN-PROCESS inside the utility worker (no `dsh web` child, no loopback
 * port) — the attack surface is one MessagePort, not an HTTP listener.
 */
import { utilityProcess } from 'electron'
import { createRequire } from 'node:module'

const require2 = createRequire(import.meta.url)

/** Resolve the built worker entry; fail with actionable guidance. */
export function resolveWorkerEntry() {
  try {
    return require2.resolve('@dsh-cc/host/worker')
  } catch (error) {
    throw new Error(
      '@dsh-cc/host build missing — run `npm run build` at the repo root first. ' +
        `(${error instanceof Error ? error.message : String(error)})`,
    )
  }
}

/**
 * Fork the host. Events are forwarded to `onEvent`; stdout/stderr are teed
 * to the main console. Returns control handles.
 */
export function startHost({ onEvent, onExit }) {
  const child = utilityProcess.fork(resolveWorkerEntry(), [], {
    serviceName: 'dsh-cc-host',
    stdio: 'pipe',
    // The dsh-base bundle expects --expose-internals (its HMR service
    // requires it; the desktop patch disables HMR, but keep the flag so the
    // tree matches the official runtime shape).
    execArgv: ['--expose-internals'],
  })

  let ready = false

  child.stdout.on('data', (chunk) => {
    process.stdout.write(`[host] ${chunk}`)
  })
  child.stderr.on('data', (chunk) => {
    process.stderr.write(`[host:err] ${chunk}`)
  })

  child.on('message', (event) => {
    if (event && typeof event === 'object' && event.type === 'hello') ready = true
    onEvent(event)
  })

  child.on('exit', (code) => {
    if (!ready) {
      onEvent({
        v: 1,
        type: 'error',
        where: 'host-exit',
        message: `agent host exited before readiness (code ${code})`,
      })
    }
    onExit(code)
  })

  return {
    send(command) {
      try {
        child.postMessage(command)
      } catch (error) {
        onEvent({
          v: 1,
          type: 'error',
          where: 'host-send',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    },
    shutdown() {
      try {
        child.postMessage({ v: 1, type: 'shutdown' })
      } catch {
        // already gone
      }
      // Escalation: if the tree does not dispose promptly, Electron kills
      // the utility process on app quit anyway (bounded by before-quit).
      setTimeout(() => {
        try {
          child.kill()
        } catch {
          // already gone
        }
      }, 3_000).unref()
    },
  }
}
