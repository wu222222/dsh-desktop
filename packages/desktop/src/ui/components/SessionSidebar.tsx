import { useEffect, useState } from 'react'
import { store } from '../store'

function formatDate(epochMs: number): string {
  const d = new Date(epochMs)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  return sameDay
    ? d.toLocaleTimeString()
    : d.toLocaleString()
}

export function SessionSidebar() {
  const [query, setQuery] = useState(store.sessionsQuery)

  useEffect(() => {
    if (!store.sidebarOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        store.toggleSidebar()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [store.sidebarOpen])

  // Debounce search; pagination reuses the same official Host query path.
  useEffect(() => {
    if (!store.sidebarOpen) return
    const timer = setTimeout(() => {
      if (query !== store.sessionsQuery) store.requestSessions(0, query)
    }, 250)
    return () => clearTimeout(timer)
  }, [query, store.sidebarOpen])

  if (!store.sidebarOpen) return null

  const pageCount = Math.max(1, Math.ceil(store.sessionsTotal / store.sessionsLimit))
  const currentPage = Math.floor(store.sessionsOffset / store.sessionsLimit) + 1

  return (
    <aside className="session-sidebar" role="complementary">
      <div className="sidebar-head">
        <span className="sidebar-title">会话历史</span>
        <button type="button" className="btn btn-ghost sidebar-close" onClick={() => store.toggleSidebar()}>
          ✕
        </button>
      </div>
      <div className="sidebar-search">
        <input
          type="search"
          placeholder="搜索 id / 目录 / 标题…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="sidebar-list">
        {store.sessionsError !== '' ? <div className="sidebar-error">✗ {store.sessionsError}</div> : null}
        {store.sessionsLoading ? <div className="sidebar-empty">加载中…</div> : null}
        {!store.sessionsLoading && store.sessions.length === 0 && store.sessionsError === '' ? (
          <div className="sidebar-empty">没有匹配的会话</div>
        ) : null}
        {store.sessions.map((session) => (
          <button
            type="button"
            key={session.sessionId}
            className={`sidebar-item${session.sessionId === store.sessionId ? ' current' : ''}`}
            onClick={() => store.openSession(session.sessionId)}
          >
            <span className="sidebar-item-title">
              {session.title ?? session.sessionId.slice(0, 8) + '…'}
            </span>
            <span className="sidebar-item-meta">
              {formatDate(session.createdAt)}
              {session.cwd !== undefined ? ` · ${session.cwd}` : ''}
            </span>
            <span className="sidebar-item-badges">
              {session.live ? <span className="badge badge-live">live</span> : null}
              {session.persisted ? <span className="badge badge-persisted">saved</span> : null}
              {session.sessionId === store.sessionId ? <span className="badge badge-current">当前</span> : null}
            </span>
          </button>
        ))}
      </div>
      <div className="sidebar-pager">
        <button
          type="button"
          className="btn btn-ghost"
          disabled={currentPage <= 1 || store.sessionsLoading}
          onClick={() => store.requestSessions(store.sessionsOffset - store.sessionsLimit, query)}
        >
          ← 上一页
        </button>
        <span className="sidebar-page">{currentPage} / {pageCount}</span>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={currentPage >= pageCount || store.sessionsLoading}
          onClick={() => store.requestSessions(store.sessionsOffset + store.sessionsLimit, query)}
        >
          下一页 →
        </button>
      </div>
    </aside>
  )
}
