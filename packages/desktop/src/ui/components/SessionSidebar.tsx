import { useEffect, useState } from 'react'
import { store, type SessionSource } from '../store'

function formatDate(epochMs: number): string {
  const d = new Date(epochMs)
  const today = d.toDateString() === new Date().toDateString()
  return today
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: '2-digit', day: '2-digit' })
}

const FILTERS: Array<{ id: SessionSource; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'desktop', label: 'Desktop' },
  { id: 'dsh-web', label: 'DSH Web' },
]

export function SessionSidebar() {
  const [query, setQuery] = useState(store.sessionsQuery)

  useEffect(() => {
    if (store.sidebarOpen && store.sessions.length === 0) store.requestSessions(0, '', store.sessionsSource)
  }, [])

  useEffect(() => {
    if (!store.sidebarOpen) return
    const timer = setTimeout(() => {
      if (query !== store.sessionsQuery) store.requestSessions(0, query, store.sessionsSource)
    }, 250)
    return () => clearTimeout(timer)
  }, [query, store.sidebarOpen])

  if (!store.sidebarOpen) return null

  const pageCount = Math.max(1, Math.ceil(store.sessionsTotal / store.sessionsLimit))
  const currentPage = Math.floor(store.sessionsOffset / store.sessionsLimit) + 1

  return (
    <aside className="session-sidebar" aria-label="会话导航">
      <div className="sidebar-brand">
        <div className="brand-mark" aria-hidden="true">D</div>
        <div>
          <strong>DeepSeek Harness</strong>
          <span>Desktop workspace</span>
        </div>
        <button type="button" className="icon-btn sidebar-close" onClick={store.toggleSidebar} aria-label="收起侧栏">‹</button>
      </div>

      <button type="button" className="new-chat" onClick={() => store.runCommand('/new')}>
        <span>＋</span><strong>新建会话</strong><kbd>Ctrl N</kbd>
      </button>

      <div className="sidebar-section-label"><span>会话</span><span>{store.sessionsTotal}</span></div>
      <div className="source-tabs" role="tablist" aria-label="会话来源">
        {FILTERS.map((filter) => (
          <button
            type="button"
            role="tab"
            aria-selected={store.sessionsSource === filter.id}
            key={filter.id}
            className={store.sessionsSource === filter.id ? 'active' : ''}
            onClick={() => store.requestSessions(0, query, filter.id)}
          >
            {filter.label}
          </button>
        ))}
      </div>

      <label className="sidebar-search">
        <span aria-hidden="true">⌕</span>
        <input
          type="search"
          placeholder="搜索会话或目录"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>

      <div className="sidebar-list">
        {store.sessionsError ? <div className="sidebar-error">{store.sessionsError}</div> : null}
        {store.sessionsLoading ? <div className="sidebar-empty"><span className="spinner" />正在读取会话…</div> : null}
        {!store.sessionsLoading && !store.sessionsError && store.sessions.length === 0 ? (
          <div className="sidebar-empty">没有匹配的会话</div>
        ) : null}
        {store.sessions.map((session) => {
          const isPreview = store.preview?.sessionId === session.sessionId && session.source === 'dsh-web'
          const isCurrent = store.preview === null && session.sessionId === store.sessionId && session.source === 'desktop'
          return (
            <button
              type="button"
              key={`${session.source}:${session.sessionId}`}
              className={`sidebar-item${isCurrent || isPreview ? ' current' : ''}`}
              onClick={() => store.openSession(session)}
            >
              <span className="session-source-icon" data-source={session.source} aria-hidden="true">
                {session.source === 'dsh-web' ? 'W' : 'D'}
              </span>
              <span className="session-copy">
                <span className="sidebar-item-title">{session.title ?? `会话 ${session.sessionId.slice(0, 8)}`}</span>
                <span className="sidebar-item-meta">{session.cwd ?? session.sessionId}</span>
              </span>
              <span className="session-time">{formatDate(session.createdAt)}</span>
              {(isCurrent || isPreview) ? <span className="active-dot" /> : null}
            </button>
          )
        })}
      </div>

      <div className="sidebar-pager">
        <button type="button" disabled={currentPage <= 1 || store.sessionsLoading} onClick={() => store.requestSessions(store.sessionsOffset - store.sessionsLimit, query)}>←</button>
        <span>{currentPage} / {pageCount}</span>
        <button type="button" disabled={currentPage >= pageCount || store.sessionsLoading} onClick={() => store.requestSessions(store.sessionsOffset + store.sessionsLimit, query)}>→</button>
      </div>

      <button type="button" className="sidebar-settings" onClick={store.toggleProviders}>
        <span>⚙</span><span>模型与服务商</span><span>›</span>
      </button>
    </aside>
  )
}
