import { useState } from 'react'
import { store } from '../store'

export function Composer() {
  const [text, setText] = useState('')
  const working = store.state.working
  const locked = store.locked !== null

  const send = () => {
    if (locked) return
    const trimmed = text.trim()
    if (trimmed === '') return
    store.send(trimmed)
    setText('')
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  }

  return (
    <footer className="composer">
      <textarea
        rows={2}
        disabled={locked}
        placeholder={locked ? '会话已被占用 — 关闭占用窗口后重试' : '发消息…（Enter 发送，Shift+Enter 换行）'}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="composer-actions">
        <button className="btn btn-ghost" onClick={() => store.cancel()} disabled={!working || locked} title="中断当前回合">
          停止
        </button>
        <button className="btn btn-primary" onClick={send} disabled={locked} title="发送">
          发送
        </button>
      </div>
    </footer>
  )
}
