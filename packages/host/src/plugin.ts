import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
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
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import UserQuestionService from '@deepseek-ai/dsh-user-questions'
import * as toolAskUser from '@deepseek-ai/dsh-tool-ask-user'
import type {} from '@deepseek-ai/dsh-session-query'
import {
  coalesceReplayedEvents,
  helpText,
  parseSlashCommand,
  toWireEvent,
  type ProviderDraftWire,
  type ProviderListItemWire,
  type SessionEventWire,
} from '@dsh-cc/core'
import { getBridge } from './bridge-slot.js'
import { QuestionBridge } from './questions.js'
import { findRewindBoundary } from './rewind.js'
import { SessionLockManager, type SessionLockHandle, type SessionLockOwner } from './session-lock.js'

export const name = 'cc-desktop-host'
export const inject = ['agents', 'llm', 'sessionQuery', 'settings', 'credentials']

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
  let attaching: Promise<boolean> | undefined
  let commandBusy = false
  let disposeModelSelection: (() => void) | undefined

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

  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh-cc-desktop')
  const locks = new SessionLockManager({
    dshHome,
    onLost: (sessionId) => {
      currentAgent = undefined
      currentSessionId = undefined
      currentHandle = undefined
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

  const meta = { cwd: config.cwd ?? process.cwd() }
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
    if (sessionId === undefined) return
    const wire = toWireEvent(event)
    if (wire !== undefined) {
      bridge.emit({ v: 1, type: 'session/event', sessionId, event: wire })
    }
  }

  // Follow live events only for the currently attached agent.
  ctx.on('session/event', (session: unknown, event: unknown) => {
    if (currentAgent === undefined || session !== currentAgent.session) return
    forward(event)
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
    disposeModelSelection = installed
    questionBridge.attach(next.sessionId)
    bridge.emit({
      v: 1,
      type: 'session/attached',
      sessionId: next.sessionId,
      resumed: next.resumed,
      cwd: meta.cwd,
    })
    for (const event of next.agent.session.events) forward(event)
    bridge.emit({
      v: 1,
      type: 'model/changed',
      sessionId: next.sessionId,
      provider: next.provider,
      model: next.model,
    })
  }

  /** Create a fresh session under a newly acquired lock. The caller keeps
   * the current session untouched until switchTo() succeeds. */
  const createFreshSession = async (): Promise<{
    agent: Agent
    handle: AgentHandle
    lock: SessionLockHandle
    sessionId: string
    provider: string
    model: string
  }> => {
    const provider = modelSelection.current?.provider ?? 'deepseek-official'
    const model = modelSelection.current?.model ?? 'deepseek-v4-flash'
    for (let attempt = 0; attempt < 5; attempt++) {
      const sessionId = SessionId(randomUUID())
      const acquired = locks.acquire(sessionId)
      if (!acquired.ok) continue
      try {
        const created = await ctx.agents.create({ sessionId, meta, agentOptions: { provider, model } })
        return {
          agent: created.agent,
          handle: created,
          lock: acquired.handle,
          sessionId,
          provider,
          model,
        }
      } catch (error) {
        acquired.handle.release()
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
              const resumedAgent = await ctx.agents.resume({ resumeSessionId: resumeId, agentOptions })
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
        modelSelection.current = { provider, model }
        disposeModelSelection = installModelSelection(agent.ctx, modelSelection)
        questionBridge.attach(sessionId)
        bridge.emit({ v: 1, type: 'session/attached', sessionId, resumed, cwd: meta.cwd })
        for (const event of agent.session.events) forward(event)
        bridge.emit({ v: 1, type: 'model/changed', sessionId, provider, model })
        return true
      } catch (error) {
        releaseLock()
        currentAgent = undefined
        currentSessionId = undefined
        currentHandle = undefined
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
  const runCommand = async (requestId: string, text: string): Promise<void> => {
    if (commandBusy) {
      emitCommandResult(requestId, 'command', 'error', '另一条命令正在执行，请稍候')
      return
    }
    commandBusy = true
    try {
      const parsed = parseSlashCommand(text)
      if (!parsed.ok) {
        if (parsed.reason === 'unknown') {
          emitCommandResult(
            requestId,
            parsed.command,
            'error',
            `未知命令 /${parsed.command}。可用：${COMMAND_IDS_HELP}`,
          )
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
            const resumed = await ctx.agents.resume({
              resumeSessionId: resumeId,
              agentOptions: { provider, model },
            })
            await switchTo({
              agent: resumed.agent,
              handle: resumed,
              lock: acquired.handle,
              sessionId: targetId,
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
          let created: AgentHandle
          try {
            created = await ctx.agents.create({
              sessionId: branchId,
              meta: {
                cwd: meta.cwd,
                parentSession: SessionId(originalId),
                seedLength: boundary.seed.length,
              },
              seed: boundary.seed as unknown as readonly SessionEvent[],
              agentOptions: { provider, model },
            })
          } catch (error) {
            acquired.handle.release()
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
            await switchTo({
              agent: created.agent,
              handle: created,
              lock: acquired.handle,
              sessionId: branchId,
              resumed: false,
              provider,
              model,
            })
          } catch (error) {
            acquired.handle.release()
            let cleanupNote = '官方 dispose 会移除临时 Agent 的会话记录'
            try {
              await created.dispose()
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
      }> = []

      if (source !== 'dsh-web') {
        const all = await ctx.sessionQuery.listSessions()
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

  bridge.onCommand((command) => {
    switch (command.type) {
      case 'send': {
        if (currentAgent === undefined) return
        const text = command.text.trim()
        if (text === '') return
        const message = createUserMessage({
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
        })
        currentAgent.followup(message)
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
      case 'providers/list':
        void listProviders(command.requestId)
        break
      case 'provider/add':
        void addProvider(command.requestId, command.draft)
        break
      case 'model/select':
        void selectModel(command.requestId, command.provider, command.model)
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
