import { useMemo, useState } from 'react'
import { store } from '../store'

export function TrajectoryPanel() {
  const [query, setQuery] = useState('')
  const events = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const filtered = needle === '' ? store.rawEvents : store.rawEvents.filter((event) => event.type.toLowerCase().includes(needle) || JSON.stringify(event.data ?? '').toLowerCase().includes(needle))
    return filtered.slice(-1000).reverse()
  }, [store.rawEvents.length, query])
  if (!store.trajectoryOpen) return null
  return (
    <aside className="trajectory-panel" aria-label="会话轨迹">
      <header><div><strong>Trajectory</strong><span>{store.rawEvents.length} 个原始事件</span></div><button type="button" onClick={store.toggleTrajectory}>×</button></header>
      <label><span>⌕</span><input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="筛选事件类型或内容" /></label>
      <div className="trajectory-list">
        {events.map((event, index) => <details key={`${String(event.seq ?? 'x')}:${index}`}>
          <summary><code>{typeof event.seq === 'number' ? event.seq : '—'}</code><strong>{event.type}</strong><time>{typeof event.time === 'number' ? new Date(event.time).toLocaleTimeString() : ''}</time></summary>
          <pre>{JSON.stringify(event, null, 2)}</pre>
        </details>)}
        {events.length === 0 ? <div className="sidebar-empty">没有匹配事件</div> : null}
      </div>
      {store.rawEvents.length > 1000 ? <footer>为保证长会话性能，当前最多渲染最近 1000 条匹配事件。</footer> : null}
    </aside>
  )
}
