import { store } from '../store'

function fmt(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k'
  return String(n)
}

/**
 * Context segmented progress bar. All numbers are reducer-derived
 * (metrics.context); this component only paints. Incomplete snapshots render
 * as explicit unknowns — no percentage is fabricated.
 */
export function ContextBar() {
  const c = store.state.metrics.context
  const allKnown =
    c.status === 'known' &&
    c.window !== undefined && c.window > 0 &&
    c.inputTokens !== undefined &&
    c.cacheTokens !== undefined &&
    c.outputTokens !== undefined

  if (!allKnown) {
    const bits: string[] = []
    if (c.window !== undefined) bits.push(`win ${fmt(c.window)}`)
    if (c.inputTokens !== undefined) bits.push(`in ${fmt(c.inputTokens)}`)
    if (c.cacheTokens !== undefined) bits.push(`cache ${fmt(c.cacheTokens)}`)
    if (c.outputTokens !== undefined) bits.push(`out ${fmt(c.outputTokens)}`)
    return (
      <span className="metric context-metric" title="当前上下文快照数据不完整">
        ctx {bits.length > 0 ? bits.join(' · ') + ' · 未知' : 'unknown'}
      </span>
    )
  }

  const input = c.inputTokens!
  const cache = c.cacheTokens!
  const output = c.outputTokens!
  const window = c.window!
  const used = input + cache + output
  const free = Math.max(0, window - used)
  const total = Math.max(window, used)
  const pct = (value: number): string => `${Math.max(0, (value / total) * 100).toFixed(2)}%`
  const overflow = used > window

  return (
    <span className={`contextbar${overflow ? ' overflow' : ''}`} title={`in ${fmt(input)} · cache ${fmt(cache)} · out ${fmt(output)} · free ${fmt(free)} / ${fmt(window)}`}>
      <span className="seg seg-input" style={{ flexGrow: input || 0, flexBasis: pct(input) }} />
      <span className="seg seg-cache" style={{ flexGrow: cache || 0, flexBasis: pct(cache) }} />
      <span className="seg seg-output" style={{ flexGrow: output || 0, flexBasis: pct(output) }} />
      <span className="seg seg-free" style={{ flexGrow: free || 0, flexBasis: pct(free) }} />
      <span className="contextbar-label">
        ctx {fmt(used)}{overflow ? ' ⚠' : ''}/{fmt(window)}
      </span>
    </span>
  )
}

/** TPS readout — only measured after a completed turn; streaming is a dash. */
export function TpsBadge() {
  const { tpsLast, tpsStatus } = store.state.metrics
  if (tpsStatus === 'measured' && tpsLast !== undefined) {
    return <span className="metric tps" title="上一回合真实输出 token / 生成耗时">{tpsLast.toFixed(1)} tok/s</span>
  }
  if (tpsStatus === 'streaming') {
    return <span className="metric tps" title="流式事件无实时 token 数据，结束后显示准确 TPS">tps —</span>
  }
  return <span className="metric tps" title="当前没有可显示的 TPS">tps —</span>
}
