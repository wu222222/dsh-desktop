import { createTranscriptState, applyTranscriptEvent } from '@dsh-cc/core'
import type { TranscriptState } from '@dsh-cc/core'

export type ConnStatus = 'booting' | 'idle' | 'working' | 'error'

/**
 * Renderer-side store: folds host envelopes into the core transcript
 * view-model and exposes a version counter for `useSyncExternalStore`.
 *
 * Mirrors dsh-cc-tui's reactive contract (external store + version counter),
 * including the ~16 ms trailing-edge notification throttle — LLM chunks can
 * arrive at 100–300 events/s and waking React per event would commit the
 * whole tree per token. State mutation stays synchronous; only the wake-up
 * is coalesced.
 */
class TranscriptStore {
  state: TranscriptState = createTranscriptState()
  version = 0
  status: ConnStatus = 'booting'
  sessionId = ''
  resumed = false
  cwd = ''
  host = { pid: 0, nodeVersion: '', electron: false, sessionsRoot: '', dshHome: '' }
  fatalError = ''

  private listeners = new Set<() => void>()
  private pending = false

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  getVersion = (): number => this.version

  private notify(): void {
    if (this.pending) return
    this.pending = true
    setTimeout(() => {
      this.pending = false
      for (const listener of this.listeners) listener()
    }, 16)
  }

  handleEnvelope = (envelope: any): void => {
    if (envelope === null || typeof envelope !== 'object') return
    switch (envelope.type) {
      case 'hello':
        this.host = {
          pid: envelope.pid ?? 0,
          nodeVersion: envelope.nodeVersion ?? '',
          electron: Boolean(envelope.electron),
          sessionsRoot: envelope.sessionsRoot ?? '',
          dshHome: envelope.dshHome ?? '',
        }
        this.status = 'idle'
        break
      case 'session/attached':
        this.sessionId = envelope.sessionId ?? ''
        this.resumed = Boolean(envelope.resumed)
        this.cwd = envelope.cwd ?? ''
        break
      case 'session/event':
        if (envelope.event) applyTranscriptEvent(this.state, envelope.event)
        this.status = this.state.working ? 'working' : 'idle'
        break
      case 'agent/status':
        if (envelope.status === 'running') this.status = 'working'
        else if (!this.state.working) this.status = 'idle'
        break
      case 'error':
        this.fatalError = `[${envelope.where}] ${envelope.message}`
        this.status = 'error'
        break
      default:
        break
    }
    this.version++
    this.notify()
  }

  send = (text: string): void => {
    window.dshcc.send(text)
  }

  cancel = (): void => {
    window.dshcc.cancel()
  }
}

export const store = new TranscriptStore()
window.dshcc.onEvent(store.handleEnvelope)
