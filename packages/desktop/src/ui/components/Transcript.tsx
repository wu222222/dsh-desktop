import { useEffect, useRef } from 'react'
import { store } from '../store'
import { RowView } from './rows'

export function Transcript() {
  const ref = useRef<HTMLDivElement>(null)
  const version = store.version

  // Keep the newest row in view as content streams in.
  useEffect(() => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
  }, [version])

  const rows = store.state.rows
  return (
    <main className="transcript" ref={ref} aria-live="polite">
      {rows.length === 0 ? (
        <div className="notice">
          {store.status === 'booting'
            ? '等待 Agent Host 启动（cordis 树 boot 中）…'
            : '会话已就绪 — 在下方输入消息，开始对话'}
        </div>
      ) : null}
      {rows.map((row) => (
        <RowView key={row.id} row={row} />
      ))}
      {store.fatalError !== '' ? <div className="row error">{store.fatalError}</div> : null}
    </main>
  )
}
