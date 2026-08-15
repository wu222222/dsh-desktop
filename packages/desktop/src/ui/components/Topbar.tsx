import { store } from '../store'
import { ContextBar, TpsBadge } from './StatusMetrics'

const STATUS_LABEL: Record<string, string> = {
  booting: 'booting…',
  idle: 'idle',
  working: 'working…',
  locked: 'locked',
  error: 'error',
}

export function Topbar() {
  const m = store.state.metrics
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
        <ContextBar />
        <TpsBadge />
        {m.totalOutputTokens > 0 ? (
          <span className="metric">
            ↑{m.totalInputTokens >= 1_000 ? (m.totalInputTokens / 1_000).toFixed(1) + 'k' : m.totalInputTokens} ↓{m.totalOutputTokens >= 1_000 ? (m.totalOutputTokens / 1_000).toFixed(1) + 'k' : m.totalOutputTokens}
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
