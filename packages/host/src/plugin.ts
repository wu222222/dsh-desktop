import { randomUUID } from 'node:crypto'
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
 * through `Agent.followup` — with two deliberate differences:
 *
 *  - NO TTY requirement (the desktop renderer is another process);
 *  - NO renderer: events cross the dsh-cc bridge verbatim and all
 *    view-model derivation moves to the UI side (M1 core reducer).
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
  ctx.effect(() => () => questionBridge.rejectAll())

  const meta = { cwd: config.cwd ?? process.cwd() }
  const agentOptions = { provider: config.provider, model: config.model }
  const { agent, resumed } = await resolveAgent(ctx, config.sessionId, agentOptions, meta)
  const sessionId = readSessionId(agent, config.sessionId)
  questionBridge.attach(sessionId)

  bridge.emit({ v: 1, type: 'session/attached', sessionId, resumed, cwd: meta.cwd })

  const forward = (event: unknown): void => {
    const wire = toWireEvent(event)
    if (wire !== undefined) {
      bridge.emit({ v: 1, type: 'session/event', sessionId, event: wire })
    }
  }

  // Replay the durable transcript first, then follow live events — the same
  // order dsh-cc-tui's channel uses (replay → live subscription).
  for (const event of agent.session.events) forward(event)

  ctx.on('session/event', (session: unknown, event: unknown) => {
    if (session !== agent.session) return
    forward(event)
  })
  ctx.on('agent/status', ({ agent: subject, status }: { agent: Agent; status: string }) => {
    if (subject !== agent) return
    bridge.emit({ v: 1, type: 'agent/status', sessionId, status })
  })

  bridge.onCommand((command) => {
    switch (command.type) {
      case 'send': {
        const text = command.text.trim()
        if (text === '') return
        const message = createUserMessage({
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
        })
        agent.followup(message)
        break
      }
      case 'cancel':
        // Keep the staged inbox: cancel aborts the running turn without
        // dropping queued work (cc-tui cancel() semantics).
        agent.cancel({ kind: 'user' }, { keepInbox: true })
        break
      case 'question/answer':
        questionBridge.answer(command.selected, command.custom)
        break
      case 'question/abort':
        questionBridge.abort()
        break
      case 'shutdown':
        void ctx.root.fiber.dispose()
        break
      default:
        break
    }
  })

  // Tree teardown (reload / dispose) releases the transport.
  ctx.effect(() => () => bridge.close())
}

/** Best-effort session id read (the DSH session record carries it; fall
 * back to the requested id so the UI can always label the conversation). */
function readSessionId(agent: Agent, fallback: string | undefined): string {
  const id = (agent.session as { id?: unknown }).id
  if (typeof id === 'string' && id !== '') return id
  return fallback ?? ''
}

/**
 * Attach to an existing agent, resume a persisted session, or create a
 * fresh one — ported from dsh-cc-tui plugin.ts resolveAgent() so both ends
 * share identical resume semantics over the shared SQLite store.
 */
async function resolveAgent(
  ctx: Context,
  requestedSessionId: string | undefined,
  agentOptions: { provider?: string; model?: string },
  meta: { cwd: string },
): Promise<{ agent: Agent; resumed: boolean }> {
  if (requestedSessionId !== undefined) {
    const resumeId = SessionId(requestedSessionId)
    const existing = ctx.agents.get(resumeId)
    if (existing !== undefined) return { agent: existing, resumed: true }
    try {
      const resumed = await ctx.agents.resume({ resumeSessionId: resumeId, agentOptions })
      return { agent: resumed.agent, resumed: true }
    } catch (error) {
      // No artifact (first run / cleared storage) or persistence not
      // mounted: fall through to a fresh session, stay loud in the log.
      ctx.logger.warn(
        `cc-desktop: resume of "${requestedSessionId}" failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  const sessionId = SessionId(randomUUID())
  const created = await ctx.agents.create({ sessionId, meta, agentOptions }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(
      `cc-desktop: failed to create agent (provider=${agentOptions.provider ?? 'deepseek-official'}, model=${agentOptions.model ?? 'deepseek-v4-flash'}): ${message}`,
    )
  })
  return { agent: created.agent, resumed: false }
}
