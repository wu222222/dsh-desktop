import { createTranscriptState, applyTranscriptEvent, appendNoticeRow } from '@dsh-cc/core'
import type { TranscriptState, QuestionWire, SessionLockOwnerWire, SessionListItemWire } from '@dsh-cc/core'

export type ConnStatus = 'booting' | 'idle' | 'working' | 'locked' | 'error'

/** The question the renderer should display now, or null when idle. */
export interface ActiveQuestion {
  key: string
  question: QuestionWire
  position: number
  total: number
  answered: number
}

/** A session owned by another live Desktop instance. */
export interface LockedSession {
  sessionId: string
  owner?: SessionLockOwnerWire
}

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
  activeQuestion: ActiveQuestion | null = null
  locked: LockedSession | null = null
  helpOpen = false
  sidebarOpen = false
  sessions: SessionListItemWire[] = []
  sessionsTotal = 0
  sessionsOffset = 0
  sessionsLimit = 20
  sessionsQuery = ''
  sessionsLoading = false
  sessionsError = ''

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
        this.locked = null
        this.state = createTranscriptState()
        this.status = 'idle'
        break
      case 'session/locked':
        this.locked = {
          sessionId: envelope.sessionId ?? '',
          ...(envelope.owner !== undefined ? { owner: envelope.owner } : {}),
        }
        this.status = 'locked'
        break
      case 'session/event':
        if (envelope.event) applyTranscriptEvent(this.state, envelope.event)
        this.status = this.state.working ? 'working' : 'idle'
        break
      case 'agent/status':
        if (envelope.status === 'running') this.status = 'working'
        else if (!this.state.working) this.status = 'idle'
        break
      case 'question/ask':
        this.activeQuestion = {
          key: envelope.key ?? '',
          question: envelope.question,
          position: envelope.position ?? 1,
          total: envelope.total ?? 1,
          answered: envelope.answered ?? 0,
        }
        break
      case 'question/summary': {
        const title = typeof envelope.title === 'string' ? envelope.title : ''
        const lines = Array.isArray(envelope.lines)
          ? envelope.lines.filter((line: unknown): line is string => typeof line === 'string')
          : []
        const text = [title, ...lines].filter((line) => line !== '').join('\n')
        appendNoticeRow(this.state, text)
        break
      }
      case 'question/dismiss':
        this.activeQuestion = null
        break
      case 'command/result': {
        const mark = envelope.status === 'ok' ? '✓' : '✗'
        const detail = typeof envelope.detail === 'string' && envelope.detail !== '' ? `\n${envelope.detail}` : ''
        appendNoticeRow(this.state, `${mark} ${envelope.message ?? ''}${detail}`)
        break
      }
      case 'model/changed':
        if (typeof envelope.provider === 'string') this.state.metrics.provider = envelope.provider
        if (typeof envelope.model === 'string') this.state.metrics.model = envelope.model
        break
      case 'sessions/listed':
        this.sessions = Array.isArray(envelope.items) ? envelope.items : []
        this.sessionsTotal = envelope.total ?? 0
        this.sessionsOffset = envelope.offset ?? 0
        this.sessionsLimit = envelope.limit ?? 20
        this.sessionsLoading = false
        this.sessionsError = ''
        break
      case 'sessions/list-error':
        this.sessionsLoading = false
        this.sessionsError = envelope.message ?? 'session history query failed'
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

  answerQuestion = (selected: string[], custom?: string): void => {
    window.dshcc.answerQuestion(selected, custom)
  }

  abortQuestion = (): void => {
    window.dshcc.abortQuestion()
  }

  retryLock = (): void => {
    this.locked = null
    this.status = 'booting'
    window.dshcc.retryLock()
  }

  runCommand = (text: string): void => {
    window.dshcc.runCommand(text, crypto.randomUUID())
  }

  /** Renderer-side parse failure (unknown command / wrong args). */
  rejectLocalCommand = (message: string): void => {
    appendNoticeRow(this.state, `✗ ${message}`)
    this.version++
    this.notify()
  }

  openHelp = (): void => {
    this.helpOpen = true
    this.version++
    this.notify()
  }

  closeHelp = (): void => {
    this.helpOpen = false
    this.version++
    this.notify()
  }

  toggleSidebar = (): void => {
    this.sidebarOpen = !this.sidebarOpen
    if (this.sidebarOpen) this.requestSessions(0, this.sessionsQuery)
    this.version++
    this.notify()
  }

  requestSessions = (offset: number, query: string): void => {
    this.sessionsLoading = true
    this.sessionsError = ''
    this.sessionsQuery = query
    this.version++
    this.notify()
    window.dshcc.listSessions(crypto.randomUUID(), offset, this.sessionsLimit, query)
  }

  /** Clicking a sidebar row reuses the atomic /resume command + lock flow. */
  openSession = (sessionId: string): void => {
    if (sessionId === this.sessionId) {
      this.sidebarOpen = false
      this.version++
      this.notify()
      return
    }
    this.runCommand(`/resume ${sessionId}`)
  }
}

export const store = new TranscriptStore()
window.dshcc.onEvent(store.handleEnvelope)
