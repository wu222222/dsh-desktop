import { createInterface } from 'node:readline'
import type { Bridge, HostEvent, UiCommand } from '@dsh-cc/core'

/**
 * JSON-lines bridge over stdin/stdout. stdout is the protocol channel —
 * every diagnostic MUST go to stderr (boot.ts logs accordingly).
 */
export function createStdioBridge(): Bridge {
  const handlers: Array<(command: UiCommand) => void> = []
  const rl = createInterface({ input: process.stdin, terminal: false })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (trimmed === '') return
    try {
      const parsed = JSON.parse(trimmed) as UiCommand
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.type === 'string') {
        for (const handler of handlers) handler(parsed)
      }
    } catch {
      // Non-protocol line on stdin — ignore. (Future: interactive prompt
      // entry may share the stream with a framing prefix.)
    }
  })
  let closed = false
  return {
    emit(event: HostEvent) {
      if (closed) return
      process.stdout.write(JSON.stringify(event) + '\n')
    },
    onCommand(handler) {
      handlers.push(handler)
    },
    close() {
      if (closed) return
      closed = true
      rl.close()
    },
  }
}
