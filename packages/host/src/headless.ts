/**
 * M0 nail — boot the DSH cordis tree HEADLESS (no TTY) and run one turn.
 *
 * Usage (from the repo root):
 *   npm run build
 *   node --import tsx/esm packages/host/src/headless.ts "你好，介绍一下你自己"
 *   node --import tsx/esm packages/host/src/headless.ts --resume <sessionId> "继续"
 *   node --import tsx/esm packages/host/src/headless.ts --json "hi"   # bridge envelopes on stdout
 *   DSH_CC_DESKTOP_JSONL=1 node …                                     # sqlite ABI escape hatch
 *
 * Requires DEEPSEEK_API_KEY in the environment or a .env file (cwd or repo
 * root) — read exactly like dsh-cc-tui's scripts/run.ts. Without a key this
 * nail exits with code 2 and guidance; it never prompts for one.
 *
 * Exit codes: 0 turn completed · 1 boot/agent/turn error · 2 missing key ·
 * 3 timeout.
 */

// ── env pins MUST precede any dsh-app-boot import (it reads env on import);
// boot.ts is therefore pulled in dynamically at the bottom of this file. ──
process.env.NODE_ENV ??= 'production'
if (process.env.DSH_HOME === undefined || process.env.DSH_HOME === '') {
  const { homedir } = await import('node:os')
  const { resolve } = await import('node:path')
  process.env.DSH_HOME = resolve(homedir(), '.dsh-cc-desktop')
}

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Bridge, HostEvent, SessionEventWire, UiCommand } from '@dsh-cc/core'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..', '..')

// --- .env bootstrap (run.ts parity: workspace .env, ambient env wins) ------
if (process.env.DEEPSEEK_API_KEY === undefined || process.env.DEEPSEEK_API_KEY === '') {
  for (const candidate of [resolve(process.cwd(), '.env'), resolve(repoRoot, '.env')]) {
    try {
      const text = readFileSync(candidate, 'utf8')
      for (const line of text.split('\n')) {
        const match = /^DEEPSEEK_API_KEY=(.*)$/.exec(line.trim())
        if (match) {
          process.env.DEEPSEEK_API_KEY = match[1].trim()
          break
        }
      }
      if (process.env.DEEPSEEK_API_KEY) break
    } catch {
      // try next candidate
    }
  }
}

// --- arg parsing -------------------------------------------------------------
const argv = process.argv.slice(2)
let jsonMode = false
let resumeId: string | undefined
let timeoutMs = 180_000
const promptParts: string[] = []
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === '--json') jsonMode = true
  else if (arg === '--resume') resumeId = argv[++i]
  else if (arg === '--timeout') timeoutMs = Number(argv[++i]) * 1000
  else promptParts.push(arg)
}
const prompt = promptParts.join(' ').trim()

const err = (line: string): void => {
  process.stderr.write(line + '\n')
}

/** AggregateError-aware flattener — cordis loader failures wrap per-entry
 * causes in `.errors` behind a wrapper error; recurse through `.errors`
 * and `.cause` or debugging is blind. */
function flattenError(error: unknown, depth = 0): string {
  if (error === null || error === undefined) return String(error)
  const message = error instanceof Error ? error.message : String(error)
  let out = message
  if (error instanceof Error && error.stack !== undefined && depth === 0) {
    const frames = error.stack.split('\n').slice(1, 4).join('\n')
    if (frames !== '') out += '\n' + frames
  }
  if (depth >= 5) return out
  const inner = (error as { errors?: unknown[] } | null)?.errors
  if (Array.isArray(inner)) {
    for (const e of inner) out += '\n  ↳ ' + flattenError(e, depth + 1).replace(/\n/g, '\n    ')
  }
  const cause = (error as { cause?: unknown } | null)?.cause
  if (cause !== undefined) out += '\n  cause: ' + flattenError(cause, depth + 1).replace(/\n/g, '\n  ')
  return out
}

if (process.env.DEEPSEEK_API_KEY === undefined || process.env.DEEPSEEK_API_KEY === '') {
  err('cc-desktop headless: DEEPSEEK_API_KEY is not set.')
  err('  setx DEEPSEEK_API_KEY sk-…   (or export it, or put DEEPSEEK_API_KEY=… in .env)')
  err('  The key is read from your environment only — this tool never asks for it.')
  process.exit(2)
}
if (prompt === '' && !jsonMode) {
  err('usage: headless.ts [--json] [--resume <sessionId>] [--timeout <s>] "<prompt>"')
  process.exit(2)
}
if (resumeId !== undefined) process.env.DSH_CC_RESUME_SESSION = resumeId

// --- human-readable event rendering -----------------------------------------
function extractText(data: unknown): string {
  if (data === null || data === undefined) return ''
  if (typeof data === 'string') return data
  if (typeof data !== 'object') return ''
  const d = data as Record<string, unknown>
  for (const key of ['delta', 'text']) {
    if (typeof d[key] === 'string') return d[key] as string
  }
  const content = d.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (block === null || typeof block !== 'object') return ''
        const b = block as { type?: unknown; text?: unknown }
        if (typeof b.text !== 'string') return ''
        // reasoning/tool blocks carry .text too — the transcript shows text blocks only
        if (b.type !== undefined && b.type !== 'text') return ''
        return b.text
      })
      .join('')
  }
  return ''
}

function truncate(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max) + '…' : flat
}

let assistantStreamed = false
let turnEnded = false
let sawError = false
let turnError: string | undefined

function renderSessionEvent(event: SessionEventWire): void {
  const data = (event as { data?: unknown }).data
  switch (event.type) {
    case 'turn/start':
      assistantStreamed = false
      err('── turn ────────────────────────────────────────')
      break
    case 'assistant/chunk': {
      // Wire shape: { turn, step, chunk: { type: 'text-delta' | 'reasoning-delta'
      // | 'block-start' | … , text? } }. M0 renders visible text only — reasoning
      // stays in the session store (the react-dom port styles it properly, M2).
      const chunk = ((data ?? {}) as Record<string, unknown>).chunk as
        | { type?: unknown; text?: unknown }
        | undefined
      if (
        chunk !== null &&
        chunk !== undefined &&
        chunk.type === 'text-delta' &&
        typeof chunk.text === 'string' &&
        chunk.text !== ''
      ) {
        assistantStreamed = true
        process.stdout.write(chunk.text)
      }
      break
    }
    case 'assistant/message': {
      // Wire shape: { turn, step, message: { role, content: [...blocks] } }
      const message = ((data ?? {}) as Record<string, unknown>).message ?? data
      if (!assistantStreamed) {
        const text = extractText(message)
        if (text !== '') process.stdout.write(text)
      }
      process.stdout.write('\n')
      break
    }
    case 'tool/call': {
      const d = (data ?? {}) as Record<string, unknown>
      err(`  ⚙ tool ${String(d.name ?? '?')} ${truncate(String(d.argsText ?? d.args ?? ''), 80)}`)
      break
    }
    case 'tool/result': {
      const d = (data ?? {}) as Record<string, unknown>
      const status = d.errorText !== undefined && d.errorText !== '' ? '✗' : '✓'
      err(`  ${status} tool ${String(d.name ?? '?')} done`)
      break
    }
    case 'turn/end': {
      turnEnded = true
      // A turn can end "normally" while still carrying an error reason
      // (bad key, adapter failure, rate limit). Surface it on stderr and
      // turn the exit code into 1 — a probe that hides the 401 is useless.
      const reason = ((data ?? {}) as Record<string, unknown>).reason as
        | { kind?: string; error?: { message?: string; code?: string; status?: number } }
        | undefined
      if (reason !== null && reason !== undefined && reason.kind === 'error') {
        const failure = reason.error ?? {}
        turnError = failure.message ?? 'turn ended with an error'
        const bits = [failure.code, failure.status].filter((b) => b !== undefined && b !== '')
        err(`[turn:error]${bits.length > 0 ? ` (${bits.join(' ')})` : ''} ${turnError}`)
      }
      err('── turn end ────────────────────────────────────')
      break
    }
    case 'request/header': {
      const d = (data ?? {}) as Record<string, unknown>
      const bits: string[] = []
      if (typeof d.model === 'string') bits.push(d.model)
      if (typeof d.reasoningEffort === 'string') bits.push(`effort=${d.reasoningEffort}`)
      if (bits.length > 0) err(`  ⌁ ${bits.join(' · ')}`)
      break
    }
    case 'user/message':
    case 'session/title':
    case 'todo/write':
    case 'activity/status':
    case 'request/context':
      break
    default:
      err(`  · ${event.type}`)
      break
  }
}

// --- bridge -------------------------------------------------------------------
const commandHandlers: Array<(command: UiCommand) => void> = []
const sendCommand = (command: UiCommand): void => {
  for (const handler of commandHandlers) handler(command)
}

const bridge: Bridge = {
  emit(event: HostEvent) {
    if (jsonMode) {
      process.stdout.write(JSON.stringify(event) + '\n')
      return
    }
    switch (event.type) {
      case 'hello':
        err(`[host] pid=${event.pid} node=${event.nodeVersion} dshHome=${event.dshHome}`)
        err(`[host] sessions: ${event.sessionsRoot}`)
        break
      case 'session/attached':
        err(`[host] session ${event.resumed ? 'resumed' : 'created'}: ${event.sessionId} (cwd ${event.cwd})`)
        break
      case 'session/event':
        renderSessionEvent(event.event)
        break
      case 'agent/status':
        err(`[status] ${event.status}`)
        break
      case 'error':
        sawError = true
        err(`[error:${event.where}] ${event.message}`)
        break
      default:
        break
    }
  },
  onCommand(handler) {
    commandHandlers.push(handler)
  },
  close() {},
}

// Capture crashes into the boot diagnostic before anything else.
const { appendBootError } = await import('./boot.js')
process.on('unhandledRejection', (error) => {
  appendBootError(process.env.DSH_HOME ?? '', error)
  err(`[fatal] unhandled rejection: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
})

// --- boot & drive ---------------------------------------------------------------
const { setBridge } = await import('./bridge-slot.js')
const { bootDesktopHost } = await import('./boot.js')

setBridge(bridge)

let exitTimer: NodeJS.Timeout | undefined
const finish = (code: number): void => {
  if (exitTimer !== undefined) clearTimeout(exitTimer)
  // Give the persistence backend a beat to flush the final events.
  setTimeout(() => process.exit(code), 1_500).unref()
}

try {
  const host = await bootDesktopHost({ log: jsonMode ? undefined : (line) => err(`[boot] ${line}`) })
  bridge.emit({
    v: 1,
    type: 'hello',
    host: 'cc-desktop-host',
    pid: process.pid,
    nodeVersion: process.version,
    electron: false,
    dshHome: host.dshHome,
    sessionsRoot: host.sessionsRoot,
  })

  // Watchdog: a hung turn must not hang the nail forever.
  const watchdog = setTimeout(() => {
    err(`[fatal] no turn/end within ${Math.round(timeoutMs / 1000)}s`)
    finish(3)
  }, timeoutMs)
  watchdog.unref()

  process.on('SIGINT', () => {
    err('\n[interrupted]')
    void host.dispose().finally(() => process.exit(130))
  })

  if (prompt !== '') {
    err(`[send] ${truncate(prompt, 200)}`)
    sendCommand({ v: 1, type: 'send', text: prompt })
  } else {
    err('[idle] json mode — feed {"v":1,"type":"send","text":"…"} lines on stdin')
  }

  // Poll the flags the renderer sets (events arrive synchronously on this
  // thread; a small interval keeps the loop honest).
  const poll = setInterval(() => {
    if (turnEnded) {
      clearInterval(poll)
      finish(turnError !== undefined ? 1 : 0)
    } else if (sawError && !turnEnded && prompt !== '') {
      // An error before any turn completed (bad key, adapter failure):
      // surface it and leave.
      clearInterval(poll)
      setTimeout(() => {
        if (!turnEnded) finish(1)
      }, 3_000).unref()
    }
  }, 250)
  poll.unref?.()

  // Keep the process alive; the cordis tree owns the work.
  await new Promise(() => {})
} catch (error) {
  appendBootError(process.env.DSH_HOME ?? '', error)
  err(`[fatal] boot failed: ${flattenError(error)}`)
  err(`[hint] see ${resolve(process.env.DSH_HOME ?? '', 'last-boot-diagnostic.txt')}`)
  process.exit(1)
}
