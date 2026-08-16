import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { Context as CordisContext, type Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import {
  installModelSelection,
  type Agent,
  type AgentHandle,
  type ModelSelectionRef,
} from '@deepseek-ai/dsh-agent'
import SessionService, { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { settingsNamespace } from '@deepseek-ai/dsh-settings'
import { createUserMessage, MessageId } from '@deepseek-ai/dsh-llm'
import { AttachmentId, type ImageAttachmentRef, type ImageMediaType, type SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import UserQuestionService from '@deepseek-ai/dsh-user-questions'
import * as toolAskUser from '@deepseek-ai/dsh-tool-ask-user'
import { isUserInvocable } from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type { ToolCallView, ToolResultView } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-subagent'
import { resolveSessionPreset } from '@deepseek-ai/dsh-agent-presets'
import type {} from '@deepseek-ai/dsh-agent-presets/types'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-session-title'
import type { MessageFeedbackFailure, MessageFeedbackVersion } from '@deepseek-ai/dsh-message-feedback'
import {
  COMMAND_SPECS,
  coalesceReplayedEvents,
  helpText,
  parseSlashCommand,
  toWireEvent,
  type HarnessCommandWire,
  type ImageDraftWire,
  type PermissionPresetWire,
  type ProviderDraftWire,
  type ProviderListItemWire,
  type SessionEventWire,
  type AgentPresetWire,
  type MessageFeedbackWire,
  type PluginInventoryWire,
  type ToolPresentationWire,
} from '@dsh-cc/core'
import { getBridge } from './bridge-slot.js'
import { QuestionBridge } from './questions.js'
import { findRewindBoundary } from './rewind.js'
import { SessionLockManager, type SessionLockHandle, type SessionLockOwner } from './session-lock.js'
import {
  readManagedPlugins,
  managedPluginRuntimeId,
  writeManagedPlugins,
  validateManagedPlugin,
  type ManagedPluginEntry,
} from './plugin-manifest.js'

export const name = 'cc-desktop-host'
export const inject = [
  'agents', 'llm', 'sessionQuery', 'settings', 'credentials', 'commands',
  'attachments', 'tools', 'jobs', 'subagents', 'agentPresets', 'skills',
  'workspaceRegistry', 'sessionTitle', 'messageFeedback',
]

const TOOL_CARDS = new Set(['generic', 'terminal', 'diff', 'search', 'read', 'web'])
const TOOL_KINDS = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'fetch', 'other'])

/** Narrow an official tool presentation to the stable Desktop wire surface. */
function toToolPresentationWire(view: ToolCallView | ToolResultView | undefined): ToolPresentationWire | undefined {
  if (view === undefined || !TOOL_CARDS.has(view.card)) return undefined
  const record = view as unknown as Record<string, unknown>
  const locations = Array.isArray(record.locations)
    ? record.locations.flatMap((item): { path: string; line?: number }[] => {
        if (item === null || typeof item !== 'object' || typeof (item as { path?: unknown }).path !== 'string') return []
        const line = (item as { line?: unknown }).line
        return [{ path: (item as { path: string }).path, ...(typeof line === 'number' ? { line } : {}) }]
      })
    : undefined
  const diffs = Array.isArray(record.diffs)
    ? record.diffs.flatMap((item): { path: string; oldText: string | null; newText: string }[] => {
        if (item === null || typeof item !== 'object') return []
        const diff = item as { path?: unknown; oldText?: unknown; newText?: unknown }
        if (
          typeof diff.path !== 'string' ||
          (diff.oldText !== null && typeof diff.oldText !== 'string') ||
          typeof diff.newText !== 'string'
        ) return []
        return [{ path: diff.path, oldText: diff.oldText, newText: diff.newText }]
      })
    : undefined
  return {
    card: view.card,
    ...(typeof record.title === 'string' ? { title: record.title } : {}),
    ...(typeof record.kind === 'string' && TOOL_KINDS.has(record.kind)
      ? { kind: record.kind as ToolPresentationWire['kind'] }
      : {}),
    ...(locations !== undefined ? { locations } : {}),
    ...(diffs !== undefined ? { diffs } : {}),
    ...(typeof record.output === 'string' ? { output: record.output } : {}),
    ...(typeof record.exitCode === 'number' ? { exitCode: record.exitCode } : {}),
    ...(typeof record.signal === 'string' ? { signal: record.signal } : {}),
  }
}

/** DSH compaction service seam (service-definition surface only). */
interface CompactionService {
  compactNow(agent: Agent, signal: AbortSignal): Promise<unknown>
}

/** Headless host configuration (desktop surface only; UI preferences stay
 * renderer-side). */
export interface Config {
  /** Existing session to attach; a fresh session is created when absent. */
  sessionId?: string
  /** LLM provider route; the harness `deepseek-official` route by default. */
  provider?: string
  /** Model override passed to the agent. */
  model?: string
  /** Session working directory; defaults to the invoking directory. */
  cwd?: string
}

export const Config: Schema<Config> = Schema.object({
  sessionId: Schema.string().required(false),
  provider: Schema.string().default('deepseek-official'),
  model: Schema.string().default('deepseek-v4-flash'),
  cwd: Schema.string().required(false),
})

/**
 * Headless desktop front door for DeepSeek Harness agents.
 *
 * Official-harness seams only:
 *  - agent attach/resume/create through `ctx.agents`;
 *  - live model switching through `installModelSelection()` — persisted
 *    history is never rewritten; the new route applies to the NEXT step;
 *  - `/compact` through `ctx.compaction.compactNow()` only (no fake
 *    compaction);
 *  - Desktop-only per-session locks guard attach/resume/new/resume.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const bridge = getBridge()
  if (bridge === undefined) {
    throw new Error(
      'cc-desktop-host: no bridge installed — boot through @dsh-cc/host/headless or @dsh-cc/host/worker',
    )
  }

  // DSH user-interaction seam: register the desktop questionnaire provider
  // BEFORE the agent is resolved so per-step tool assembly includes
  // ask_user_question.
  const userQuestions = ctx.get('userQuestions') ?? new UserQuestionService(ctx)
  ctx.plugin(toolAskUser)
  const questionBridge = new QuestionBridge(bridge)
  userQuestions.registerProvider({
    ask: request => questionBridge.ask(request),
  })

  let currentAgent: Agent | undefined
  let currentSessionId: string | undefined
  let currentLock: SessionLockHandle | undefined
  let currentHandle: AgentHandle | undefined
  let currentCwd: string | undefined
  let attaching: Promise<boolean> | undefined
  let commandBusy = false
  let sendBusy = false
  let disposeModelSelection: (() => void) | undefined
  const toolCalls = new Map<string, { name: string; args: unknown }>()

  /** Mutable official model selection: switches take effect on the next step
   * only; existing persisted messages are untouched. */
  const modelSelection: ModelSelectionRef = {
    current: {
      provider: config.provider ?? 'deepseek-official',
      model: config.model ?? 'deepseek-v4-flash',
    },
    assembled: undefined,
  }

  const emitLocked = (sessionId: string, owner?: SessionLockOwner): void => {
    bridge.emit({ v: 1, type: 'session/locked', sessionId, ...(owner !== undefined ? { owner } : {}) })
  }

  const emitCommandResult = (
    requestId: string,
    command: string,
    status: 'ok' | 'error',
    message: string,
    detail?: string,
  ): void => {
    bridge.emit({ v: 1, type: 'command/result', requestId, command, status, message, detail })
  }

  const desktopCommandIds = new Set<string>(COMMAND_SPECS.map((spec) => spec.id))

  /** Publish the official per-Agent command directory and permission presets.
   * Desktop-local commands stay owned by core; duplicate official names are
   * hidden so one menu row always maps to one executor. */
  const emitHarnessControls = (): void => {
    const agent = currentAgent
    const sessionId = currentSessionId
    if (agent === undefined || sessionId === undefined) return
    const items: HarnessCommandWire[] = ctx.commands.list(agent)
      .filter((item) => !desktopCommandIds.has(item.name))
      .map((item) => ({
        name: item.name,
        description: item.description,
        ...(item.input?.hint !== undefined ? { inputHint: item.input.hint } : {}),
      }))
    bridge.emit({ v: 1, type: 'commands/listed', sessionId, items })

    const permissionPresets = ctx.get('permissionPresets')
    if (permissionPresets !== undefined) {
      const current = permissionPresets.current(agent.session.events)
      const options: PermissionPresetWire[] = permissionPresets.names.map((value) => {
        const option = permissionPresets.optionOf(value)
        return {
          value,
          name: option.name,
          ...(option.description !== undefined ? { description: option.description } : {}),
        }
      })
      bridge.emit({ v: 1, type: 'permission/state', sessionId, current, options })
    }
  }

  const emitJobs = (): void => {
    const agent = currentAgent
    const sessionId = currentSessionId
    if (agent === undefined || sessionId === undefined) return
    bridge.emit({
      v: 1,
      type: 'jobs/listed',
      sessionId,
      items: ctx.jobs.list(agent).map((job) => ({
        id: String(job.id),
        kind: String(job.kind),
        label: job.label,
        status: job.status,
        ...(job.detail !== undefined ? { detail: job.detail } : {}),
        startedAt: job.startedAt,
        ...(job.finishedAt !== undefined ? { finishedAt: job.finishedAt } : {}),
      })),
    })
  }

  let subagentRefreshGeneration = 0
  const emitSubagents = async (): Promise<void> => {
    const sessionId = currentSessionId
    if (sessionId === undefined) return
    const generation = ++subagentRefreshGeneration
    try {
      const entries = await ctx.subagents.listDescendants(SessionId(sessionId), AbortSignal.timeout(30_000))
      if (generation !== subagentRefreshGeneration || currentSessionId !== sessionId) return
      bridge.emit({
        v: 1,
        type: 'subagents/listed',
        sessionId,
        items: entries.map((entry) => entry.kind === 'child'
          ? {
              id: String(entry.id),
              parentId: String(entry.parentId),
              depth: entry.depth,
              kind: entry.kind,
              activity: entry.activity,
              mode: entry.mode,
              ...(entry.label !== undefined ? { label: entry.label } : {}),
              hasChildren: entry.hasChildren,
            }
          : {
              id: String(entry.id),
              parentId: String(entry.parentId),
              depth: entry.depth,
              kind: entry.kind,
              reason: entry.reason,
            }),
      })
    } catch (error) {
      if (generation !== subagentRefreshGeneration || currentSessionId !== sessionId) return
      bridge.emit({
        v: 1,
        type: 'subagents/list-error',
        sessionId,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  let skillsRefreshGeneration = 0
  const emitSkills = async (): Promise<void> => {
    const sessionId = currentSessionId
    if (sessionId === undefined) return
    const generation = ++skillsRefreshGeneration
    try {
      const skills = await ctx.skills.list({
        cwd: currentCwd,
        signal: AbortSignal.timeout(30_000),
      })
      if (generation !== skillsRefreshGeneration || currentSessionId !== sessionId) return
      bridge.emit({
        v: 1,
        type: 'skills/listed',
        sessionId,
        items: skills.filter(isUserInvocable).map((skill) => ({
          name: skill.name,
          description: skill.description,
          ...(skill.whenToUse !== undefined ? { whenToUse: skill.whenToUse } : {}),
        })),
      })
    } catch (error) {
      if (generation !== skillsRefreshGeneration || currentSessionId !== sessionId) return
      bridge.emit({
        v: 1,
        type: 'skills/list-error',
        sessionId,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const emitHarnessActivity = (): void => {
    emitJobs()
    void emitSubagents()
  }

  const emitAgentPresets = async (): Promise<void> => {
    const agent = currentAgent
    const sessionId = currentSessionId
    if (agent === undefined || sessionId === undefined) return
    try {
      const current = resolveSessionPreset(agent.session) ?? ctx.agentPresets.defaultId
      const items: AgentPresetWire[] = (await ctx.agentPresets.list()).map((preset) => ({
        id: preset.id,
        name: preset.name ?? preset.id,
        ...(preset.description !== undefined ? { description: preset.description } : {}),
        trust: preset.trust,
        isDefault: preset.id === ctx.agentPresets.defaultId,
        ...(preset.broken !== undefined ? { broken: preset.broken } : {}),
      }))
      bridge.emit({
        v: 1,
        type: 'agent-presets/listed',
        sessionId,
        current,
        blank: !agent.session.events.some((event) => event.type === 'turn/start'),
        items,
      })
    } catch (error) {
      bridge.emit({ v: 1, type: 'agent-presets/error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  const feedbackFailureMessage = (error: MessageFeedbackFailure): string => {
    switch (error.code) {
      case 'session-not-found': return '会话尚未持久化或已不存在'
      case 'target-not-found': return '目标不是可评价的已完成助手消息'
      case 'version-conflict': return '评价已在别处更新，请重试'
      case 'note-blank': return '评价备注不能只包含空白字符'
      case 'note-too-large': return `评价备注过长（${error.actualBytes}/${error.maxBytes} bytes）`
    }
  }

  const emitMessageFeedback = async (sessionId = currentSessionId): Promise<void> => {
    if (sessionId === undefined) return
    try {
      const result = await ctx.messageFeedback.list({ sessionId: SessionId(sessionId) })
      if (!result.ok) throw new Error(feedbackFailureMessage(result.error))
      const items: MessageFeedbackWire[] = result.value.items.map((item) => ({
        messageId: String(item.messageId),
        rating: item.rating,
        ...(item.note !== undefined ? { note: item.note } : {}),
        version: String(item.version),
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      }))
      bridge.emit({ v: 1, type: 'message-feedback/listed', sessionId, items })
    } catch (error) {
      ctx.logger.warn(`cc-desktop: message feedback list failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh-cc-desktop')
  const locks = new SessionLockManager({
    dshHome,
    onLost: (sessionId) => {
      currentAgent = undefined
      currentSessionId = undefined
      currentHandle = undefined
      currentCwd = undefined
      disposeModelSelection?.()
      disposeModelSelection = undefined
      emitLocked(sessionId)
    },
  })

  // DSH Web owns a separate official JSONL/Zstd archive under ~/.dsh.  Mount
  // the official backend in an isolated Cordis tree and use only list/inspect:
  // Desktop never attaches an Agent to these records and therefore never
  // becomes a second writer beside `dsh web`.
  const webSessionsRoot = process.env.DSH_WEB_SESSION_ROOT ?? join(homedir(), '.dsh', 'sessions')
  let webSessionContext: CordisContext | undefined
  if (existsSync(webSessionsRoot)) {
    try {
      const isolated = new CordisContext()
      await isolated.plugin(SessionService)
      await isolated.plugin(JsonlSessionPersistence, { root: webSessionsRoot })
      webSessionContext = isolated
    } catch (error) {
      ctx.logger.warn(
        `cc-desktop: DSH Web session archive unavailable: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  const defaultCwd = config.cwd ?? process.cwd()
  const agentOptions = { provider: config.provider, model: config.model }
  const requestedSessionId =
    config.sessionId !== undefined && config.sessionId !== '' ? config.sessionId : undefined

  const releaseLock = (): void => {
    try {
      currentLock?.release()
    } catch {
      // Best effort; expiry reclaims a leaked lock.
    }
    currentLock = undefined
  }

  const forward = (event: unknown): void => {
    const sessionId = currentSessionId
    const agent = currentAgent
    if (sessionId === undefined || agent === undefined) return
    const wire = toWireEvent(event)
    if (wire !== undefined) {
      bridge.emit({ v: 1, type: 'session/event', sessionId, event: wire })
      const data = (wire.data ?? {}) as Record<string, unknown>
      const seq = typeof wire.seq === 'number' ? wire.seq : -1
      if (wire.type === 'tool/call') {
        const callId = typeof data.callId === 'string' ? data.callId : ''
        const name = typeof data.name === 'string' ? data.name : ''
        let args: unknown = data.arguments
        if (typeof data.arguments === 'string') {
          try {
            args = JSON.parse(data.arguments)
          } catch {
            // The generic card still shows the exact raw argument string.
          }
        }
        if (callId !== '' && name !== '') {
          toolCalls.set(callId, { name, args })
          const definition = ctx.tools.get(name, agent)
          let projected: ToolCallView | undefined
          try {
            projected = definition?.presentCall?.(args)
          } catch (error) {
            ctx.logger.warn(`cc-desktop: ${name} presentCall failed: ${error instanceof Error ? error.message : String(error)}`)
          }
          projected ??= { card: 'generic' as const, title: name }
          const view = toToolPresentationWire(projected)
          if (view !== undefined) {
            bridge.emit({ v: 1, type: 'tool/presentation', sessionId, seq, callId, for: 'call', view })
          }
        }
      } else if (wire.type === 'tool/result') {
        const message = data.message as { source?: { callId?: unknown }; content?: unknown } | undefined
        const callId = typeof message?.source?.callId === 'string' ? message.source.callId : ''
        const call = toolCalls.get(callId)
        if (call !== undefined) {
          const block = Array.isArray(message?.content) ? message.content[0] : undefined
          const resultBlock = block as { content?: unknown; isError?: unknown } | undefined
          const definition = ctx.tools.get(call.name, agent)
          let projected: ToolResultView | undefined
          try {
            projected = definition?.presentResult?.(call.args, {
              content: Array.isArray(resultBlock?.content) ? resultBlock.content : [],
              isError: resultBlock?.isError === true || data.error !== undefined,
              ...(data.meta !== undefined ? { meta: data.meta as never } : {}),
            })
          } catch (error) {
            ctx.logger.warn(`cc-desktop: ${call.name} presentResult failed: ${error instanceof Error ? error.message : String(error)}`)
          }
          const view = toToolPresentationWire(projected)
          if (view !== undefined) {
            bridge.emit({ v: 1, type: 'tool/presentation', sessionId, seq, callId, for: 'result', view })
          }
          toolCalls.delete(callId)
        }
      }
    }
  }

  // Follow live events only for the currently attached agent.
  ctx.on('session/event', (session: unknown, event: unknown) => {
    if (currentAgent === undefined || session !== currentAgent.session) return
    forward(event)
    const wire = toWireEvent(event)
    if (
      wire?.type === 'permission/preset' ||
      wire?.type === 'sandbox/mode' ||
      wire?.type === 'approval/policy'
    ) queueMicrotask(emitHarnessControls)
  })
  ctx.on('commands/change', () => queueMicrotask(emitHarnessControls))
  ctx.effect(() => ctx.jobs.onJobsChanged((owner) => {
    if (owner === undefined || owner === currentAgent) queueMicrotask(emitJobs)
  }), 'cc-desktop: jobs mirror')
  ctx.on('subagent/start', () => { void emitSubagents() })
  ctx.on('subagent/end', () => { void emitSubagents() })
  ctx.on('skills/change', () => { void emitSkills() })
  ctx.on('agent-preset/selected', (sessionId) => {
    if (String(sessionId) === currentSessionId) void emitAgentPresets()
  })
  ctx.on('agent/status', ({ agent: subject, status }: { agent: Agent; status: string }) => {
    if (currentAgent === undefined || subject !== currentAgent || currentSessionId === undefined) return
    bridge.emit({ v: 1, type: 'agent/status', sessionId: currentSessionId, status })
  })

  /** Best-effort teardown of the currently attached agent. Never throws:
   * failure here must not lose the already-created replacement session. */
  const disposeCurrentAgent = async (): Promise<void> => {
    const agent = currentAgent
    const handle = currentHandle
    currentAgent = undefined
    currentSessionId = undefined
    currentHandle = undefined
    currentCwd = undefined
    disposeModelSelection?.()
    disposeModelSelection = undefined
    if (agent !== undefined) {
      agent.cancel({ kind: 'user' }, { keepInbox: false })
      try {
        await agent.whenIdle()
      } catch {
        // Disposal below remains authoritative.
      }
    }
    if (handle !== undefined) {
      try {
        await handle.dispose()
      } catch (error) {
        ctx.logger.warn(
          `cc-desktop: agent disposal failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }

  /** Publish a fully-created replacement and release the previous session
   * lock only after the old agent is torn down. The replacement was locked
   * BEFORE this call, so there is no unlocked gap.
   *
   * ATOMICITY: the new agent's model selection is installed BEFORE any old
   * state is mutated. If installModelSelection throws, the old agent remains
   * attached and the old lock remains held; the caller owns cleanup of the
   * already-created replacement. */
  const switchTo = async (next: {
    agent: Agent
    handle?: AgentHandle
    lock: SessionLockHandle
    sessionId: string
    cwd: string
    resumed: boolean
    provider: string
    model: string
  }): Promise<void> => {
    const oldLock = currentLock
    const previousSelection = modelSelection.current
    modelSelection.current = { provider: next.provider, model: next.model }
    let installed: () => void
    try {
      installed = installModelSelection(next.agent.ctx, modelSelection)
    } catch (error) {
      modelSelection.current = previousSelection
      throw error
    }

    await disposeCurrentAgent()
    oldLock?.release()

    currentAgent = next.agent
    currentHandle = next.handle
    currentLock = next.lock
    currentSessionId = next.sessionId
    currentCwd = next.cwd
    disposeModelSelection = installed
    questionBridge.attach(next.sessionId)
    toolCalls.clear()
    bridge.emit({
      v: 1,
      type: 'session/attached',
      sessionId: next.sessionId,
      resumed: next.resumed,
      cwd: next.cwd,
    })
    for (const event of next.agent.session.events) forward(event)
    bridge.emit({
      v: 1,
      type: 'model/changed',
      sessionId: next.sessionId,
      provider: next.provider,
      model: next.model,
    })
    emitHarnessControls()
    emitHarnessActivity()
    void emitAgentPresets()
    void emitMessageFeedback(next.sessionId)
  }

  const compositionFor = async (requested?: string): Promise<{
    agentPreset: string
    setup: (agentCtx: Context) => Promise<void>
  }> => {
    const resolved = await ctx.agentPresets.resolve(requested)
    return {
      agentPreset: resolved.id,
      setup: async (agentCtx) => {
        await ctx.agentPresets.mount(agentCtx, resolved.id)
      },
    }
  }

  const compositionForStored = async (sessionId: string): Promise<{
    agentPreset: string
    setup: (agentCtx: Context) => Promise<void>
  }> => {
    const snapshot = await ctx.sessionQuery.readSession(SessionId(sessionId))
    const selected = resolveSessionPreset({
      header: snapshot.session,
      events: snapshot.events,
    })
    return compositionFor(selected)
  }

  const attachWorkspaceMembership = async (cwd: string, sessionId: string): Promise<void> => {
    const workspace = await ctx.workspaceRegistry.resolveByPath(cwd) ?? await ctx.workspaceRegistry.create(cwd)
    await workspace.attachSession(SessionId(sessionId))
  }

  /** Create a fresh session under a newly acquired lock. The caller keeps
   * the current session untouched until switchTo() succeeds. */
  const createFreshSession = async (
    cwd = currentCwd ?? defaultCwd,
    requestedPreset?: string,
  ): Promise<{
    agent: Agent
    handle: AgentHandle
    lock: SessionLockHandle
    sessionId: string
    cwd: string
    provider: string
    model: string
  }> => {
    const provider = modelSelection.current?.provider ?? 'deepseek-official'
    const model = modelSelection.current?.model ?? 'deepseek-v4-flash'
    const composition = await compositionFor(requestedPreset)
    for (let attempt = 0; attempt < 5; attempt++) {
      const sessionId = SessionId(randomUUID())
      const acquired = locks.acquire(sessionId)
      if (!acquired.ok) continue
      let created: AgentHandle | undefined
      try {
        created = await ctx.agents.create({
          sessionId,
          meta: { cwd, agentPreset: composition.agentPreset },
          agentOptions: { provider, model },
          setup: composition.setup,
        })
        await attachWorkspaceMembership(cwd, sessionId)
        return {
          agent: created.agent,
          handle: created,
          lock: acquired.handle,
          sessionId,
          cwd,
          provider,
          model,
        }
      } catch (error) {
        acquired.handle.release()
        if (created !== undefined) {
          try { await created.dispose() } catch { /* host teardown remains the fallback */ }
        }
        if (attempt === 4) {
          const message = error instanceof Error ? error.message : String(error)
          throw new Error(`cc-desktop: failed to create agent (${provider}/${model}): ${message}`)
        }
      }
    }
    throw new Error('cc-desktop: could not allocate a session id')
  }

  /**
   * Acquire the Desktop session lock and attach (resume/create) the agent.
   * Returns false when the session is owned by another live instance.
   */
  const attachSession = async (requestedSessionId: string | undefined): Promise<boolean> => {
    if (attaching !== undefined) return attaching
    attaching = (async (): Promise<boolean> => {
      try {
        let sessionId = requestedSessionId
        let lock: SessionLockHandle | undefined

        // Resume path: the lock must be held BEFORE ctx.agents.resume reads
        // or touches the persisted session.
        if (sessionId !== undefined) {
          const acquired = locks.acquire(sessionId)
          if (!acquired.ok) {
            if (acquired.reason === 'locked') emitLocked(sessionId, acquired.owner)
            else bridge.emit({ v: 1, type: 'error', where: 'session-lock', message: acquired.message })
            return false
          }
          lock = acquired.handle
        }

        let agent: Agent | undefined
        let handle: AgentHandle | undefined
        let resumed = false

        if (sessionId !== undefined) {
          const resumeId = SessionId(sessionId)
          const existing = ctx.agents.get(resumeId)
          if (existing !== undefined) {
            agent = existing
            resumed = true
          } else {
            try {
              const composition = await compositionForStored(sessionId)
              const resumedAgent = await ctx.agents.resume({
                resumeSessionId: resumeId,
                agentOptions,
                setup: composition.setup,
              })
              agent = resumedAgent.agent
              handle = resumedAgent
              resumed = true
            } catch (error) {
              lock?.release()
              lock = undefined
              sessionId = undefined
              ctx.logger.warn(
                `cc-desktop: resume of "${requestedSessionId}" failed: ${error instanceof Error ? error.message : String(error)}`,
              )
            }
          }
        }

        if (agent === undefined) {
          const fresh = await createFreshSession()
          agent = fresh.agent
          handle = fresh.handle
          lock = fresh.lock
          sessionId = fresh.sessionId
          resumed = false
        }

        if (agent === undefined || sessionId === undefined || lock === undefined) {
          throw new Error('cc-desktop: could not attach an agent')
        }

        const provider = modelSelection.current?.provider ?? agentOptions.provider ?? 'deepseek-official'
        const model = modelSelection.current?.model ?? agentOptions.model ?? 'deepseek-v4-flash'

        currentAgent = agent
        currentHandle = handle
        currentLock = lock
        currentSessionId = sessionId
        currentCwd = agent.session.header.cwd ?? defaultCwd
        modelSelection.current = { provider, model }
        disposeModelSelection = installModelSelection(agent.ctx, modelSelection)
        questionBridge.attach(sessionId)
        toolCalls.clear()
        bridge.emit({ v: 1, type: 'session/attached', sessionId, resumed, cwd: currentCwd })
        for (const event of agent.session.events) forward(event)
        bridge.emit({ v: 1, type: 'model/changed', sessionId, provider, model })
        emitHarnessControls()
        emitHarnessActivity()
        void emitAgentPresets()
        void emitMessageFeedback(sessionId)
        return true
      } catch (error) {
        releaseLock()
        currentAgent = undefined
        currentSessionId = undefined
        currentHandle = undefined
        currentCwd = undefined
        const message = error instanceof Error ? error.message : String(error)
        bridge.emit({ v: 1, type: 'error', where: 'session-attach', message })
        return false
      } finally {
        attaching = undefined
      }
    })()
    return attaching
  }

  // ── slash-command executor (the core registry is the single source) ──
  const runHarnessCommand = async (
    requestId: string,
    text: string,
    commandName: string,
  ): Promise<boolean> => {
    const agent = currentAgent
    if (agent === undefined) {
      emitCommandResult(requestId, commandName, 'error', '当前没有已连接的会话')
      return true
    }
    const execution = await ctx.commands.execute(agent, text, AbortSignal.timeout(180_000))
    if (execution === undefined) return false
    const result = execution.result
    emitCommandResult(
      requestId,
      commandName,
      result.kind === 'success' ? 'ok' : 'error',
      result.text ?? (result.kind === 'success' ? `/${commandName} 已完成` : `/${commandName} 失败`),
    )
    emitHarnessControls()
    return true
  }

  const runCommand = async (requestId: string, text: string): Promise<void> => {
    if (sendBusy) {
      emitCommandResult(requestId, 'command', 'error', '图片正在保存并提交，请稍候')
      return
    }
    if (commandBusy) {
      emitCommandResult(requestId, 'command', 'error', '另一条命令正在执行，请稍候')
      return
    }
    commandBusy = true
    try {
      const parsed = parseSlashCommand(text)
      if (!parsed.ok) {
        if (parsed.reason === 'unknown') {
          try {
            if (await runHarnessCommand(requestId, text, parsed.command)) return
          } catch (error) {
            emitCommandResult(
              requestId,
              parsed.command,
              'error',
              `Harness 命令 /${parsed.command} 执行失败`,
              error instanceof Error ? error.message : String(error),
            )
            return
          }
          const harnessIds = currentAgent === undefined
            ? []
            : ctx.commands.list(currentAgent)
              .filter((item) => !desktopCommandIds.has(item.name))
              .map((item) => `/${item.name}`)
          emitCommandResult(requestId, parsed.command, 'error', `未知命令 /${parsed.command}。可用：${[COMMAND_IDS_HELP, ...harnessIds].join(' ')}`)
        } else if (parsed.reason === 'missing-args') {
          emitCommandResult(requestId, parsed.spec.id, 'error', `缺少参数。用法：${parsed.spec.usage}`)
        } else if (parsed.reason === 'extra-args') {
          emitCommandResult(requestId, parsed.spec.id, 'error', `该命令不接受参数。用法：${parsed.spec.usage}`)
        } else {
          emitCommandResult(requestId, 'command', 'error', '不是斜杠命令')
        }
        return
      }

      const spec = parsed.spec
      switch (spec.id) {
        case 'help': {
          emitCommandResult(requestId, spec.id, 'ok', helpText())
          return
        }
        case 'new': {
          const fresh = await createFreshSession()
          await switchTo({ ...fresh, resumed: false })
          emitCommandResult(requestId, spec.id, 'ok', `已创建并锁定新会话 ${fresh.sessionId.slice(0, 8)}…`)
          return
        }
        case 'resume': {
          const targetId = parsed.args.trim()
          if (currentSessionId === targetId) {
            emitCommandResult(requestId, spec.id, 'ok', `已在会话 ${targetId} 中`)
            return
          }
          const acquired = locks.acquire(targetId)
          if (!acquired.ok) {
            if (acquired.reason === 'locked') {
              emitLocked(targetId, acquired.owner)
              emitCommandResult(
                requestId,
                spec.id,
                'error',
                `目标会话正被占用（PID ${acquired.owner?.pid ?? '未知'}），保持当前会话不变`,
              )
            } else {
              emitCommandResult(requestId, spec.id, 'error', acquired.message)
            }
            return
          }
          try {
            const resumeId = SessionId(targetId)
            const existing = ctx.agents.get(resumeId)
            if (existing !== undefined && existing !== currentAgent) {
              acquired.handle.release()
              emitCommandResult(
                requestId,
                spec.id,
                'error',
                '目标会话已在本进程内由其他宿主打开，无法切换',
              )
              return
            }
            const provider = modelSelection.current?.provider ?? 'deepseek-official'
            const model = modelSelection.current?.model ?? 'deepseek-v4-flash'
            const composition = await compositionForStored(targetId)
            const resumed = await ctx.agents.resume({
              resumeSessionId: resumeId,
              agentOptions: { provider, model },
              setup: composition.setup,
            })
            await switchTo({
              agent: resumed.agent,
              handle: resumed,
              lock: acquired.handle,
              sessionId: targetId,
              cwd: resumed.agent.session.header.cwd ?? defaultCwd,
              resumed: true,
              provider,
              model,
            })
            emitCommandResult(requestId, spec.id, 'ok', `已切换到会话 ${targetId.slice(0, 8)}…`)
          } catch (error) {
            acquired.handle.release()
            const message = error instanceof Error ? error.message : String(error)
            emitCommandResult(
              requestId,
              spec.id,
              'error',
              `切换到会话失败，保持当前会话不变：${message}`,
            )
          }
          return
        }
        case 'compact': {
          if (currentAgent === undefined) {
            emitCommandResult(requestId, spec.id, 'error', '当前没有已连接的会话')
            return
          }
          const compaction = ctx.get('compaction') as CompactionService | undefined
          if (compaction === undefined || typeof compaction.compactNow !== 'function') {
            emitCommandResult(
              requestId,
              spec.id,
              'error',
              '当前配置未挂载 DSH 官方 compaction 后端，无法执行 /compact',
            )
            return
          }
          try {
            await compaction.compactNow(currentAgent, AbortSignal.timeout(180_000))
            emitCommandResult(requestId, spec.id, 'ok', 'DSH 官方 compactNow 已完成')
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            emitCommandResult(requestId, spec.id, 'error', `DSH 官方 compactNow 失败：${message}`)
          }
          return
        }
        case 'model': {
          if (currentAgent === undefined) {
            emitCommandResult(requestId, spec.id, 'error', '当前没有已连接的会话')
            return
          }
          const provider = modelSelection.current?.provider ?? 'deepseek-official'
          const currentModel = modelSelection.current?.model ?? config.model ?? 'deepseek-v4-flash'
          if (parsed.args === '') {
            try {
              const models = await ctx.llm.listModels(provider)
              const rows = models.map(m => `${m.id}${m.id === currentModel ? '  ← 当前' : ''}`)
              emitCommandResult(
                requestId,
                spec.id,
                'ok',
                `当前模型：${provider}/${currentModel}\n可用模型：\n${rows.length > 0 ? rows.join('\n') : '（适配器未公布模型列表）'}`,
              )
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              emitCommandResult(requestId, spec.id, 'error', `读取模型列表失败：${message}`)
            }
            return
          }
          const targetModel = parsed.args.trim()
          if (targetModel.includes('/')) {
            emitCommandResult(
              requestId,
              spec.id,
              'error',
              '仅支持切换当前 provider 的模型：/model <modelId>',
            )
            return
          }
          try {
            await ctx.llm.resolveModelInfo(provider, targetModel)
            modelSelection.current = { provider, model: targetModel }
            bridge.emit({
              v: 1,
              type: 'model/changed',
              sessionId: currentSessionId ?? '',
              provider,
              model: targetModel,
            })
            emitCommandResult(
              requestId,
              spec.id,
              'ok',
              `模型已切换为 ${provider}/${targetModel}；下一请求生效，历史会话不变`,
            )
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            emitCommandResult(requestId, spec.id, 'error', `模型切换失败：${message}`)
          }
          return
        }
        case 'rewind': {
          if (currentAgent === undefined || currentSessionId === undefined) {
            emitCommandResult(requestId, spec.id, 'error', '当前没有已连接的会话')
            return
          }
          const targetSeq = Number(parsed.args.trim())
          const originalId = currentSessionId
          let snapshot
          try {
            snapshot = await ctx.sessionQuery.readSession(SessionId(originalId))
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            emitCommandResult(requestId, spec.id, 'error', `读取原会话失败，保持当前会话：${message}`)
            return
          }
          const boundary = findRewindBoundary(snapshot.events as unknown as SessionEventWire[], targetSeq)
          if (!boundary.ok) {
            emitCommandResult(requestId, spec.id, 'error', `回退失败，保持当前会话：${boundary.detail}`)
            return
          }

          // 1. Lock the NEW branch while the original lock is still held.
          const branchId = SessionId(randomUUID())
          const acquired = locks.acquire(branchId)
          if (!acquired.ok) {
            emitCommandResult(
              requestId,
              spec.id,
              'error',
              acquired.reason === 'locked'
                ? `新分支锁冲突（${acquired.owner?.pid ?? '未知'}），保持当前会话`
                : `无法锁定新分支，保持当前会话：${acquired.message}`,
            )
            return
          }

          // 2. Create the official fork seed. On failure DSH's create
          //    transaction rolls the temporary agent back; release the lock
          //    and keep the original session untouched.
          const provider = modelSelection.current?.provider ?? 'deepseek-official'
          const model = modelSelection.current?.model ?? 'deepseek-v4-flash'
          const composition = await compositionFor(resolveSessionPreset(currentAgent.session))
          let created: AgentHandle | undefined
          try {
            created = await ctx.agents.create({
              sessionId: branchId,
              meta: {
                cwd: currentCwd ?? defaultCwd,
                parentSession: SessionId(originalId),
                seedLength: boundary.seed.length,
                agentPreset: composition.agentPreset,
              },
              seed: boundary.seed as unknown as readonly SessionEvent[],
              agentOptions: { provider, model },
              setup: composition.setup,
            })
            await attachWorkspaceMembership(created.agent.session.header.cwd ?? currentCwd ?? defaultCwd, branchId)
          } catch (error) {
            acquired.handle.release()
            if (created !== undefined) {
              try { await created.dispose() } catch { /* host teardown remains the fallback */ }
            }
            const message = error instanceof Error ? error.message : String(error)
            emitCommandResult(
              requestId,
              spec.id,
              'error',
              `官方 fork create 已回滚临时 Agent，原会话未动：${message}`,
            )
            return
          }

          // 3. Attach: model selection is installed BEFORE the old lock is
          //    released (switchTo contract). On failure, dispose the temp
          //    agent and release the new lock; the original stays attached.
          try {
            if (created === undefined) throw new Error('fork agent was not created')
            await switchTo({
              agent: created.agent,
              handle: created,
              lock: acquired.handle,
              sessionId: branchId,
              cwd: created.agent.session.header.cwd ?? currentCwd ?? defaultCwd,
              resumed: false,
              provider,
              model,
            })
          } catch (error) {
            acquired.handle.release()
            let cleanupNote = '官方 dispose 会移除临时 Agent 的会话记录'
            try {
              await created?.dispose()
            } catch {
              cleanupNote = '临时 Agent 清理失败，可能需要租约过期后手动处理'
            }
            const message = error instanceof Error ? error.message : String(error)
            emitCommandResult(
              requestId,
              spec.id,
              'error',
              `新分支 attach 失败，已清理临时 Agent（${cleanupNote}），原会话保持在线：${message}`,
            )
            return
          }

          emitCommandResult(
            requestId,
            spec.id,
            'ok',
            `已从 seq=${targetSeq} 创建新分支 ${branchId.slice(0, 8)}…（seed 截止 seq=${boundary.endSeq}）；原会话 ${originalId.slice(0, 8)}… 未删除、未截断`,
          )
          return
        }
        default:
          emitCommandResult(requestId, spec.id, 'error', '命令执行器未实现该命令')
      }
    } finally {
      commandBusy = false
    }
  }

  // ── unified session navigator ────────────────────────────────────────
  // Desktop rows are writable/resumable through sessionQuery. DSH Web rows
  // come from the official JSONL backend mounted above and are preview-only.
  const listSessionsPage = async (
    requestId: string,
    offset: number,
    limit: number,
    query: string,
    source: 'all' | 'desktop' | 'dsh-web' = 'all',
  ): Promise<void> => {
    try {
      const needle = query.trim().toLowerCase()
      const candidates: Array<{
        sessionId: string
        createdAt: number
        cwd?: string
        parentSession?: string
        title?: string
        source: 'desktop' | 'dsh-web'
        live: boolean
        persisted: boolean
        workspaceId?: string
        workspaceTitle?: string
        workspacePath?: string
        agentPreset?: string
      }> = []
      let officialWorkspaces = ctx.workspaceRegistry.list()
      const archived = new Set(ctx.workspaceRegistry.archivedSessionIds.map(String))
      const workspaceBySession = new Map<string, (typeof officialWorkspaces)[number]>()
      for (const workspace of officialWorkspaces) {
        for (const sessionId of workspace.sessionIds) workspaceBySession.set(String(sessionId), workspace)
      }

      if (source !== 'dsh-web') {
        const all = (await ctx.sessionQuery.listSessions()).filter((record) => !archived.has(String(record.header.id)))
        // One-time lazy migration for sessions created before workspace support:
        // group them by the official registry's canonical-path identity without
        // touching their immutable SessionHeader or event log.
        for (const record of all) {
          const sessionId = String(record.header.id)
          if (workspaceBySession.has(sessionId) || record.header.cwd === undefined) continue
          const workspace = await ctx.workspaceRegistry.resolveByPath(record.header.cwd) ??
            await ctx.workspaceRegistry.create(record.header.cwd)
          await workspace.attachSession(record.header.id)
          workspaceBySession.set(sessionId, workspace)
        }
        officialWorkspaces = ctx.workspaceRegistry.list()
        const metadataMatches = needle === '' ? all : all.filter((record) => {
          const id = String(record.header.id)
          const cwd = record.header.cwd
          return id.toLowerCase().includes(needle) || (cwd !== undefined && cwd.toLowerCase().includes(needle))
        })
        // Title search stays bounded: a small corpus can cheaply inspect every
        // title snapshot; a large one remains metadata-first.
        const titleScope = needle !== '' && all.length <= 200 ? all : metadataMatches
        const titleResults = titleScope.length === 0
          ? []
          : await ctx.sessionQuery.readTitleSnapshots(titleScope.map((record) => record.header.id))
        const titleBySession = new Map<string, string>()
        for (const result of titleResults) {
          if (result.status === 'fulfilled' && result.value.title?.title !== undefined) {
            titleBySession.set(String(result.sessionId), result.value.title.title)
          }
        }
        const desktopMatches = needle === '' ? all : all.filter((record) => {
          const id = String(record.header.id)
          return id.toLowerCase().includes(needle) ||
            (record.header.cwd ?? '').toLowerCase().includes(needle) ||
            (titleBySession.get(id) ?? '').toLowerCase().includes(needle)
        })
        for (const record of desktopMatches) {
          const sessionId = String(record.header.id)
          const title = titleBySession.get(sessionId)
          const workspace = workspaceBySession.get(sessionId)
          candidates.push({
            sessionId,
            createdAt: record.header.createdAt,
            ...(record.header.cwd !== undefined ? { cwd: record.header.cwd } : {}),
            ...(record.header.parentSession !== undefined
              ? { parentSession: String(record.header.parentSession) }
              : {}),
            ...(title !== undefined ? { title } : {}),
            source: 'desktop',
            live: record.live,
            persisted: record.persisted,
            ...(workspace !== undefined ? {
              workspaceId: String(workspace.id),
              workspaceTitle: workspace.title,
              workspacePath: workspace.path,
            } : {}),
            ...(record.header.agentPreset !== undefined ? { agentPreset: record.header.agentPreset } : {}),
          })
        }
      }

      if (source !== 'desktop' && webSessionContext !== undefined) {
        const headers = await webSessionContext.sessionPersistence.list()
        for (const header of headers) {
          const sessionId = String(header.id)
          const cwd = header.cwd
          if (needle !== '' &&
              !sessionId.toLowerCase().includes(needle) &&
              !(cwd ?? '').toLowerCase().includes(needle)) continue
          candidates.push({
            sessionId,
            createdAt: header.createdAt,
            ...(cwd !== undefined ? { cwd } : {}),
            ...(header.parentSession !== undefined ? { parentSession: String(header.parentSession) } : {}),
            source: 'dsh-web',
            live: false,
            persisted: true,
            ...(cwd !== undefined ? {
              workspaceId: `dsh-web:${cwd.toLowerCase()}`,
              workspaceTitle: cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd,
              workspacePath: cwd,
            } : {}),
          })
        }
      }

      candidates.sort((a, b) => b.createdAt - a.createdAt)
      const total = candidates.length
      const safeOffset = Math.max(0, Math.min(offset, total))
      const safeLimit = Math.max(1, Math.min(limit, 50))
      const items = candidates.slice(safeOffset, safeOffset + safeLimit)
      bridge.emit({
        v: 1,
        type: 'sessions/listed',
        requestId,
        items,
        workspaces: officialWorkspaces.map((workspace) => ({
          id: String(workspace.id),
          title: workspace.title,
          path: workspace.path,
          sessionIds: workspace.sessionIds.map(String),
        })),
        total,
        offset: safeOffset,
        limit: safeLimit,
      })
    } catch (error) {
      bridge.emit({
        v: 1,
        type: 'sessions/list-error',
        requestId,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const previewWebSession = async (requestId: string, rawSessionId: string): Promise<void> => {
    if (webSessionContext === undefined) {
      emitCommandResult(requestId, 'session/preview', 'error', '未找到 DSH Web 会话目录')
      return
    }
    try {
      const inspection = await webSessionContext.sessionPersistence.inspect(SessionId(rawSessionId))
      const wires: SessionEventWire[] = []
      for (const event of inspection.events) {
        const wire = toWireEvent(event)
        if (wire !== undefined) wires.push(wire)
      }
      const events = coalesceReplayedEvents(wires)
      let title: string | undefined
      for (let index = events.length - 1; index >= 0; index--) {
        const event = events[index]
        if (event?.type !== 'session/title') continue
        const candidate = (event.data as { title?: unknown }).title
        if (typeof candidate === 'string' && candidate !== '') title = candidate
        break
      }
      bridge.emit({
        v: 1,
        type: 'session/previewed',
        sessionId: rawSessionId,
        source: 'dsh-web',
        ...(inspection.meta.cwd !== undefined ? { cwd: inspection.meta.cwd } : {}),
        ...(title !== undefined ? { title } : {}),
        events,
      })
    } catch (error) {
      emitCommandResult(
        requestId,
        'session/preview',
        'error',
        '无法读取 DSH Web 会话',
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  const renameSession = async (requestId: string, rawSessionId: string, rawTitle: string): Promise<void> => {
    const sessionId = rawSessionId.trim()
    const title = rawTitle.trim()
    if (title === '') {
      emitCommandResult(requestId, 'session/rename', 'error', '会话名称不能为空')
      return
    }
    let acquired: ReturnType<SessionLockManager['acquire']> | undefined
    let temporary: AgentHandle | undefined
    try {
      if (currentAgent !== undefined && currentSessionId === sessionId) {
        const accepted = ctx.sessionTitle.rename(currentAgent.session, title)
        emitCommandResult(requestId, 'session/rename', 'ok', `已重命名为“${accepted.title}”`)
        return
      }
      acquired = locks.acquire(sessionId)
      if (!acquired.ok) throw new Error(acquired.reason === 'locked'
        ? `会话正被 PID ${acquired.owner?.pid ?? '未知'} 占用`
        : acquired.message)
      const existing = ctx.agents.get(SessionId(sessionId))
      if (existing !== undefined) throw new Error('会话已由本进程的其他 Agent 打开')
      const provider = modelSelection.current?.provider ?? 'deepseek-official'
      const model = modelSelection.current?.model ?? 'deepseek-v4-flash'
      const composition = await compositionForStored(sessionId)
      temporary = await ctx.agents.resume({
        resumeSessionId: SessionId(sessionId),
        agentOptions: { provider, model },
        setup: composition.setup,
      })
      const accepted = ctx.sessionTitle.rename(temporary.agent.session, title)
      await temporary.dispose()
      temporary = undefined
      emitCommandResult(requestId, 'session/rename', 'ok', `已重命名为“${accepted.title}”`)
    } catch (error) {
      emitCommandResult(requestId, 'session/rename', 'error', '重命名失败', error instanceof Error ? error.message : String(error))
    } finally {
      if (temporary !== undefined) {
        try { await temporary.dispose() } catch { /* host teardown remains the fallback */ }
      }
      if (acquired?.ok) acquired.handle.release()
    }
  }

  const archiveSession = async (requestId: string, rawSessionId: string): Promise<void> => {
    const sessionId = rawSessionId.trim()
    let held: SessionLockHandle | undefined
    try {
      if (currentSessionId === sessionId && currentAgent !== undefined) {
        const preset = resolveSessionPreset(currentAgent.session)
        const fresh = await createFreshSession(currentCwd ?? defaultCwd, preset)
        await switchTo({ ...fresh, resumed: false })
      } else {
        const acquired = locks.acquire(sessionId)
        if (!acquired.ok) throw new Error(acquired.reason === 'locked'
          ? `会话正被 PID ${acquired.owner?.pid ?? '未知'} 占用`
          : acquired.message)
        held = acquired.handle
      }
      await ctx.workspaceRegistry.archiveSession(SessionId(sessionId))
      emitCommandResult(requestId, 'session/archive', 'ok', '会话已删除（日志安全归档，可通过 Harness 存储恢复）')
    } catch (error) {
      emitCommandResult(requestId, 'session/archive', 'error', '删除（归档）失败', error instanceof Error ? error.message : String(error))
    } finally {
      held?.release()
    }
  }

  const renameWorkspace = async (requestId: string, rawWorkspaceId: string, rawTitle: string): Promise<void> => {
    try {
      const workspace = ctx.workspaceRegistry.get(WorkspaceId(rawWorkspaceId))
      if (workspace === undefined) throw new Error('工作区不存在')
      const title = rawTitle.trim()
      if (title === '') throw new Error('工作区名称不能为空')
      await workspace.setTitle(title)
      emitCommandResult(requestId, 'workspace/rename', 'ok', `工作区已重命名为“${title}”`)
    } catch (error) {
      emitCommandResult(requestId, 'workspace/rename', 'error', '工作区重命名失败', error instanceof Error ? error.message : String(error))
    }
  }

  const selectAgentPreset = async (requestId: string, requested: string): Promise<void> => {
    const agent = currentAgent
    if (agent === undefined || currentSessionId === undefined) {
      emitCommandResult(requestId, 'agent-preset/select', 'error', '当前没有可用会话')
      return
    }
    if (sendBusy || commandBusy) {
      emitCommandResult(requestId, 'agent-preset/select', 'error', '当前有消息或命令正在处理，请稍候')
      return
    }
    commandBusy = true
    try {
      const target = await ctx.agentPresets.resolve(requested)
      if (target.broken !== undefined) throw new Error(target.broken)
      const blank = !agent.session.events.some((event) => event.type === 'turn/start')
      if (blank) {
        const selected = await ctx.agentPresets.recompose(agent.ctx, target.id)
        agent.session.append('agent-preset/selected', { agentPreset: selected.id })
        emitCommandResult(requestId, 'agent-preset/select', 'ok', `已切换为${selected.name ?? selected.id}`)
      } else {
        const fresh = await createFreshSession(currentCwd ?? defaultCwd, target.id)
        await switchTo({ ...fresh, resumed: false })
        emitCommandResult(requestId, 'agent-preset/select', 'ok', `已用${target.name ?? target.id}创建新会话；原会话保持不变`)
      }
      await emitAgentPresets()
    } catch (error) {
      emitCommandResult(requestId, 'agent-preset/select', 'error', 'Agent 模式切换失败', error instanceof Error ? error.message : String(error))
    } finally {
      commandBusy = false
    }
  }

  const pluginPhases = ['pending', 'loading', 'active', 'failed', 'unloading'] as const
  const listPlugins = (requestId: string): void => {
    try {
      const managed = new Map(readManagedPlugins(dshHome).map((entry) => [managedPluginRuntimeId(entry.id), entry]))
      const loader = (ctx as Context & { loader?: { entries(): Iterable<any> } }).loader
      const items: PluginInventoryWire[] = []
      for (const entry of loader?.entries() ?? []) {
        if (entry.options?.group) continue
        const own = managed.get(String(entry.id))
        const rawState = entry.fiber?.state
        const state = typeof rawState === 'number' && rawState >= 0 && rawState < pluginPhases.length
          ? pluginPhases[rawState as 0 | 1 | 2 | 3 | 4]
          : null
        items.push({
          entryId: own?.id ?? String(entry.id),
          moduleName: String(entry.options?.name ?? ''),
          enabled: !entry.disabled,
          fiberPhase: state,
          managed: own !== undefined,
          ...(own?.config !== undefined ? { config: own.config } : {}),
        })
        managed.delete(String(entry.id))
      }
      for (const entry of managed.values()) items.push({
        entryId: entry.id,
        moduleName: entry.moduleName,
        enabled: entry.enabled,
        fiberPhase: null,
        managed: true,
        restartRequired: true,
        ...(entry.config !== undefined ? { config: entry.config } : {}),
      })
      bridge.emit({ v: 1, type: 'plugins/listed', requestId, items })
    } catch (error) {
      bridge.emit({ v: 1, type: 'plugins/error', requestId, message: error instanceof Error ? error.message : String(error) })
    }
  }

  const mutatePluginManifest = (
    requestId: string,
    operation: (entries: ManagedPluginEntry[]) => ManagedPluginEntry[],
    message: string,
  ): void => {
    try {
      writeManagedPlugins(dshHome, operation(readManagedPlugins(dshHome)))
      bridge.emit({ v: 1, type: 'plugins/mutation-result', requestId, status: 'ok', message: `${message}，重启 Desktop 后生效` })
      listPlugins(requestId)
    } catch (error) {
      bridge.emit({ v: 1, type: 'plugins/mutation-result', requestId, status: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  const putMessageFeedback = async (
    requestId: string,
    sessionId: string,
    messageId: string,
    rating: 'positive' | 'negative',
    note: string | undefined,
    ifVersion: string | null,
  ): Promise<void> => {
    try {
      const result = await ctx.messageFeedback.put({
        sessionId: SessionId(sessionId),
        messageId: MessageId(messageId),
        rating,
        ...(note !== undefined ? { note } : {}),
        ifVersion: ifVersion as MessageFeedbackVersion | null,
      })
      if (!result.ok) {
        bridge.emit({ v: 1, type: 'message-feedback/mutation-result', requestId, status: 'error', message: feedbackFailureMessage(result.error) })
        return
      }
      bridge.emit({ v: 1, type: 'message-feedback/mutation-result', requestId, status: 'ok', message: rating === 'positive' ? '已记录好评' : '已记录改进意见' })
      await emitMessageFeedback(sessionId)
    } catch (error) {
      bridge.emit({ v: 1, type: 'message-feedback/mutation-result', requestId, status: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  const deleteMessageFeedback = async (
    requestId: string,
    sessionId: string,
    messageId: string,
    ifVersion: string,
  ): Promise<void> => {
    try {
      const result = await ctx.messageFeedback.delete({
        sessionId: SessionId(sessionId),
        messageId: MessageId(messageId),
        ifVersion: ifVersion as MessageFeedbackVersion,
      })
      if (!result.ok) {
        bridge.emit({ v: 1, type: 'message-feedback/mutation-result', requestId, status: 'error', message: feedbackFailureMessage(result.error) })
        return
      }
      bridge.emit({ v: 1, type: 'message-feedback/mutation-result', requestId, status: 'ok', message: '已撤销评价' })
      await emitMessageFeedback(sessionId)
    } catch (error) {
      bridge.emit({ v: 1, type: 'message-feedback/mutation-result', requestId, status: 'error', message: error instanceof Error ? error.message : String(error) })
    }
  }

  // ── provider/model settings surface ─────────────────────────────────
  const providerCredentialRef = (provider: string): string =>
    `${provider.replaceAll('-', '_').toUpperCase()}_API_KEY`

  const listProviders = async (requestId: string): Promise<void> => {
    try {
      const active = new Map(ctx.llm.listProviders().map((item) => [item.id, item]))
      const configurable = new Map(ctx.llm.listConfigurableProviders().map((item) => [item.provider, item]))
      const piDescriptor = ctx.settings.describe({ redactSecrets: true })
        .find((entry) => String(entry.ns) === 'llm-pi-ai')
      const storedProfiles = (
        piDescriptor?.value !== null && typeof piDescriptor?.value === 'object'
          ? (piDescriptor.value as { providers?: Record<string, { apiKeyEnv?: unknown }> }).providers
          : undefined
      ) ?? {}
      const ids = new Set([...active.keys(), ...configurable.keys()])
      const items: ProviderListItemWire[] = []
      for (const id of ids) {
        const activeInfo = active.get(id)
        const configurableInfo = configurable.get(id)
        const models = activeInfo === undefined ? [] : await ctx.llm.listModels(id)
        const storedRef = storedProfiles[id]?.apiKeyEnv
        const ref = typeof storedRef === 'string'
          ? storedRef
          : id === 'deepseek-official' ? 'DEEPSEEK_API_KEY' : providerCredentialRef(id)
        const credential = await ctx.credentials.describe(credentialRef(ref))
        items.push({
          id,
          name: activeInfo?.name ?? configurableInfo?.displayName ?? id,
          active: activeInfo !== undefined,
          configurable: configurableInfo !== undefined,
          ...(configurableInfo?.declared !== undefined ? { declared: configurableInfo.declared } : {}),
          ...(configurableInfo?.settingsNs !== undefined ? { settingsNs: configurableInfo.settingsNs } : {}),
          models: models.map((model) => ({
            id: model.id,
            name: model.name,
            ...(model.description !== undefined ? { description: model.description } : {}),
          })),
          credential: {
            configured: credential.configured,
            writable: credential.writable,
            ...(credential.source !== undefined ? { source: credential.source } : {}),
          },
        })
      }
      items.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name))
      bridge.emit({ v: 1, type: 'providers/listed', requestId, items })
    } catch (error) {
      bridge.emit({
        v: 1,
        type: 'providers/list-error',
        requestId,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const addProvider = async (requestId: string, draft: ProviderDraftWire): Promise<void> => {
    const providerId = draft.providerId.trim().toLowerCase()
    const modelIds = [...new Set(draft.modelIds.map((id) => id.trim()).filter(Boolean))]
    if (!/^[a-z][a-z0-9-]*$/.test(providerId)) {
      bridge.emit({ v: 1, type: 'provider/save-result', requestId, status: 'error', message: '服务商 ID 只能使用小写字母、数字和连字符，并以字母开头' })
      return
    }
    if (modelIds.length === 0) {
      bridge.emit({ v: 1, type: 'provider/save-result', requestId, status: 'error', message: '请至少填写一个模型 ID' })
      return
    }
    const baseURL = draft.baseURL?.trim()
    if (baseURL === undefined || baseURL === '') {
      bridge.emit({ v: 1, type: 'provider/save-result', requestId, status: 'error', message: '自定义服务商必须填写 API Base URL' })
      return
    }
    try {
      const url = new URL(baseURL)
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('protocol')
    } catch {
      bridge.emit({ v: 1, type: 'provider/save-result', requestId, status: 'error', message: 'API Base URL 必须是有效的 http(s) 地址' })
      return
    }
    try {
      const ref = providerCredentialRef(providerId)
      const ns = settingsNamespace('llm-pi-ai')
      const descriptor = ctx.settings.describe({ redactSecrets: true }).find((entry) => entry.ns === ns)
      const profile = {
        displayName: draft.displayName?.trim() || providerId,
        baseURL,
        api: draft.api?.trim() || 'openai-completions',
        apiKeyEnv: ref,
        models: modelIds.map((id) => ({ id })),
      }
      await ctx.settings.mutate(
        ns,
        [{ op: 'set', path: ['providers', providerId], value: profile }],
        descriptor?.revision,
      )
      const apiKey = draft.apiKey?.trim()
      if (apiKey !== undefined && apiKey !== '') await ctx.credentials.set(credentialRef(ref), apiKey)
      bridge.emit({
        v: 1,
        type: 'provider/save-result',
        requestId,
        status: 'ok',
        message: `已添加 ${profile.displayName}；API Key 已交给 Harness credentials 管理`,
      })
      await listProviders(requestId)
    } catch (error) {
      bridge.emit({
        v: 1,
        type: 'provider/save-result',
        requestId,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const selectModel = async (
    requestId: string,
    provider: string,
    model: string,
  ): Promise<void> => {
    if (currentAgent === undefined || currentSessionId === undefined) {
      emitCommandResult(requestId, 'model/select', 'error', '当前没有可用会话')
      return
    }
    try {
      await ctx.llm.resolveModelInfo(provider, model)
      modelSelection.current = { provider, model }
      bridge.emit({ v: 1, type: 'model/changed', sessionId: currentSessionId, provider, model })
      emitCommandResult(requestId, 'model/select', 'ok', `已切换到 ${provider}/${model}，下一次请求生效`)
    } catch (error) {
      emitCommandResult(
        requestId,
        'model/select',
        'error',
        `无法切换到 ${provider}/${model}`,
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  const decodeImageDraft = (draft: ImageDraftWire): SaveImageAttachment => {
    if (draft.base64.length === 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(draft.base64)) {
      throw new Error('图片数据不是有效的 base64')
    }
    const data = new Uint8Array(Buffer.from(draft.base64, 'base64'))
    return {
      data,
      mediaType: draft.mediaType as ImageMediaType,
      ...(draft.name !== undefined && draft.name !== '' ? { name: draft.name } : {}),
    }
  }

  /** Validate the whole batch first, then persist every image before the user
   * message becomes visible. This is the official attachment atomicity rule. */
  const sendUserMessage = async (text: string, imageDrafts: readonly ImageDraftWire[]): Promise<void> => {
    const agent = currentAgent
    if (agent === undefined) {
      bridge.emit({ v: 1, type: 'send/rejected', message: '当前没有可用会话' })
      return
    }
    if (sendBusy) {
      bridge.emit({ v: 1, type: 'send/rejected', message: '上一条带附件消息仍在保存，请稍候' })
      return
    }
    sendBusy = true
    try {
      const normalized = text.trim()
      if (normalized === '' && imageDrafts.length === 0) return
      const limits = ctx.attachments.imageLimits
      if (imageDrafts.length > limits.maxImagesPerMessage) {
        throw new Error(`每条消息最多 ${limits.maxImagesPerMessage} 张图片`)
      }
      const inputs = imageDrafts.map(decodeImageDraft)
      const totalBytes = inputs.reduce((sum, input) => sum + input.data.byteLength, 0)
      if (totalBytes > limits.maxMessageImageBytes) {
        throw new Error(`图片总大小超过 ${Math.floor(limits.maxMessageImageBytes / 1024 / 1024)} MB`)
      }
      for (const input of inputs) await ctx.attachments.validateImage(input)
      const attachments: ImageAttachmentRef[] = []
      for (const input of inputs) attachments.push(await ctx.attachments.saveImage(input))
      if (currentAgent !== agent) throw new Error('保存图片期间会话已切换，请重新发送')
      const content: Array<
        { type: 'text'; text: string } |
        { type: 'image'; attachment: ImageAttachmentRef }
      > = []
      if (normalized !== '') content.push({ type: 'text', text: normalized })
      for (const attachment of attachments) content.push({ type: 'image', attachment })
      agent.followup(createUserMessage({ content, source: { kind: 'user' } }))
    } catch (error) {
      bridge.emit({
        v: 1,
        type: 'send/rejected',
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      sendBusy = false
    }
  }

  const readAttachment = async (
    requestId: string,
    attachment: import('@dsh-cc/core').ImageAttachmentWire,
  ): Promise<void> => {
    try {
      const ref: ImageAttachmentRef = {
        ...attachment,
        attachmentId: AttachmentId(attachment.attachmentId),
      }
      const stored = await ctx.attachments.readImage(ref, AbortSignal.timeout(30_000))
      bridge.emit({
        v: 1,
        type: 'attachment/data',
        requestId,
        attachmentId: attachment.attachmentId,
        mediaType: stored.ref.mediaType,
        base64: Buffer.from(stored.data).toString('base64'),
      })
    } catch (error) {
      bridge.emit({
        v: 1,
        type: 'attachment/read-error',
        requestId,
        attachmentId: attachment.attachmentId,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const createWorkspaceSession = async (requestId: string, rawCwd: string): Promise<void> => {
    if (sendBusy || commandBusy) {
      emitCommandResult(requestId, 'workspace/new', 'error', '当前有消息或命令正在处理，请稍候')
      return
    }
    commandBusy = true
    let fresh: Awaited<ReturnType<typeof createFreshSession>> | undefined
    try {
      const cwd = rawCwd.trim()
      if (!isAbsolute(cwd)) throw new Error('工作目录必须是绝对路径')
      const canonical = resolve(cwd)
      const info = await stat(canonical)
      if (!info.isDirectory()) throw new Error('所选路径不是目录')
      fresh = await createFreshSession(canonical)
      await switchTo({ ...fresh, resumed: false })
      emitCommandResult(requestId, 'workspace/new', 'ok', `已在 ${canonical} 创建新会话`)
    } catch (error) {
      if (fresh !== undefined && currentSessionId !== fresh.sessionId) {
        fresh.lock.release()
        try { await fresh.handle.dispose() } catch { /* expiry and host teardown remain the fallback */ }
      }
      emitCommandResult(
        requestId,
        'workspace/new',
        'error',
        '无法在所选工作目录创建会话，原会话保持不变',
        error instanceof Error ? error.message : String(error),
      )
    } finally {
      commandBusy = false
    }
  }

  bridge.onCommand((command) => {
    switch (command.type) {
      case 'send': {
        void sendUserMessage(command.text, command.images ?? [])
        break
      }
      case 'cancel':
        if (currentAgent !== undefined) {
          currentAgent.cancel({ kind: 'user' }, { keepInbox: true })
        }
        break
      case 'question/answer':
        questionBridge.answer(command.selected, command.custom)
        break
      case 'question/abort':
        questionBridge.abort()
        break
      case 'lock/retry':
        void attachSession(requestedSessionId)
        break
      case 'command/run':
        void runCommand(command.requestId, command.text)
        break
      case 'sessions/list':
        void listSessionsPage(command.requestId, command.offset, command.limit, command.query, command.source)
        break
      case 'session/preview':
        void previewWebSession(command.requestId, command.sessionId)
        break
      case 'session/rename':
        void renameSession(command.requestId, command.sessionId, command.title)
        break
      case 'session/archive':
        void archiveSession(command.requestId, command.sessionId)
        break
      case 'workspace/rename':
        void renameWorkspace(command.requestId, command.workspaceId, command.title)
        break
      case 'providers/list':
        void listProviders(command.requestId)
        break
      case 'provider/add':
        void addProvider(command.requestId, command.draft)
        break
      case 'skills/list':
        void emitSkills()
        break
      case 'model/select':
        void selectModel(command.requestId, command.provider, command.model)
        break
      case 'agent-presets/list':
        void emitAgentPresets()
        break
      case 'agent-presets/select':
        void selectAgentPreset(command.requestId, command.agentPreset)
        break
      case 'plugins/list':
        listPlugins(command.requestId)
        break
      case 'plugins/save':
        mutatePluginManifest(command.requestId, (entries) => {
          const next = validateManagedPlugin({
            id: command.entryId,
            moduleName: command.moduleName,
            enabled: command.enabled,
            ...(command.config !== undefined ? { config: command.config } : {}),
          })
          const current = entries.findIndex((entry) => entry.id === next.id)
          const loader = (ctx as Context & { loader?: { entries(): Iterable<any> } }).loader
          if (current < 0 && [...loader?.entries() ?? []].some((entry) => String(entry.id) === next.id)) {
            throw new Error('该 ID 属于 Harness 内置/profile 插件，Desktop 不会覆盖它')
          }
          if (current < 0) entries.push(next)
          else entries[current] = next
          return entries
        }, '插件清单已保存')
        break
      case 'plugins/toggle':
        mutatePluginManifest(command.requestId, (entries) => {
          const entry = entries.find((candidate) => candidate.id === command.entryId)
          if (entry === undefined) throw new Error('只能启停由 Desktop 管理的外部插件')
          entry.enabled = command.enabled
          return entries
        }, command.enabled ? '插件已启用' : '插件已停用')
        break
      case 'plugins/remove':
        mutatePluginManifest(command.requestId, (entries) => {
          if (!entries.some((entry) => entry.id === command.entryId)) throw new Error('只能移除由 Desktop 管理的外部插件')
          return entries.filter((entry) => entry.id !== command.entryId)
        }, '插件已从 Desktop 清单移除（不会删除插件源码）')
        break
      case 'message-feedback/list':
        void emitMessageFeedback(command.sessionId)
        break
      case 'message-feedback/put':
        void putMessageFeedback(
          command.requestId,
          command.sessionId,
          command.messageId,
          command.rating,
          command.note,
          command.ifVersion,
        )
        break
      case 'message-feedback/delete':
        void deleteMessageFeedback(command.requestId, command.sessionId, command.messageId, command.ifVersion)
        break
      case 'attachment/read':
        void readAttachment(command.requestId, command.attachment)
        break
      case 'workspace/new':
        void createWorkspaceSession(command.requestId, command.cwd)
        break
      case 'shutdown':
        void ctx.root.fiber.dispose()
        break
      default:
        break
    }
  })

  // Tree teardown releases the lease, model selection, any open
  // questionnaire, and the transport.
  ctx.effect(() => () => {
    void disposeCurrentAgent()
    releaseLock()
    questionBridge.rejectAll()
    if (webSessionContext !== undefined) void webSessionContext.root.fiber.dispose()
    bridge.close()
  })

  // Initial attach: a locked configured session keeps the tree up so the
  // renderer can show the owner and offer retry — we do NOT steal the lock.
  await attachSession(requestedSessionId)
}

const COMMAND_IDS_HELP = '/help /new /resume /compact /model /rewind'
