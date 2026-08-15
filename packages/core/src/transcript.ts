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

import type { SessionEventWire } from './bridge.js'

/** Per-request token usage (LLM-layer shape). Counts are disjoint: inputTokens
 * is uncached input only; context occupancy ≈ input + cacheRead + cacheWrite. */
export interface RequestUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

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
}

export type TranscriptRowKind =
  | 'user'
  | 'assistant'
  | 'reasoning'
  | 'tool'
  | 'notice'
  | 'interrupt'

/** One rendered transcript row. */
export interface TranscriptRow {
  id: number
  kind: TranscriptRowKind
  text: string
  /** True while an assistant/reasoning row is still streaming chunks. */
  streaming?: boolean
  /** Present on `tool` rows. */
  tool?: ToolCardState
  /** Source session-event seq (log-derived rows). */
  seq?: number
  /** Event wall-clock time (ms). */
  time?: number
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
}

export interface TranscriptState {
  rows: TranscriptRow[]
  working: boolean
  metrics: TranscriptMetrics
  title?: string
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
}

const ARGS_PREVIEW_LIMIT = 160
const RESULT_PREVIEW_LIMIT = 240

export function createTranscriptState(): TranscriptState {
  return {
    rows: [],
    working: false,
    metrics: { totalInputTokens: 0, totalOutputTokens: 0 },
    title: undefined,
    error: undefined,
    _nextId: 1,
    _streaming: undefined,
    _reasoning: undefined,
    _toolCards: new Map(),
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

function applyUsage(state: TranscriptState, usage: unknown): void {
  if (usage === null || typeof usage !== 'object') return
  const u = usage as Partial<RequestUsage>
  state.metrics.totalInputTokens += u.inputTokens ?? 0
  state.metrics.totalOutputTokens += u.outputTokens ?? 0
  state.metrics.lastUsage = {
    inputTokens: u.inputTokens ?? 0,
    outputTokens: u.outputTokens ?? 0,
    cacheReadTokens: u.cacheReadTokens ?? 0,
    cacheWriteTokens: u.cacheWriteTokens ?? 0,
    reasoningTokens: u.reasoningTokens ?? 0,
  }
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
      if (text !== '') pushRow(state, { kind: 'user', text, seq, time })
      break
    }

    case 'assistant/chunk': {
      const chunk = data.chunk as
        | { type?: unknown; text?: unknown; usage?: unknown }
        | undefined
      if (chunk === undefined || chunk === null) break
      if (chunk.type === 'text-delta') {
        if (typeof chunk.text === 'string' && chunk.text !== '') {
          ensureStreaming(state, seq).text += chunk.text
        }
      } else if (chunk.type === 'reasoning-delta') {
        if (typeof chunk.text === 'string' && chunk.text !== '') {
          ensureReasoning(state, seq).text += chunk.text
        }
      } else if (chunk.type === 'usage') {
        applyUsage(state, chunk.usage)
      }
      // block-start / block-end / tool-call-delta / finish are intentionally
      // ignored: usage rides assistant/message (and the usage chunk above),
      // tool calls arrive as first-class tool/call events.
      break
    }

    case 'assistant/message': {
      // Authoritative settled text overwrites the streamed accumulation.
      const message = data.message as { content?: unknown } | undefined
      const row = ensureStreaming(state, seq)
      row.time = time
      const text = textOf(message?.content)
      if (text !== '') row.text = text
      row.streaming = false
      state._streaming = undefined
      // Seal the step's reasoning row (one per step; UI folds at turn end).
      if (state._reasoning !== undefined) {
        state._reasoning.streaming = false
        state._reasoning = undefined
      }
      if (data.usage !== undefined) applyUsage(state, data.usage)
      break
    }

    case 'tool/call': {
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
      if (failure !== undefined) {
        row.tool.status = 'error'
        row.tool.errorText = `${String(failure.name ?? 'error')}: ${String(failure.code ?? '')}`
      } else {
        row.tool.status = 'ok'
        const block = Array.isArray(message?.content) ? message?.content[0] : undefined
        const inner = (block as { content?: unknown } | undefined)?.content
        const result = textOf(inner)
        row.tool.resultFull = result !== '' ? result : undefined
        row.tool.resultText = result !== '' ? preview(result, RESULT_PREVIEW_LIMIT) : undefined
      }
      if (typeof callId === 'string') state._toolCards.delete(callId)
      break
    }

    case 'turn/start': {
      state.working = true
      state.error = undefined
      break
    }

    case 'turn/end': {
      settleStreaming(state)
      state.working = false
      const reason = data.reason as
        | { kind?: unknown; error?: { message?: unknown } }
        | undefined
      if (reason !== undefined && reason !== null) {
        if (reason.kind === 'error') {
          const message = reason.error?.message
          state.error = typeof message === 'string' ? message : 'turn ended with an error'
          pushRow(state, { kind: 'notice', text: `turn error · ${state.error}`, seq })
        } else if (reason.kind === 'aborted' || reason.kind === 'interrupted') {
          pushRow(state, { kind: 'interrupt', text: 'Interrupted', seq })
        }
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
      break
    }

    case 'request/context': {
      if (typeof data.contextWindow === 'number') state.metrics.contextWindow = data.contextWindow
      if (typeof data.model === 'string') state.metrics.model = data.model
      if (typeof data.provider === 'string') state.metrics.provider = data.provider
      break
    }

    case 'session/title': {
      if (typeof data.title === 'string' && data.title !== '') state.title = data.title
      break
    }

    default:
      break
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
      out.push({ ...head, data: { ...(head.data as object), chunk: { type: subtype, index: 0, text } } })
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
