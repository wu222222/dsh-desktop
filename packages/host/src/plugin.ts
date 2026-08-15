import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import UserQuestionService from '@deepseek-ai/dsh-user-questions'
import * as toolAskUser from '@deepseek-ai/dsh-tool-ask-user'
import { toWireEvent } from '@dsh-cc/core'
import { getBridge } from './bridge-slot.js'
import { QuestionBridge } from './questions.js'
import { SessionLockManager, type SessionLockHandle, type SessionLockOwner } from './session-lock.js'

export const name = 'cc-desktop-host'
export const inject = ['agents']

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
 * Mirrors dsh-cc-tui's apply() — attach/resume/create one agent, replay the
 * durable transcript, follow the live `session/event` stream, submit turns
 * through `Agent.followup` — with three deliberate differences:
 *
 *  - NO TTY requirement (the desktop renderer is another process);
 *  - NO renderer: events cross the dsh-cc bridge verbatim and all
 *    view-model derivation moves to the UI side (M1 core reducer);
 *  - a Desktop-only SESSION LOCK guards attach/resume per session id so two
 *    live desktop agent loops never interleave event appends. The lock is
 *    not a SQLite claim; it lives under this Desktop's DSH_HOME and is
 *    reclaimed automatically when a crashed instance stops renewing.
 *
 * M0 scope: send / cancel / shutdown. M2 adds the userQuestions provider
 * (ask_user_question questionnaire) over the same bridge. Slash-command
 * registry and rewind land with the next core extraction.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const bridge = getBridge()
  if (bridge === undefined) {
    throw new Error(
      'cc-desktop-host: no bridge installed — boot through @dsh-cc/host/headless or @dsh-cc/host/worker',
    )
  }

  // DSH user-interaction seam: the model-facing ask_user_question tool parks
  // on this service until a UI provider answers. Mount the service when the
  // composition doesn't, expose the model-facing tool, and register the
  // desktop questionnaire provider — all BEFORE the agent is resolved so the
  // per-step tool assembly includes ask_user_question (dsh-cc-tui parity).
  const userQuestions = ctx.get('userQuestions') ?? new UserQuestionService(ctx)
  ctx.plugin(toolAskUser)
  const questionBridge = new QuestionBridge(bridge)
  userQuestions.registerProvider({
    ask: request => questionBridge.ask(request),
  })

  let currentAgent: Agent | undefined
  let currentSessionId: string | undefined
  let currentLock: SessionLockHandle | undefined
  let attaching: Promise<boolean> | undefined

  const emitLocked = (sessionId: string, owner?: SessionLockOwner): void => {
    bridge.emit({ v: 1, type: 'session/locked', sessionId, ...(owner !== undefined ? { owner } : {}) })
  }

  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh-cc-desktop')
  const locks = new SessionLockManager({
    dshHome,
    onLost: (sessionId) => {
      // Our lease was reclaimed (the process paused longer than leaseMs and
      // another Desktop opened the session). Stop treating the agent as
      // writable and tell the renderer the session is now owned elsewhere.
      currentAgent = undefined
      currentSessionId = undefined
      emitLocked(sessionId)
    },
  })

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

  /**
   * Acquire the Desktop session lock and attach (resume/create) the agent.
   * Returns false when the session is owned by another live instance — the
   * renderer gets `session/locked` and may ask for `lock/retry` later.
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
              resumed = true
            } catch (error) {
              // No artifact or unreadable session: fall back to a fresh
              // session. Release the stale-id lock first — the fresh session
              // gets its own lock below.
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
          for (let attempt = 0; attempt < 5; attempt++) {
            const candidate = SessionId(randomUUID())
            const acquired = locks.acquire(candidate)
            if (!acquired.ok) continue
            try {
              const created = await ctx.agents.create({ sessionId: candidate, meta, agentOptions })
              agent = created.agent
              lock = acquired.handle
              sessionId = candidate
              resumed = false
              break
            } catch (error) {
              acquired.handle.release()
              if (attempt === 4) {
                const message = error instanceof Error ? error.message : String(error)
                throw new Error(
                  `cc-desktop: failed to create agent (provider=${agentOptions.provider ?? 'deepseek-official'}, model=${agentOptions.model ?? 'deepseek-v4-flash'}): ${message}`,
                )
              }
            }
          }
        }

        if (agent === undefined || sessionId === undefined) {
          lock?.release()
          throw new Error('cc-desktop: could not allocate a session id')
        }

        currentAgent = agent
        currentLock = lock
        currentSessionId = sessionId
        questionBridge.attach(sessionId)
        bridge.emit({ v: 1, type: 'session/attached', sessionId, resumed, cwd: meta.cwd })

        // Replay the durable transcript first, then live events follow the
        // subscription above (dsh-cc-tui channel order).
        for (const event of agent.session.events) forward(event)
        return true
      } catch (error) {
        releaseLock()
        currentAgent = undefined
        currentSessionId = undefined
        const message = error instanceof Error ? error.message : String(error)
        bridge.emit({ v: 1, type: 'error', where: 'session-attach', message })
        return false
      } finally {
        attaching = undefined
      }
    })()
    return attaching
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
        // Keep the staged inbox: cancel aborts the running turn without
        // dropping queued work (cc-tui cancel() semantics).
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
      case 'shutdown':
        void ctx.root.fiber.dispose()
        break
      default:
        break
    }
  })

  // Tree teardown releases the lease, rejects any open questionnaire, and
  // releases the transport.
  ctx.effect(() => () => {
    releaseLock()
    questionBridge.rejectAll()
    bridge.close()
  })

  // Initial attach: a locked configured session keeps the tree up so the
  // renderer can show the owner and offer retry — we do NOT steal the lock.
  await attachSession(requestedSessionId)
}
