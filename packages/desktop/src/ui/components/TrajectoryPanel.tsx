import { useEffect, useMemo, useState } from 'react'
import type { SessionEventWire } from '@dsh-cc/core'
import { store } from '../store'

interface TrajectorySection {
  key: string
  label: string
  startTime?: number
  endTime?: number
  events: SessionEventWire[]
}

function eventTime(event: SessionEventWire): number | undefined {
  return typeof event.time === 'number' ? event.time : undefined
}

function buildSections(events: SessionEventWire[]): TrajectorySection[] {
  const sections: TrajectorySection[] = []
  let current: TrajectorySection | undefined
  let turnNumber = 0

  const startSection = (label: string, time?: number): TrajectorySection => {
    const section: TrajectorySection = {
      key: `${label}-${sections.length}-${turnNumber}`,
      label,
      ...(time !== undefined ? { startTime: time } : {}),
      events: [],
    }
    sections.push(section)
    current = section
    return section
  }

  for (const event of events) {
    const time = eventTime(event)
    if (event.type === 'turn/start') {
      turnNumber += 1
      const section = startSection(`回合 ${turnNumber}`, time)
      section.events.push(event)
    } else if (event.type === 'turn/end') {
      if (current === undefined || !current.label.startsWith('回合')) {
        current = startSection('Between turns', time)
      }
      current.events.push(event)
      current.endTime = time
      current = startSection('Between turns', time)
    } else {
      if (current === undefined) current = startSection('前言', time)
      current.events.push(event)
      if (current.startTime === undefined) current.startTime = time
      current.endTime = time
    }
  }

  return sections.filter((section) => section.events.length > 0)
}

function eventSummary(event: SessionEventWire): string {
  const data = (event.data ?? {}) as Record<string, unknown>
  if (event.type === 'user/message' || event.type === 'assistant/message') {
    const content = event.type === 'user/message'
      ? data.content
      : (data.message as { content?: unknown } | undefined)?.content
    if (Array.isArray(content)) {
      const text = content
        .filter((block): block is { type?: unknown; text?: unknown } => block !== null && typeof block === 'object')
        .map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
        .join('')
      return text.slice(0, 60)
    }
  }
  if (event.type === 'tool/call') return String(data.name ?? '')
  if (event.type === 'tool/result') {
    const message = data.message as { source?: { callId?: unknown } } | undefined
    return String(message?.source?.callId ?? '')
  }
  return ''
}

export function TrajectoryPanel() {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<SessionEventWire | null>(null)
  const [visibleCount, setVisibleCount] = useState(200)

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (needle === '') return store.rawEvents
    return store.rawEvents.filter((event) => {
      if (event.type.toLowerCase().includes(needle)) return true
      try {
        return JSON.stringify(event.data ?? '').toLowerCase().includes(needle)
      } catch {
        return false
      }
    })
  }, [store.rawEvents, query])

  const visible = useMemo(() => filtered.slice(-visibleCount), [filtered, visibleCount])
  const sections = useMemo(() => buildSections(visible), [visible])

  useEffect(() => {
    if (!store.trajectoryOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') store.toggleTrajectory()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [store.trajectoryOpen])

  if (!store.trajectoryOpen) return null

  return (
    <aside className="trajectory-panel" aria-label="会话轨迹">
      <header>
        <div><strong>Trajectory</strong><span>{store.rawEvents.length} 个原始事件</span></div>
        <button type="button" onClick={store.toggleTrajectory}>×</button>
      </header>
      <label><span>⌕</span><input autoFocus value={query} onChange={(e) => { setQuery(e.target.value); setVisibleCount(200) }} placeholder="筛选事件类型或内容" /></label>
      <div className="trajectory-body">
        <div className="trajectory-list">
          {sections.map((section) => (
            <section className="trajectory-section" key={section.key}>
              <header className="trajectory-section-head">
                <strong>{section.label}</strong>
                <span>{section.events.length} 个事件</span>
              </header>
              {section.events.map((event, index) => {
                const summary = eventSummary(event)
                return (
                  <button
                    type="button"
                    key={`${String(event.seq ?? section.key)}:${index}`}
                    className={`trajectory-event${selected === event ? ' selected' : ''}`}
                    onClick={() => setSelected(event)}
                  >
                    <code>{typeof event.seq === 'number' ? event.seq : '—'}</code>
                    <span className="trajectory-event-copy">
                      <strong>{event.type}</strong>
                      {summary ? <small>{summary}</small> : null}
                    </span>
                    <time>{typeof event.time === 'number' ? new Date(event.time).toLocaleTimeString() : ''}</time>
                  </button>
                )
              })}
            </section>
          ))}
          {sections.length === 0 ? <div className="sidebar-empty">没有匹配事件</div> : null}
        </div>
        {selected !== null ? (
          <div className="trajectory-inspector">
            <header>
              <div><strong>事件检查器</strong><span>{selected.type} · seq {typeof selected.seq === 'number' ? selected.seq : '—'}</span></div>
              <button type="button" onClick={() => setSelected(null)}>×</button>
            </header>
            <pre>{JSON.stringify(selected, null, 2)}</pre>
          </div>
        ) : null}
      </div>
      {filtered.length > visibleCount ? (
        <footer>
          <button type="button" onClick={() => setVisibleCount((count) => count + 200)}>加载更早</button>
          <span>显示最近 {Math.min(visibleCount, filtered.length)} / {filtered.length} 条</span>
        </footer>
      ) : null}
    </aside>
  )
}
