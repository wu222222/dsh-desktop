import {
  appendNoticeRow,
  applyTranscriptEvent,
  createTranscriptState,
  foldTranscriptEvents,
} from '@dsh-cc/core'
import type {
  ProviderDraftWire,
  ProviderListItemWire,
  QuestionWire,
  SessionListItemWire,
  SessionLockOwnerWire,
  TranscriptState,
} from '@dsh-cc/core'

export type ConnStatus = 'booting' | 'idle' | 'working' | 'locked' | 'error'
export type SessionSource = 'all' | 'desktop' | 'dsh-web'

export interface ActiveQuestion {
  key: string
  question: QuestionWire
  position: number
  total: number
  answered: number
}

export interface LockedSession {
  sessionId: string
  owner?: SessionLockOwnerWire
}

export interface SessionPreview {
  sessionId: string
  source: 'dsh-web'
  title?: string
  cwd?: string
}

/** Renderer store. Live Desktop state is retained while a read-only DSH Web
 * session is being previewed, so returning never reloads or mutates the Agent. */
class TranscriptStore {
  private liveState: TranscriptState = createTranscriptState()
  state: TranscriptState = this.liveState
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
  sidebarOpen = true
  preview: SessionPreview | null = null

  sessions: SessionListItemWire[] = []
  sessionsTotal = 0
  sessionsOffset = 0
  sessionsLimit = 20
  sessionsQuery = ''
  sessionsSource: SessionSource = 'all'
  sessionsLoading = false
  sessionsError = ''

  providerOpen = false
  providers: ProviderListItemWire[] = []
  providersLoading = false
  providersError = ''
  providerSaveMessage = ''

  private listeners = new Set<() => void>()
  private pending = false

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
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

  private changed(): void {
    this.version++
    this.notify()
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
        this.liveState = createTranscriptState()
        this.state = this.liveState
        this.preview = null
        this.status = 'idle'
        break
      case 'session/previewed': {
        const previewState = createTranscriptState()
        foldTranscriptEvents(previewState, Array.isArray(envelope.events) ? envelope.events : [])
        if (typeof envelope.title === 'string' && envelope.title !== '') previewState.title = envelope.title
        this.preview = {
          sessionId: envelope.sessionId ?? '',
          source: 'dsh-web',
          ...(typeof envelope.title === 'string' ? { title: envelope.title } : {}),
          ...(typeof envelope.cwd === 'string' ? { cwd: envelope.cwd } : {}),
        }
        this.state = previewState
        this.sidebarOpen = false
        break
      }
      case 'session/locked':
        this.locked = {
          sessionId: envelope.sessionId ?? '',
          ...(envelope.owner !== undefined ? { owner: envelope.owner } : {}),
        }
        this.status = 'locked'
        break
      case 'session/event':
        if (envelope.event) applyTranscriptEvent(this.liveState, envelope.event)
        if (this.preview === null) this.state = this.liveState
        this.status = this.liveState.working ? 'working' : 'idle'
        break
      case 'agent/status':
        if (envelope.status === 'running') this.status = 'working'
        else if (!this.liveState.working) this.status = 'idle'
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
        appendNoticeRow(this.liveState, [title, ...lines].filter(Boolean).join('\n'))
        if (this.preview === null) this.state = this.liveState
        break
      }
      case 'question/dismiss':
        this.activeQuestion = null
        break
      case 'command/result': {
        const mark = envelope.status === 'ok' ? '✓' : '✗'
        const detail = typeof envelope.detail === 'string' && envelope.detail !== '' ? `\n${envelope.detail}` : ''
        appendNoticeRow(this.preview === null ? this.liveState : this.state, `${mark} ${envelope.message ?? ''}${detail}`)
        break
      }
      case 'model/changed':
        if (typeof envelope.provider === 'string') this.liveState.metrics.provider = envelope.provider
        if (typeof envelope.model === 'string') this.liveState.metrics.model = envelope.model
        if (this.preview === null) this.state = this.liveState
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
      case 'providers/listed':
        this.providers = Array.isArray(envelope.items) ? envelope.items : []
        this.providersLoading = false
        this.providersError = ''
        break
      case 'providers/list-error':
        this.providersLoading = false
        this.providersError = envelope.message ?? 'provider query failed'
        break
      case 'provider/save-result':
        this.providerSaveMessage = envelope.message ?? ''
        if (envelope.status === 'error') this.providersError = envelope.message ?? 'provider save failed'
        break
      case 'error':
        this.fatalError = `[${envelope.where}] ${envelope.message}`
        this.status = 'error'
        break
      default:
        break
    }
    this.changed()
  }

  send = (text: string): void => window.dshcc.send(text)
  cancel = (): void => window.dshcc.cancel()
  answerQuestion = (selected: string[], custom?: string): void => window.dshcc.answerQuestion(selected, custom)
  abortQuestion = (): void => window.dshcc.abortQuestion()

  retryLock = (): void => {
    this.locked = null
    this.status = 'booting'
    window.dshcc.retryLock()
  }

  runCommand = (text: string): void => window.dshcc.runCommand(text, crypto.randomUUID())

  rejectLocalCommand = (message: string): void => {
    appendNoticeRow(this.state, `✗ ${message}`)
    this.changed()
  }

  openHelp = (): void => { this.helpOpen = true; this.changed() }
  closeHelp = (): void => { this.helpOpen = false; this.changed() }

  toggleSidebar = (): void => {
    this.sidebarOpen = !this.sidebarOpen
    if (this.sidebarOpen) this.requestSessions(0, this.sessionsQuery, this.sessionsSource)
    this.changed()
  }

  requestSessions = (offset: number, query: string, source: SessionSource = this.sessionsSource): void => {
    this.sessionsLoading = true
    this.sessionsError = ''
    this.sessionsQuery = query
    this.sessionsSource = source
    window.dshcc.listSessions(crypto.randomUUID(), offset, this.sessionsLimit, query, source)
    this.changed()
  }

  openSession = (session: SessionListItemWire): void => {
    if (session.source === 'dsh-web') {
      window.dshcc.previewSession(crypto.randomUUID(), session.sessionId)
      return
    }
    if (session.sessionId === this.sessionId) {
      this.restoreLiveSession()
      this.sidebarOpen = false
      return
    }
    this.runCommand(`/resume ${session.sessionId}`)
  }

  restoreLiveSession = (): void => {
    this.preview = null
    this.state = this.liveState
    this.changed()
  }

  toggleProviders = (): void => {
    this.providerOpen = !this.providerOpen
    this.providerSaveMessage = ''
    if (this.providerOpen) this.requestProviders()
    this.changed()
  }

  requestProviders = (): void => {
    this.providersLoading = true
    this.providersError = ''
    window.dshcc.listProviders(crypto.randomUUID())
    this.changed()
  }

  addProvider = (draft: ProviderDraftWire): void => {
    this.providerSaveMessage = ''
    this.providersError = ''
    window.dshcc.addProvider(crypto.randomUUID(), draft)
  }

  selectModel = (provider: string, model: string): void => {
    window.dshcc.selectModel(crypto.randomUUID(), provider, model)
    this.providerOpen = false
    this.changed()
  }
}

export const store = new TranscriptStore()
window.dshcc.onEvent(store.handleEnvelope)
