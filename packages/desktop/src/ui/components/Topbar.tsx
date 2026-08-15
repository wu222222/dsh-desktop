import { store } from '../store'

const STATUS_LABEL: Record<string, string> = {
  booting: 'booting…',
  idle: 'idle',
  working: 'working…',
  locked: 'locked',
  error: 'error',
}

function fmtTok(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k'
  return String(n)
}

export function Topbar() {
  const m = store.state.metrics
  const used = m.lastUsage
    ? (m.lastUsage.inputTokens ?? 0) + (m.lastUsage.cacheReadTokens ?? 0) + (m.lastUsage.cacheWriteTokens ?? 0)
    : 0
  const title = store.state.title || (store.sessionId ? store.sessionId.slice(0, 8) + '…' : '')

  return (
    <header className="topbar">
      <div className="brand">
        <span className="whale">🐋</span>
        <span className="brand-name">
          DEEPSEEK HARNESS <em>· desktop</em>
        </span>
      </div>
      <div className="metrics">
        {m.model ? <span className="metric">{m.model}</span> : null}
        {m.reasoningEffort ? <span className="metric">effort {m.reasoningEffort}</span> : null}
        {m.contextWindow != null && used > 0 ? (
          <span className="metric">
            ctx {fmtTok(used)}/{fmtTok(m.contextWindow)}
          </span>
        ) : null}
        {m.totalOutputTokens > 0 ? (
          <span className="metric">
            ↑{fmtTok(m.totalInputTokens)} ↓{fmtTok(m.totalOutputTokens)}
          </span>
        ) : null}
      </div>
      <div className="status">
        <button type="button" className="btn btn-ghost sidebar-toggle" onClick={() => store.toggleSidebar()} title="会话历史">
          会话
        </button>
        <span className={`pill pill-${store.status}`}>{STATUS_LABEL[store.status] ?? store.status}</span>
        <span className="session-label" title={store.sessionId}>{title}</span>
      </div>
    </header>
  )
}
