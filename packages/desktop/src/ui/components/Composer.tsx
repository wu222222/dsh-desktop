import { useState } from 'react'
import { matchCommands, parseSlashCommand } from '@dsh-cc/core'
import { store } from '../store'

export function Composer() {
  const [text, setText] = useState('')
  const [menuIndex, setMenuIndex] = useState(0)
  const working = store.state.working
  const locked = store.locked !== null
  const readonly = store.preview !== null
  const slash = text.trimStart().startsWith('/')
  const matches = slash ? matchCommands(text) : []
  const selectedIndex = Math.min(menuIndex, Math.max(0, matches.length - 1))
  const selected = matches[selectedIndex]

  const executeSlash = (raw: string): void => {
    const parsed = parseSlashCommand(raw)
    if (!parsed.ok) {
      if (parsed.reason === 'unknown') {
        store.rejectLocalCommand(`未知命令 /${parsed.command}。可用：/help /new /resume /compact /model /rewind`)
      } else if (parsed.reason === 'missing-args') {
        store.rejectLocalCommand(`缺少参数。用法：${parsed.spec.usage}`)
      } else if (parsed.reason === 'extra-args') {
        store.rejectLocalCommand(`该命令不接受参数。用法：${parsed.spec.usage}`)
      } else {
        store.rejectLocalCommand('不是斜杠命令')
      }
      return
    }
    if (parsed.spec.id === 'help') {
      store.openHelp()
      setText('')
      return
    }
    // Commands go to the Host command executor; never to Agent.followup.
    store.runCommand(raw)
    setText('')
  }

  const runSelected = (): void => {
    if (selected === undefined) {
      executeSlash(text)
      return
    }
    const requiresArgs = selected.args.some((arg) => arg.required)
    if (!text.includes(' ') && requiresArgs) {
      // Complete the command token so the user can type the argument.
      setText(`/${selected.id} `)
      return
    }
    executeSlash(`/${selected.id}${text.includes(' ') ? text.slice(text.indexOf(' ')) : ''}`)
  }

  const clickCommand = (specId: string, hasArgs: boolean): void => {
    if (specId === 'help') {
      store.openHelp()
      setText('')
      return
    }
    if (hasArgs) {
      setText(`/${specId} `)
      return
    }
    store.runCommand(`/${specId}`)
    setText('')
  }

  const send = () => {
    if (locked || readonly) return
    if (slash) {
      executeSlash(text)
      return
    }
    const trimmed = text.trim()
    if (trimmed === '') return
    store.send(trimmed)
    setText('')
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (slash && matches.length > 0) runSelected()
      else send()
      return
    }
    if (event.key === 'Tab' && slash && matches.length > 0) {
      event.preventDefault()
      setText(`/${selected.id} `)
      return
    }
    if (event.key === 'Escape' && slash) {
      event.preventDefault()
      setText('')
      return
    }
    if (event.key === 'ArrowDown' && slash && matches.length > 1) {
      event.preventDefault()
      setMenuIndex((index) => (index + 1) % matches.length)
      return
    }
    if (event.key === 'ArrowUp' && slash && matches.length > 1) {
      event.preventDefault()
      setMenuIndex((index) => (index - 1 + matches.length) % matches.length)
    }
  }

  return (
    <footer className="composer-shell">
      <div className="composer">
      <textarea
        rows={2}
        disabled={locked || readonly}
        placeholder={readonly ? '这是 DSH Web 只读预览 — 返回 Desktop 会话后可继续对话' : locked ? '会话已被占用 — 关闭占用窗口后重试' : '向 Harness 发送消息…'}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setMenuIndex(0)
        }}
        onKeyDown={onKeyDown}
      />
      {slash && matches.length > 0 && !locked ? (
        <div className="slash-menu" role="listbox">
          {matches.map((spec, index) => (
            <button
              type="button"
              key={spec.id}
              className={`slash-item${index === selectedIndex ? ' selected' : ''}`}
              onMouseEnter={() => setMenuIndex(index)}
              onClick={() => clickCommand(spec.id, spec.args.some((arg) => arg.required))}
            >
              <span className="slash-usage">{spec.usage}</span>
              <span className="slash-summary">{spec.summary}</span>
            </button>
          ))}
          {selected !== undefined ? (
            <div className="slash-hint">
              <span>{selected.usage}</span>
              <span> · {selected.summary}</span>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="composer-actions">
        <button type="button" className="composer-model-button" onClick={store.toggleProviders} title={`${store.state.metrics.provider || ''}/${store.state.metrics.model || ''}`}>
          <span aria-hidden="true">◇</span><strong>{store.state.metrics.model || '选择模型'}</strong><span>⌄</span>
        </button>
        <span className="composer-hint">Enter 发送 · Shift Enter 换行</span>
        <button className="icon-btn stop-btn" onClick={() => store.cancel()} disabled={!working || locked || readonly} title="中断当前回合">
          ■
        </button>
        <button className="send-btn" onClick={send} disabled={locked || readonly || text.trim() === ''} title="发送">
          ↑
        </button>
      </div>
      </div>
    </footer>
  )
}
