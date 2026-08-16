/**
 * Wire-native transcript reducer — folds the serialized DSH `session/event`
 * stream (the exact persistence-artifact shape the bridge forwards verbatim)
 * into a transcript view-model: rows + working status + token/model metrics +
 * session title.
 *
 * Design parity with dsh-cc-tui's `channel.ts renderEvent()` — which is itself
 * serialized-stream-based (it runs identically over the durable log replay and
 * the live `session/event` subscription). Where the TUI reads a field from
 * plugin config or a live cordis service, this reducer reads the equivalent
 * from the wire (e.g. model/provider from `request/header`), so the derivation
 * stays a pure function of the event stream.
 *
 * Contract (shared with bridge.ts):
 *  - Pure & dependency-free; no React, no cordis, no Node builtins.
 *  - `applyTranscriptEvent` MUTATES the state in place (TUI parity + streaming
 *    throughput: LLM chunks arrive at 100–300 events/s). The owning store
 *    bumps a version counter and notifies subscribers; renderers read `state`.
 *  - Rows/metrics/title are the serializable view-model; the `_`-prefixed
 *    cursors are transient fold bookkeeping and are never rendered directly.
 */

import type { ImageAttachmentWire, SessionEventWire, ToolPresentationWire } from './bridge.js'

/** Per-request token usage (LLM-layer shape). Counts are disjoint: inputTokens
 * is uncached input only; context occupancy ≈ input + cacheRead + cacheWrite. */
export interface RequestUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

/**
 * Current-context snapshot derived from the LATEST request usage — never from
 * cumulative session totals. Missing fields stay `undefined`; renderers must
 * show unknown rather than fabricate percentages.
 */
export interface ContextSnapshot {
  status: 'unknown' | 'partial' | 'known'
  /** Advertised model window from request/context. */
  window?: number
  /** Uncached new prompt input. */
  inputTokens?: number
  /** cacheRead + cacheWrite (both are disjoint from inputTokens). */
  cacheTokens?: number
  /** Output tokens of the latest request. */
  outputTokens?: number
  /** Event seq that produced the snapshot. */
  asOfSeq?: number
}

/** TPS measurement state. Only `measured` may carry a number. */
export type TpsStatus = 'idle' | 'streaming' | 'measured' | 'error' | 'unknown'

/** Tool-call card state machine: running → ok | error (settled by tool/result). */
export interface ToolCardState {
  callId: string
  name: string
  /** Truncated argument preview for the collapsed card. */
  argsText: string
  /** Full arguments for the expanded card. */
  argsFull?: string
  status: 'running' | 'ok' | 'error'
  resultText?: string
  resultFull?: string
  errorText?: string
  /** Official provider-neutral render intent from the executing tool. */
  presentation?: ToolPresentationWire
}

/** Official whole-list todo snapshot. */
export interface TranscriptTodo {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

/** Durable same-session goal projected from the latest goal/change event. */
export interface TranscriptGoal {
  id: string
  revision: number
  objective: string
  phase: 'active' | 'paused' | 'blocked' | 'complete'
  maxGoalRounds: number
  roundsStarted: number
  blockedReason?: { code: string; message: string }
}

/** Durable access controls folded from official permission events. */
export interface TranscriptPermission {
  preset?: string
  sandbox?: string
  approval?: string
}

export interface TranscriptWorkflowMember {
  seq: number
  label: string
  phase?: string
  childId: string
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
}

export interface WorkflowCardState {
  runId: string
  name: string
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  members: TranscriptWorkflowMember[]
}

export type TranscriptRowKind =
  | 'user'
  | 'assistant'
  | 'reasoning'
  | 'tool'
  | 'workflow'
  | 'notice'
  | 'interrupt'

/** One rendered transcript row. */
/** Turn-level metadata attached to the closing assistant row of a completed turn. */
export interface TranscriptTurnMeta {
  number: number
  startedAt?: number
  endedAt?: number
  durationMs?: number
  outputTokens?: number
  tps?: number
  ttftMs?: number
  /** `turn/end` event seq — the official rewind/fork anchor for this turn. */
  endSeq?: number
  /** The user/message seq that opened this turn, when known. */
  userSeq?: number
}

export interface TranscriptRow {
  id: number
  kind: TranscriptRowKind
  text: string
  /** Stable finalized assistant-message identity for durable feedback. */
  messageId?: string
  /** Durable image references loaded lazily through the Host attachment store. */
  images?: ImageAttachmentWire[]
  /** Successful files created/modified in the row's completed turn. */
  deliverables?: string[]
  /** True while an assistant/reasoning row is still streaming chunks. */
  streaming?: boolean
  /** Present on `tool` rows. */
  tool?: ToolCardState
  /** Present on durable top-level workflow rows. */
  workflow?: WorkflowCardState
  /** Source session-event seq (log-derived rows). */
  seq?: number
  /** Event wall-clock time (ms). */
  time?: number
  /** Turn-level facts for the closing assistant row of a completed turn. */
  turn?: TranscriptTurnMeta
}

/** Model/context/token bookkeeping surfaced in the status area. */
export interface TranscriptMetrics {
  model?: string
  provider?: string
  reasoningEffort?: string
  contextWindow?: number
  /** Running totals across the session's assistant messages. */
  totalInputTokens: number
  totalOutputTokens: number
  /** Usage of the most recent request (describes the CURRENT context). */
  lastUsage?: RequestUsage
  /** Current-context breakdown for the segmented progress bar. */
  context: ContextSnapshot
  /** Accurate output TPS of the LAST completed turn (tokens / second). */
  tpsLast?: number
  tpsStatus: TpsStatus
}

export interface TranscriptState {
  rows: TranscriptRow[]
  working: boolean
  metrics: TranscriptMetrics
  title?: string
  todos: TranscriptTodo[]
  goal?: TranscriptGoal
  planMode: boolean
  permission: TranscriptPermission
  /** Last turn-level error message, if the most recent turn errored. */
  error?: string

  // ── transient fold cursors (not part of the rendered view-model) ──
  /** Monotonic row id source. */
  _nextId: number
  /** The single open streaming assistant text row. */
  _streaming?: TranscriptRow
  /** The single open reasoning row. */
  _reasoning?: TranscriptRow
  /** callId → open tool row. */
  _toolCards: Map<string, TranscriptRow>
  /** callId → row, retained after settlement for late presentation frames. */
  _toolRows: Map<string, TranscriptRow>
  /** Successful mutation paths in the current turn, first-seen and deduped. */
  _turnProduced: string[]
  _turnLastAssistant?: TranscriptRow
  _turnNumber: number
  _turnStartTime?: number
  _turnFirstTextTime?: number
  _turnEndSeq?: number
  _turnUserSeq?: number
  _lastUserSeq?: number
  /** Durable workflow run id → transcript row. */
  _workflows: Map<string, TranscriptRow>
  /** Deduplicate the usage chunk + settled message pair (same turn/step). */
  _usageSeen: Set<string>
  /** TPS folding: generation-time segments exclude reasoning/tool/approval. */
  _tps: {
    turnOutputTokens: number
    generationMs: number
    segmentStart?: number
    lastTextTime?: number
  }
}

const ARGS_PREVIEW_LIMIT = 160
const RESULT_PREVIEW_LIMIT = 240

export function createTranscriptState(): TranscriptState {
  return {
    rows: [],
    working: false,
    metrics: {
      totalInputTokens: 0,
      totalOutputTokens: 0,
      context: { status: 'unknown' },
      tpsStatus: 'idle',
    },
    title: undefined,
    todos: [],
    goal: undefined,
    planMode: false,
    permission: {},
    error: undefined,
    _nextId: 1,
    _streaming: undefined,
    _reasoning: undefined,
    _toolCards: new Map(),
    _toolRows: new Map(),
    _turnProduced: [],
    _turnLastAssistant: undefined,
    _turnNumber: 0,
    _turnStartTime: undefined,
    _turnFirstTextTime: undefined,
    _turnEndSeq: undefined,
    _turnUserSeq: undefined,
    _lastUserSeq: undefined,
    _workflows: new Map(),
    _usageSeen: new Set(),
    _tps: {
      turnOutputTokens: 0,
      generationMs: 0,
      segmentStart: undefined,
      lastTextTime: undefined,
    },
  }
}

/** Join only `type === 'text'` content blocks (skip reasoning/tool/unknown). */
function textOf(content: unknown): string {
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const block of content) {
    if (
      block !== null &&
      typeof block === 'object' &&
      (block as { type?: unknown }).type === 'text' &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      out += (block as { text: string }).text
    }
  }
  return out
}

function imagesOf(content: unknown): ImageAttachmentWire[] {
  if (!Array.isArray(content)) return []
  return content.flatMap((block): ImageAttachmentWire[] => {
    if (block === null || typeof block !== 'object' || (block as { type?: unknown }).type !== 'image') return []
    const attachment = (block as { attachment?: Record<string, unknown> }).attachment
    if (
      attachment === undefined ||
      typeof attachment.attachmentId !== 'string' ||
      (attachment.mediaType !== 'image/png' && attachment.mediaType !== 'image/jpeg' && attachment.mediaType !== 'image/webp' && attachment.mediaType !== 'image/gif') ||
      typeof attachment.bytes !== 'number' ||
      typeof attachment.width !== 'number' ||
      typeof attachment.height !== 'number'
    ) return []
    return [{
      attachmentId: attachment.attachmentId,
      mediaType: attachment.mediaType,
      bytes: attachment.bytes,
      width: attachment.width,
      height: attachment.height,
      ...(typeof attachment.name === 'string' ? { name: attachment.name } : {}),
    }]
  })
}

function preview(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max) + '…' : flat
}

/** Stringify tool arguments (the wire carries a JSON string or an object). */
function argsToString(args: unknown): string {
  if (typeof args === 'string') return args
  try {
    return JSON.stringify(args ?? '')
  } catch {
    return String(args)
  }
}

function pushRow(state: TranscriptState, row: Omit<TranscriptRow, 'id'>): TranscriptRow {
  const full: TranscriptRow = { id: state._nextId++, ...row }
  state.rows.push(full)
  return full
}

function ensureStreaming(state: TranscriptState, seq: number | undefined): TranscriptRow {
  if (state._streaming !== undefined) return state._streaming
  const row = pushRow(state, { kind: 'assistant', text: '', streaming: true, seq })
  state._streaming = row
  return row
}

function ensureReasoning(state: TranscriptState, seq: number | undefined): TranscriptRow {
  if (state._reasoning !== undefined) return state._reasoning
  const row = pushRow(state, { kind: 'reasoning', text: '', streaming: true, seq })
  state._reasoning = row
  return row
}

/** Close any open streaming/reasoning rows (turn end / step boundary). */
function settleStreaming(state: TranscriptState): void {
  if (state._streaming !== undefined) {
    state._streaming.streaming = false
    state._streaming = undefined
  }
  if (state._reasoning !== undefined) {
    state._reasoning.streaming = false
    state._reasoning = undefined
  }
}

/** Accept a finite non-negative numeric token field, else undefined. */
function numField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** Apply one usage observation. The same turn/step may be emitted twice
 * (streaming `usage` chunk + settled `assistant/message`); totals and TPS
 * output only count the FIRST observation, while `lastUsage` and the context
 * snapshot always follow the latest observation. */
function applyUsage(
  state: TranscriptState,
  usage: unknown,
  wire: SessionEventWire,
  scope: { turn?: number; step?: number },
): void {
  if (usage === null || typeof usage !== 'object') return
  const u = usage as Partial<RequestUsage>
  const inputTokens = numField(u.inputTokens)
  const outputTokens = numField(u.outputTokens)
  const cacheReadTokens = numField(u.cacheReadTokens)
  const cacheWriteTokens = numField(u.cacheWriteTokens)
  const reasoningTokens = numField(u.reasoningTokens)

  const usageRecord: RequestUsage = {
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  }
  state.metrics.lastUsage = usageRecord

  const hasCache = cacheReadTokens !== undefined && cacheWriteTokens !== undefined
  const cacheTokens = hasCache ? cacheReadTokens + cacheWriteTokens : undefined
  const window = numField(state.metrics.contextWindow)
  state.metrics.context = {
    status:
      inputTokens !== undefined &&
      outputTokens !== undefined &&
      cacheTokens !== undefined &&
      window !== undefined
        ? 'known'
        : inputTokens !== undefined || outputTokens !== undefined || cacheTokens !== undefined
          ? 'partial'
          : 'unknown',
    ...(window !== undefined ? { window } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(cacheTokens !== undefined ? { cacheTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    asOfSeq: typeof wire.seq === 'number' ? wire.seq : undefined,
  }

  const key = scope.turn !== undefined && scope.step !== undefined
    ? `${scope.turn}:${scope.step}`
    : `seq:${String(wire.seq)}`
  if (state._usageSeen.has(key)) return
  state._usageSeen.add(key)
  state.metrics.totalInputTokens += inputTokens ?? 0
  state.metrics.totalOutputTokens += outputTokens ?? 0
  state._tps.turnOutputTokens += outputTokens ?? 0
}

// ── TPS timing (monotonic within the log; event time ms) ──

function noteTextDelta(state: TranscriptState, time: number | undefined): void {
  if (time === undefined) return
  if (state._tps.segmentStart === undefined) {
    state._tps.segmentStart = time
    state._tps.lastTextTime = time
    return
  }
  // Out-of-order timestamps can never shorten an open generation segment.
  state._tps.lastTextTime = Math.max(state._tps.lastTextTime ?? time, time)
}

function closeTextSegment(state: TranscriptState): void {
  const { segmentStart, lastTextTime } = state._tps
  state._tps.segmentStart = undefined
  state._tps.lastTextTime = undefined
  if (segmentStart === undefined || lastTextTime === undefined) return
  const duration = lastTextTime - segmentStart
  if (duration > 0) state._tps.generationMs += duration
}

/**
 * Fold one wire session event into the transcript state (in place).
 * Dispatch mirrors dsh-cc-tui `renderEvent()`.
 */
export function applyTranscriptEvent(state: TranscriptState, wire: SessionEventWire): void {
  const data = (wire.data ?? {}) as Record<string, unknown>
  const seq = typeof wire.seq === 'number' ? wire.seq : undefined
  const time = typeof wire.time === 'number' ? wire.time : undefined

  switch (wire.type) {
    case 'user/message': {
      // Render direct human prompts only; injected context (system-prompt,
      // compact checkpoints, goal, …) carries source.kind !== 'user'.
      const source = data.source as { kind?: unknown } | undefined
      if (source !== undefined && source.kind !== undefined && source.kind !== 'user') break
      const text = textOf(data.content)
      const images = imagesOf(data.content)
      if (text !== '' || images.length > 0) {
        pushRow(state, { kind: 'user', text, ...(images.length > 0 ? { images } : {}), seq, time })
        if (typeof seq === 'number') state._lastUserSeq = seq
      }
      break
    }

    case 'assistant/chunk': {
      const chunk = data.chunk as
        | { type?: unknown; text?: unknown; usage?: unknown }
        | undefined
      if (chunk === undefined || chunk === null) break
      const scope = {
        turn: typeof data.turn === 'number' ? data.turn : undefined,
        step: typeof data.step === 'number' ? data.step : undefined,
      }
      if (chunk.type === 'text-delta') {
        if (typeof chunk.text === 'string' && chunk.text !== '') {
          ensureStreaming(state, seq).text += chunk.text
        }
        noteTextDelta(state, time)
        if (state._turnFirstTextTime === undefined && time !== undefined) state._turnFirstTextTime = time
        const endTime = (wire as { _tpsEndTime?: unknown })._tpsEndTime
        if (typeof endTime === 'number') noteTextDelta(state, endTime)
      } else if (chunk.type === 'reasoning-delta') {
        if (typeof chunk.text === 'string' && chunk.text !== '') {
          ensureReasoning(state, seq).text += chunk.text
        }
      } else if (chunk.type === 'usage') {
        applyUsage(state, chunk.usage, wire, scope)
      }
      // block-start / block-end / tool-call-delta / finish are intentionally
      // ignored: usage rides assistant/message (and the usage chunk above),
      // tool calls arrive as first-class tool/call events.
      break
    }

    case 'assistant/message': {
      // Authoritative settled text overwrites the streamed accumulation.
      const message = data.message as { id?: unknown; content?: unknown } | undefined
      const row = ensureStreaming(state, seq)
      row.time = time
      if (state._turnFirstTextTime === undefined && time !== undefined) state._turnFirstTextTime = time
      if (typeof message?.id === 'string') row.messageId = message.id
      const text = textOf(message?.content)
      if (text !== '') row.text = text
      const images = imagesOf(message?.content)
      if (images.length > 0) row.images = images
      row.streaming = false
      state._turnLastAssistant = row
      state._streaming = undefined
      // Seal the step's reasoning row (one per step; UI folds at turn end).
      if (state._reasoning !== undefined) {
        state._reasoning.streaming = false
        state._reasoning = undefined
      }
      closeTextSegment(state)
      if (data.usage !== undefined) {
        applyUsage(state, data.usage, wire, {
          turn: typeof data.turn === 'number' ? data.turn : undefined,
          step: typeof data.step === 'number' ? data.step : undefined,
        })
      }
      break
    }

    case 'tool/call': {
      closeTextSegment(state)
      const name = typeof data.name === 'string' ? data.name : '?'
      // ask_user_question renders via the (future) question surface, not a card.
      if (name === 'ask_user_question') break
      const callId = typeof data.callId === 'string' ? data.callId : ''
      const argsFull = argsToString(data.arguments)
      const row = pushRow(state, { kind: 'tool', text: '', seq, time })
      row.tool = {
        callId,
        name,
        argsText: preview(argsFull, ARGS_PREVIEW_LIMIT),
        argsFull,
        status: 'running',
      }
      if (callId !== '') state._toolCards.set(callId, row)
      if (callId !== '') state._toolRows.set(callId, row)
      break
    }

    case 'tool/result': {
      const message = data.message as
        | { source?: { callId?: unknown }; content?: unknown }
        | undefined
      const callId = message?.source?.callId
      const row = typeof callId === 'string' ? state._toolCards.get(callId) : undefined
      if (row === undefined || row.tool === undefined) break
      const failure = data.error as { name?: unknown; code?: unknown } | undefined
      const block = Array.isArray(message?.content) ? message?.content[0] : undefined
      const inner = (block as { content?: unknown } | undefined)?.content
      const result = textOf(inner)
      if (failure !== undefined || (block as { isError?: unknown } | undefined)?.isError === true) {
        row.tool.status = 'error'
        row.tool.errorText = failure !== undefined
          ? `${String(failure.name ?? 'error')}: ${String(failure.code ?? '')}`
          : result || 'tool failed'
      } else {
        row.tool.status = 'ok'
        row.tool.resultFull = result !== '' ? result : undefined
        row.tool.resultText = result !== '' ? preview(result, RESULT_PREVIEW_LIMIT) : undefined
        const view = row.tool.presentation
        const produced = view?.card === 'diff' || (view?.card === 'generic' && view.kind === 'edit')
          ? (view.locations ?? []).map((location) => location.path)
          : []
        for (const path of produced) {
          if (!state._turnProduced.includes(path)) state._turnProduced.push(path)
        }
      }
      if (typeof callId === 'string') state._toolCards.delete(callId)
      break
    }

    case 'turn/start': {
      state.working = true
      state.error = undefined
      state._tps.turnOutputTokens = 0
      state._tps.generationMs = 0
      state._tps.segmentStart = undefined
      state._tps.lastTextTime = undefined
      state.metrics.tpsStatus = 'streaming'
      state._turnProduced = []
      state._turnLastAssistant = undefined
      state._turnNumber += 1
      state._turnStartTime = time
      state._turnFirstTextTime = undefined
      state._turnEndSeq = undefined
      state._turnUserSeq = state._lastUserSeq
      // Current-context composition is unknown until this request's usage
      // arrives; the window may already be known from request/context.
      state.metrics.context = {
        status: 'unknown',
        ...(numField(state.metrics.contextWindow) !== undefined
          ? { window: state.metrics.contextWindow }
          : {}),
      }
      break
    }

    case 'turn/end': {
      settleStreaming(state)
      closeTextSegment(state)
      state.working = false
      if (typeof seq === 'number') state._turnEndSeq = seq
      const reason = data.reason as
        | { kind?: unknown; error?: { message?: unknown } }
        | undefined
      const kind = reason?.kind
      for (const row of state._workflows.values()) {
        if (row.workflow?.status !== 'running') continue
        row.workflow.status = 'interrupted'
        for (const member of row.workflow.members) {
          if (member.status === 'running') member.status = 'interrupted'
        }
      }
      if (kind === 'completed' && state._turnProduced.length > 0 && state._turnLastAssistant !== undefined) {
        state._turnLastAssistant.deliverables = [...state._turnProduced]
      }
      if (reason !== undefined && reason !== null) {
        if (kind === 'error') {
          const message = reason.error?.message
          state.error = typeof message === 'string' ? message : 'turn ended with an error'
          pushRow(state, { kind: 'notice', text: `turn error · ${state.error}`, seq })
        } else if (kind === 'aborted' || kind === 'interrupted') {
          pushRow(state, { kind: 'interrupt', text: 'Interrupted', seq })
        }
      }

      if (state._turnLastAssistant !== undefined && kind === 'completed') {
        const tps = state._tps.turnOutputTokens > 0 && state._tps.generationMs > 0
          ? (state._tps.turnOutputTokens * 1000) / state._tps.generationMs
          : undefined
        state._turnLastAssistant.turn = {
          number: state._turnNumber,
          ...(state._turnStartTime !== undefined ? { startedAt: state._turnStartTime } : {}),
          ...(time !== undefined ? { endedAt: time } : {}),
          ...(state._turnStartTime !== undefined && time !== undefined
            ? { durationMs: Math.max(0, time - state._turnStartTime) }
            : {}),
          ...(state._tps.turnOutputTokens > 0 ? { outputTokens: state._tps.turnOutputTokens } : {}),
          ...(tps !== undefined ? { tps } : {}),
          ...(state._turnFirstTextTime !== undefined && state._turnStartTime !== undefined
            ? { ttftMs: Math.max(0, state._turnFirstTextTime - state._turnStartTime) }
            : {}),
          ...(state._turnEndSeq !== undefined ? { endSeq: state._turnEndSeq } : {}),
          ...(state._turnUserSeq !== undefined ? { userSeq: state._turnUserSeq } : {}),
        }
      }

      // Only a COMPLETED turn with real output tokens and a positive,
      // measured generation interval may produce a TPS number. Error/aborted
      // turns and token-less streams stay unknown — never a fabricated rate.
      if (
        kind === 'completed' &&
        state._tps.turnOutputTokens > 0 &&
        state._tps.generationMs > 0
      ) {
        state.metrics.tpsLast = (state._tps.turnOutputTokens * 1000) / state._tps.generationMs
        state.metrics.tpsStatus = 'measured'
      } else if (kind === 'error' || kind === 'aborted' || kind === 'interrupted') {
        state.metrics.tpsLast = undefined
        state.metrics.tpsStatus = 'error'
      } else {
        state.metrics.tpsLast = undefined
        state.metrics.tpsStatus = 'unknown'
      }
      break
    }

    case 'request/header': {
      const config = (data.header as { config?: Record<string, unknown> } | undefined)?.config
      if (config !== undefined && config !== null) {
        if (typeof config.model === 'string') state.metrics.model = config.model
        if (typeof config.provider === 'string') state.metrics.provider = config.provider
        if (typeof config.reasoningEffort === 'string') {
          state.metrics.reasoningEffort = config.reasoningEffort
        }
      }
      // New request: the previous usage snapshot no longer describes THIS
      // request's context until its usage event lands.
      state.metrics.context = {
        status: 'unknown',
        ...(numField(state.metrics.contextWindow) !== undefined
          ? { window: state.metrics.contextWindow }
          : {}),
      }
      break
    }

    case 'request/context': {
      if (typeof data.contextWindow === 'number') state.metrics.contextWindow = data.contextWindow
      if (typeof data.model === 'string') state.metrics.model = data.model
      if (typeof data.provider === 'string') state.metrics.provider = data.provider
      const contextWindow = numField(data.contextWindow)
      state.metrics.context = {
        status: 'unknown',
        ...(contextWindow !== undefined ? { window: contextWindow } : {}),
      }
      break
    }

    case 'compaction/summary':
    case 'compaction/start':
      // Compact changes the current composition/window semantics; wait for
      // the next usage snapshot instead of reusing the old one.
      state.metrics.context = {
        status: 'unknown',
        ...(numField(state.metrics.contextWindow) !== undefined
          ? { window: state.metrics.contextWindow }
          : {}),
      }
      break

    case 'session/title': {
      if (typeof data.title === 'string' && data.title !== '') state.title = data.title
      break
    }

    case 'todo/write': {
      if (!Array.isArray(data.todos)) break
      state.todos = data.todos.flatMap((item): TranscriptTodo[] => {
        if (item === null || typeof item !== 'object') return []
        const content = (item as { content?: unknown }).content
        const status = (item as { status?: unknown }).status
        if (
          typeof content !== 'string' ||
          (status !== 'pending' && status !== 'in_progress' && status !== 'completed')
        ) return []
        return [{ content, status }]
      })
      break
    }

    case 'goal/change': {
      if (data.operation === 'clear') {
        state.goal = undefined
        break
      }
      const goal = data.goal as Record<string, unknown> | undefined
      const blockedReason = goal?.blockedReason as Record<string, unknown> | undefined
      if (
        goal === undefined ||
        typeof goal.id !== 'string' ||
        typeof goal.revision !== 'number' ||
        typeof goal.objective !== 'string' ||
        (goal.phase !== 'active' && goal.phase !== 'paused' && goal.phase !== 'blocked' && goal.phase !== 'complete') ||
        typeof goal.maxGoalRounds !== 'number'
      ) break
      state.goal = {
        id: goal.id,
        revision: goal.revision,
        objective: goal.objective,
        phase: goal.phase,
        maxGoalRounds: goal.maxGoalRounds,
        roundsStarted: typeof data.roundsStarted === 'number' ? data.roundsStarted : 0,
        ...(blockedReason !== undefined && typeof blockedReason.code === 'string' && typeof blockedReason.message === 'string'
          ? { blockedReason: { code: blockedReason.code, message: blockedReason.message } }
          : {}),
      }
      break
    }

    case 'plan/mode': {
      if (typeof data.active === 'boolean') state.planMode = data.active
      break
    }

    case 'permission/preset': {
      if (typeof data.preset === 'string') state.permission.preset = data.preset
      break
    }

    case 'sandbox/mode': {
      if (typeof data.mode === 'string') state.permission.sandbox = data.mode
      break
    }

    case 'approval/policy': {
      if (typeof data.policy === 'string') state.permission.approval = data.policy
      break
    }

    case 'tool-workflow/run-start': {
      if (typeof data.runId !== 'string' || typeof data.name !== 'string') break
      const row = pushRow(state, { kind: 'workflow', text: '', seq, time })
      row.workflow = { runId: data.runId, name: data.name, status: 'running', members: [] }
      state._workflows.set(data.runId, row)
      break
    }

    case 'tool-workflow/agent-start': {
      if (typeof data.runId !== 'string' || typeof data.seq !== 'number' || typeof data.label !== 'string' || typeof data.childId !== 'string') break
      const workflow = state._workflows.get(data.runId)?.workflow
      if (workflow === undefined) break
      workflow.members.push({
        seq: data.seq,
        label: data.label,
        ...(typeof data.phase === 'string' ? { phase: data.phase } : {}),
        childId: data.childId,
        status: 'running',
      })
      break
    }

    case 'tool-workflow/agent-end': {
      if (typeof data.runId !== 'string' || typeof data.seq !== 'number') break
      const member = state._workflows.get(data.runId)?.workflow?.members.find((item) => item.seq === data.seq)
      if (member === undefined) break
      if (data.outcome === 'completed' || data.outcome === 'failed' || data.outcome === 'cancelled') member.status = data.outcome
      break
    }

    case 'tool-workflow/run-end': {
      if (typeof data.runId !== 'string') break
      const workflow = state._workflows.get(data.runId)?.workflow
      if (workflow === undefined) break
      workflow.status = data.stopReason === 'completed' ? 'completed' : data.stopReason === 'cancelled' ? 'cancelled' : 'failed'
      for (const member of workflow.members) {
        if (member.status === 'running') member.status = workflow.status === 'cancelled' ? 'cancelled' : 'interrupted'
      }
      break
    }

    default:
      break
  }
}

/** Apply the official tool definition's replayable presentation projection.
 * It is transported separately so `session/event` remains the exact durable
 * artifact. Result views merge over the call view because result-time diff
 * presentations intentionally omit follow-along `locations`. */
export function applyToolPresentation(
  state: TranscriptState,
  callId: string,
  phase: 'call' | 'result',
  view: ToolPresentationWire,
): void {
  const row = state._toolRows.get(callId)
  if (row?.tool === undefined) return
  if (phase === 'call' || row.tool.presentation === undefined) {
    row.tool.presentation = view
    return
  }
  const previous = row.tool.presentation
  row.tool.presentation = {
    ...previous,
    ...view,
    ...(view.locations === undefined && previous.locations !== undefined
      ? { locations: previous.locations }
      : {}),
    ...(view.diffs === undefined && previous.diffs !== undefined
      ? { diffs: previous.diffs }
      : {}),
  }
}

/**
 * Merge runs of same-subtype streaming deltas into single synthetic events.
 * Replay-only optimization (TUI `coalesceReplayedEvents`): one event per token
 * makes per-chunk string growth quadratic in turn length otherwise. Live
 * events never pass through here.
 */
export function coalesceReplayedEvents(events: SessionEventWire[]): SessionEventWire[] {
  const out: SessionEventWire[] = []
  let i = 0
  while (i < events.length) {
    const head = events[i]
    const headChunk = head?.type === 'assistant/chunk' ? (head.data as { chunk?: { type?: unknown } })?.chunk : undefined
    const subtype = headChunk?.type
    if (subtype === 'text-delta' || subtype === 'reasoning-delta') {
      let text = ''
      while (i < events.length) {
        const e = events[i]
        const chunk = e?.type === 'assistant/chunk' ? (e.data as { chunk?: { type?: unknown; text?: unknown } })?.chunk : undefined
        if (chunk?.type !== subtype) break
        if (typeof chunk.text === 'string') text += chunk.text
        i++
      }
      const last = events[i - 1]
      // Preserve the FIRST and LAST delta timestamps: the reducer derives
      // TPS generation time from the text-event span.
      out.push({
        ...head,
        _tpsEndTime: typeof last?.time === 'number' ? last.time : undefined,
        data: { ...(head.data as object), chunk: { type: subtype, index: 0, text } },
      })
    } else {
      out.push(head)
      i++
    }
  }
  return out
}

/** Bulk-fold a (replayed) event list, coalescing delta runs first. */
export function foldTranscriptEvents(state: TranscriptState, events: SessionEventWire[]): void {
  for (const event of coalesceReplayedEvents(events)) applyTranscriptEvent(state, event)
}

/** Append a host-originated notice row (questionnaire summaries, lifecycle
 * messages) without inventing a fake session event. */
export function appendNoticeRow(state: TranscriptState, text: string): void {
  if (text.trim() === '') return
  state.rows.push({ id: state._nextId++, kind: 'notice', text })
}
