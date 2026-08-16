import {
  appendNoticeRow,
  applyToolPresentation,
  applyTranscriptEvent,
  createTranscriptState,
  foldTranscriptEvents,
} from '@dsh-cc/core'
import type {
  HarnessCommandWire,
  AgentPresetWire,
  ImageAttachmentWire,
  ImageDraftWire,
  JobWire,
  MessageFeedbackWire,
  PermissionPresetWire,
  ProviderDraftWire,
  ProviderListItemWire,
  PluginInventoryWire,
  QuestionWire,
  SessionListItemWire,
  SessionEventWire,
  WorkspaceWire,
  SessionLockOwnerWire,
  SkillWire,
  SubagentWire,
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

export interface AttachmentView {
  status: 'loading' | 'ready' | 'error'
  dataUrl?: string
  error?: string
}

/** Renderer store. Live Desktop state is retained while a read-only DSH Web
 * session is being previewed, so returning never reloads or mutates the Agent. */
class TranscriptStore {
  private liveState: TranscriptState = createTranscriptState()
  private liveEvents: SessionEventWire[] = []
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
  newSessionOpen = false
  sidebarOpen = true
  preview: SessionPreview | null = null
  harnessCommands: HarnessCommandWire[] = []
  permissionOptions: PermissionPresetWire[] = []
  attachments = new Map<string, AttachmentView>()
  jobs: JobWire[] = []
  subagents: SubagentWire[] = []
  subagentsError = ''
  skills: SkillWire[] = []
  skillsError = ''
  rawEvents: SessionEventWire[] = []
  trajectoryOpen = false
  messageFeedback = new Map<string, MessageFeedbackWire>()
  messageFeedbackError = ''

  sessions: SessionListItemWire[] = []
  sessionsTotal = 0
  sessionsOffset = 0
  sessionsLimit = 20
  sessionsQuery = ''
  sessionsSource: SessionSource = 'all'
  sessionsLoading = false
  sessionsError = ''
  workspaces: WorkspaceWire[] = []

  agentPresets: AgentPresetWire[] = []
  currentAgentPreset = ''
  agentPresetBlank = true
  agentPresetOpen = false
  agentPresetError = ''

  settingsOpen = false
  settingsTab: 'models' | 'plugins' = 'models'
  plugins: PluginInventoryWire[] = []
  pluginsLoading = false
  pluginsError = ''
  pluginMessage = ''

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
        this.harnessCommands = []
        this.permissionOptions = []
        this.jobs = []
        this.subagents = []
        this.subagentsError = ''
        this.skills = []
        this.skillsError = ''
        this.rawEvents = []
        this.liveEvents = []
        this.messageFeedback = new Map()
        this.messageFeedbackError = ''
        this.status = 'idle'
        window.setTimeout(() => this.requestSkills(), 0)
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
        this.rawEvents = Array.isArray(envelope.events) ? envelope.events : []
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
        if (envelope.event) this.liveEvents.push(envelope.event)
        if (envelope.event && this.preview === null) this.rawEvents = this.liveEvents
        if (this.preview === null) this.state = this.liveState
        this.status = this.liveState.working ? 'working' : 'idle'
        break
      case 'tool/presentation':
        if (envelope.sessionId === this.sessionId && typeof envelope.callId === 'string' && envelope.view) {
          applyToolPresentation(this.liveState, envelope.callId, envelope.for === 'result' ? 'result' : 'call', envelope.view)
          if (this.preview === null) this.state = this.liveState
        }
        break
      case 'jobs/listed':
        if (envelope.sessionId === this.sessionId) this.jobs = Array.isArray(envelope.items) ? envelope.items : []
        break
      case 'subagents/listed':
        if (envelope.sessionId === this.sessionId) {
          this.subagents = Array.isArray(envelope.items) ? envelope.items : []
          this.subagentsError = ''
        }
        break
      case 'subagents/list-error':
        if (envelope.sessionId === this.sessionId) this.subagentsError = envelope.message ?? '子 Agent 目录读取失败'
        break
      case 'skills/listed':
        if (envelope.sessionId === this.sessionId) {
          this.skills = Array.isArray(envelope.items) ? envelope.items : []
          this.skillsError = ''
        }
        break
      case 'skills/list-error':
        if (envelope.sessionId === this.sessionId) this.skillsError = envelope.message ?? 'Skill 候选读取失败'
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
        if (envelope.status === 'ok' && ['session/rename', 'session/archive', 'workspace/rename'].includes(envelope.command)) {
          window.setTimeout(() => this.requestSessions(0, this.sessionsQuery, this.sessionsSource), 30)
        }
        break
      }
      case 'model/changed':
        if (typeof envelope.provider === 'string') this.liveState.metrics.provider = envelope.provider
        if (typeof envelope.model === 'string') this.liveState.metrics.model = envelope.model
        if (this.preview === null) this.state = this.liveState
        break
      case 'sessions/listed':
        this.sessions = Array.isArray(envelope.items) ? envelope.items : []
        this.workspaces = Array.isArray(envelope.workspaces) ? envelope.workspaces : []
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
      case 'agent-presets/listed':
        if (envelope.sessionId === this.sessionId) {
          this.agentPresets = Array.isArray(envelope.items) ? envelope.items : []
          this.currentAgentPreset = envelope.current ?? ''
          this.agentPresetBlank = Boolean(envelope.blank)
          this.agentPresetError = ''
        }
        break
      case 'agent-presets/error':
        this.agentPresetError = envelope.message ?? 'Agent 模式读取失败'
        break
      case 'plugins/listed':
        this.plugins = Array.isArray(envelope.items) ? envelope.items : []
        this.pluginsLoading = false
        this.pluginsError = ''
        break
      case 'plugins/error':
        this.pluginsLoading = false
        this.pluginsError = envelope.message ?? '插件清单读取失败'
        break
      case 'plugins/mutation-result':
        this.pluginMessage = envelope.message ?? ''
        if (envelope.status === 'error') this.pluginsError = envelope.message ?? '插件操作失败'
        break
      case 'message-feedback/listed':
        if (envelope.sessionId === this.sessionId) {
          this.messageFeedback = new Map(
            (Array.isArray(envelope.items) ? envelope.items : []).map((item: MessageFeedbackWire) => [item.messageId, item]),
          )
          this.messageFeedbackError = ''
        }
        break
      case 'message-feedback/mutation-result':
        this.messageFeedbackError = envelope.status === 'error' ? (envelope.message ?? '评价操作失败') : ''
        if (envelope.status === 'error') appendNoticeRow(this.liveState, `✗ 消息评价失败：${this.messageFeedbackError}`)
        break
      case 'provider/save-result':
        this.providerSaveMessage = envelope.message ?? ''
        if (envelope.status === 'error') this.providersError = envelope.message ?? 'provider save failed'
        break
      case 'commands/listed':
        if (envelope.sessionId === this.sessionId) {
          this.harnessCommands = Array.isArray(envelope.items) ? envelope.items : []
        }
        break
      case 'permission/state':
        if (envelope.sessionId === this.sessionId) {
          this.permissionOptions = Array.isArray(envelope.options) ? envelope.options : []
          if (typeof envelope.current === 'string') this.liveState.permission.preset = envelope.current
          if (this.preview === null) this.state = this.liveState
        }
        break
      case 'attachment/data':
        if (typeof envelope.attachmentId === 'string' && typeof envelope.base64 === 'string' && typeof envelope.mediaType === 'string') {
          this.attachments.set(envelope.attachmentId, {
            status: 'ready',
            dataUrl: `data:${envelope.mediaType};base64,${envelope.base64}`,
          })
        }
        break
      case 'attachment/read-error':
        if (typeof envelope.attachmentId === 'string') {
          this.attachments.set(envelope.attachmentId, { status: 'error', error: envelope.message ?? '图片读取失败' })
        }
        break
      case 'send/rejected':
        appendNoticeRow(this.preview === null ? this.liveState : this.state, `✗ 图片消息未发送：${envelope.message ?? '未知错误'}`)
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

  send = (text: string, images?: ImageDraftWire[]): void => window.dshcc.send(text, images)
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

  openNewSessionDialog = (): void => {
    this.newSessionOpen = true
    this.settingsOpen = false
    this.agentPresetOpen = false
    this.changed()
  }
  closeNewSessionDialog = (): void => {
    this.newSessionOpen = false
    this.changed()
  }
  createNewSessionCurrentWorkspace = (): void => {
    this.newSessionOpen = false
    this.runCommand('/new')
  }
  createNewSessionWithWorkspace = (): void => {
    this.newSessionOpen = false
    void this.chooseWorkspace()
  }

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

  renameSession = (sessionId: string, title: string): void => {
    window.dshcc.renameSession(crypto.randomUUID(), sessionId, title)
  }

  archiveSession = (sessionId: string): void => {
    window.dshcc.archiveSession(crypto.randomUUID(), sessionId)
  }

  renameWorkspace = (workspaceId: string, title: string): void => {
    window.dshcc.renameWorkspace(crypto.randomUUID(), workspaceId, title)
  }

  restoreLiveSession = (): void => {
    this.preview = null
    this.state = this.liveState
    this.rawEvents = this.liveEvents
    this.changed()
  }

  toggleSettings = (tab: 'models' | 'plugins'): void => {
    if (this.settingsOpen && this.settingsTab === tab) {
      this.settingsOpen = false
      this.changed()
      return
    }
    this.settingsOpen = true
    this.settingsTab = tab
    this.agentPresetOpen = false
    this.providerSaveMessage = ''
    this.pluginMessage = ''
    if (tab === 'models') this.requestProviders()
    else this.requestPlugins()
    this.changed()
  }

  closeSettings = (): void => {
    if (!this.settingsOpen) return
    this.settingsOpen = false
    this.changed()
  }

  setSettingsTab = (tab: 'models' | 'plugins'): void => {
    if (this.settingsTab === tab) return
    this.settingsTab = tab
    if (tab === 'models') this.requestProviders()
    else this.requestPlugins()
    this.changed()
  }

  toggleProviders = (): void => this.toggleSettings('models')
  togglePlugins = (): void => this.toggleSettings('plugins')

  requestProviders = (): void => {
    this.providersLoading = true
    this.providersError = ''
    window.dshcc.listProviders(crypto.randomUUID())
    this.changed()
  }

  requestSkills = (): void => {
    if (this.sessionId === '' || this.preview !== null) return
    this.skillsError = ''
    window.dshcc.listSkills(crypto.randomUUID())
  }

  addProvider = (draft: ProviderDraftWire): void => {
    this.providerSaveMessage = ''
    this.providersError = ''
    window.dshcc.addProvider(crypto.randomUUID(), draft)
  }

  selectModel = (provider: string, model: string): void => {
    window.dshcc.selectModel(crypto.randomUUID(), provider, model)
    this.settingsOpen = false
    this.changed()
  }

  toggleAgentPresets = (): void => {
    this.agentPresetOpen = !this.agentPresetOpen
    if (this.agentPresetOpen) {
      this.settingsOpen = false
    }
    if (this.agentPresetOpen) window.dshcc.listAgentPresets(crypto.randomUUID())
    this.changed()
  }

  selectAgentPreset = (agentPreset: string): void => {
    window.dshcc.selectAgentPreset(crypto.randomUUID(), agentPreset)
    this.agentPresetOpen = false
    this.changed()
  }

  requestPlugins = (): void => {
    this.pluginsLoading = true
    this.pluginsError = ''
    window.dshcc.listPlugins(crypto.randomUUID())
    this.changed()
  }

  savePlugin = (entry: { entryId: string; moduleName: string; enabled: boolean; config?: unknown }): void => {
    this.pluginMessage = ''
    window.dshcc.savePlugin(crypto.randomUUID(), entry)
  }

  togglePlugin = (entryId: string, enabled: boolean): void => {
    window.dshcc.togglePlugin(crypto.randomUUID(), entryId, enabled)
  }

  removePlugin = (entryId: string): void => {
    window.dshcc.removePlugin(crypto.randomUUID(), entryId)
  }

  rateMessage = (messageId: string, rating: 'positive' | 'negative', note?: string): void => {
    const current = this.messageFeedback.get(messageId)
    this.messageFeedbackError = ''
    if (current?.rating === rating) {
      window.dshcc.deleteMessageFeedback(crypto.randomUUID(), this.sessionId, messageId, current.version)
    } else {
      window.dshcc.putMessageFeedback(
        crypto.randomUUID(),
        this.sessionId,
        messageId,
        rating,
        note,
        current?.version ?? null,
      )
    }
    this.changed()
  }

  toggleTrajectory = (): void => {
    this.trajectoryOpen = !this.trajectoryOpen
    this.changed()
  }

  requestAttachment = (attachment: ImageAttachmentWire): void => {
    if (this.attachments.has(attachment.attachmentId)) return
    this.attachments.set(attachment.attachmentId, { status: 'loading' })
    window.dshcc.readAttachment(crypto.randomUUID(), attachment)
    this.changed()
  }

  openFile = async (path: string): Promise<void> => {
    const result = await window.dshcc.openPath(path)
    if (!result.ok) {
      appendNoticeRow(this.state, `✗ 无法打开文件：${result.message}`)
      this.changed()
    }
  }

  chooseWorkspace = async (): Promise<void> => {
    const result = await window.dshcc.chooseWorkspace()
    if (!result.ok || !result.path) return
    window.dshcc.createWorkspaceSession(crypto.randomUUID(), result.path)
  }
}

export const store = new TranscriptStore()
window.dshcc.onEvent(store.handleEnvelope)
