/**
 * Rewind boundary math — pure, no cordis, no filesystem.
 *
 * DSH fork seed requires a contiguous, balanced, COMPLETED-turn prefix from
 * seq 0. This module finds that prefix from a raw session log:
 *
 *  - anchor = `user/message` → seed ends at the nearest `turn/end` BEFORE it
 *    (so the targeted message is NOT part of the new branch, and the seed
 *    never ends in an open turn / dangling tool call / half reasoning);
 *  - anchor = `turn/end` → seed ends at that closed turn boundary.
 *
 * The original session log is never modified; callers only receive a slice.
 */
import type { SessionEventWire } from '@dsh-cc/core'

export type RewindBoundaryResult =
  | {
      ok: true
      /** Prefix accepted as the official CreateAgentOptions.seed. */
      seed: SessionEventWire[]
      /** Inclusive last seq copied into the seed. */
      endSeq: number
      anchorType: 'user/message' | 'turn/end'
    }
  | {
      ok: false
      reason: 'invalid-seq' | 'missing-event' | 'invalid-anchor' | 'no-closed-turn-before' | 'unbalanced-seed'
      detail: string
    }

function toolCallId(event: SessionEventWire): string | undefined {
  const data = (event.data ?? {}) as Record<string, unknown>
  const direct = data.callId
  if (typeof direct === 'string') return direct
  const message = data.message as { source?: { callId?: unknown } } | undefined
  const id = message?.source?.callId
  return typeof id === 'string' ? id : undefined
}

/**
 * Compute the balanced completed-turn prefix for a rewind anchor.
 * @param events raw session log, ascending seq, contiguous from 0.
 * @param targetSeq user/message or turn/end event seq.
 */
export function findRewindBoundary(
  events: readonly SessionEventWire[],
  targetSeq: number,
): RewindBoundaryResult {
  if (!Number.isInteger(targetSeq) || targetSeq < 0) {
    return { ok: false, reason: 'invalid-seq', detail: `seq 必须是非负整数，收到 ${targetSeq}` }
  }
  const targetIndex = events.findIndex((event) => event.seq === targetSeq)
  if (targetIndex === -1) {
    return { ok: false, reason: 'missing-event', detail: `会话中不存在 seq=${targetSeq} 的事件` }
  }
  const target = events[targetIndex]!

  let endSeq: number
  let anchorType: 'user/message' | 'turn/end'
  if (target.type === 'turn/end') {
    endSeq = targetSeq
    anchorType = 'turn/end'
  } else if (target.type === 'user/message') {
    const previousTurnEnd = [...events.slice(0, targetIndex)]
      .reverse()
      .find((event) => event.type === 'turn/end')
    if (previousTurnEnd === undefined || typeof previousTurnEnd.seq !== 'number') {
      return {
        ok: false,
        reason: 'no-closed-turn-before',
        detail: `seq=${targetSeq} 的用户消息之前没有已闭合回合，无法形成安全 seed`,
      }
    }
    endSeq = previousTurnEnd.seq
    anchorType = 'user/message'
  } else {
    return {
      ok: false,
      reason: 'invalid-anchor',
      detail: `seq=${targetSeq} 是 ${target.type}，只允许 user/message 或 turn/end`,
    }
  }

  const endIndex = events.findIndex((event) => event.seq === endSeq)
  if (endIndex === -1) {
    return { ok: false, reason: 'missing-event', detail: `seed 边界 seq=${endSeq} 不存在` }
  }
  const seed = events.slice(0, endIndex + 1)

  if (seed.length === 0 || seed[0]!.seq !== 0) {
    return { ok: false, reason: 'unbalanced-seed', detail: 'seed 不是从 seq=0 开始的连续前缀' }
  }
  for (let i = 1; i < seed.length; i++) {
    const previous = seed[i - 1]!.seq
    const current = seed[i]!.seq
    if (typeof previous !== 'number' || typeof current !== 'number' || current !== previous + 1) {
      return { ok: false, reason: 'unbalanced-seed', detail: `seed 在 seq=${String(current)} 处不连续` }
    }
  }

  let openTurns = 0
  const openToolCalls = new Set<string>()
  for (const event of seed) {
    if (event.type === 'turn/start') openTurns += 1
    else if (event.type === 'turn/end') openTurns -= 1
    else if (event.type === 'tool/call') {
      const id = toolCallId(event)
      if (id !== undefined) openToolCalls.add(id)
    } else if (event.type === 'tool/result') {
      const id = toolCallId(event)
      if (id !== undefined) openToolCalls.delete(id)
    }
  }
  if (openTurns !== 0 || openToolCalls.size > 0) {
    return {
      ok: false,
      reason: 'unbalanced-seed',
      detail: `seed 不是平衡的已闭合回合（openTurns=${openTurns}, openToolCalls=${openToolCalls.size}）`,
    }
  }

  return { ok: true, seed, endSeq, anchorType }
}
