import type { Bridge, HostEvent, UiCommand } from '@dsh-cc/core'

/** Shape of the Electron-injected port inside a utilityProcess. */
interface ParentPort {
  postMessage(value: unknown): void
  on(event: 'message', listener: (e: { data: unknown }) => void): unknown
}

/**
 * MessagePort bridge for the Electron utilityProcess worker. The main
 * process forks `worker.ts` through `utilityProcess.fork` and talks to
 * `process.parentPort`; stdout/stderr stay free for boot diagnostics
 * (the main process tees them to its console).
 */
export function createPortBridge(): Bridge {
  const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
  if (parentPort === undefined) {
    throw new Error(
      'cc-desktop-host: process.parentPort is missing — the worker entry must run as an Electron utilityProcess (use headless.ts for plain Node)',
    )
  }
  const handlers: Array<(command: UiCommand) => void> = []
  parentPort.on('message', (e) => {
    const parsed = e.data as UiCommand | undefined
    if (parsed !== null && typeof parsed === 'object' && typeof parsed.type === 'string') {
      for (const handler of handlers) handler(parsed)
    }
  })
  return {
    emit(event: HostEvent) {
      parentPort.postMessage(event)
    },
    onCommand(handler) {
      handlers.push(handler)
    },
    close() {
      // parentPort lifetime is owned by Electron; nothing to release.
    },
  }
}
