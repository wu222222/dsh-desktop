import { useMemo } from 'react'
import type { TranscriptRow } from '@dsh-cc/core'
import { renderMarkdown } from '../markdown'
import { store } from '../store'

export function RowView({ row }: { row: TranscriptRow }) {
  switch (row.kind) {
    case 'user':
      return (
        <div className="row user">
          <span className="user-text">{row.text}</span>
          {typeof row.seq === 'number' && store.preview === null ? (
            <button
              type="button"
              className="rewind-btn"
              title={`/rewind ${row.seq} — 从该消息之前最近的已闭合回合创建新分支`}
              onClick={() => store.runCommand(`/rewind ${row.seq}`)}
            >
              ↶
            </button>
          ) : null}
        </div>
      )
    case 'assistant':
      return <AssistantRow row={row} />
    case 'reasoning':
      return <ReasoningBlock row={row} />
    case 'tool':
      return <ToolCard row={row} />
    case 'notice':
      return <div className="row notice">{row.text}</div>
    case 'interrupt':
      return <div className="row notice interrupt">{row.text}</div>
    default:
      return null
  }
}

function AssistantRow({ row }: { row: TranscriptRow }) {
  // Memo on the text so settled rows skip re-parsing during unrelated bumps.
  const html = useMemo(() => renderMarkdown(row.text), [row.text])
  return (
    <div className="row assistant">
      <div className="md" dangerouslySetInnerHTML={{ __html: html }} />
      {row.streaming ? <span className="caret" /> : null}
    </div>
  )
}

function ReasoningBlock({ row }: { row: TranscriptRow }) {
  return (
    <details className="row reasoning" open={row.streaming === true}>
      <summary>∴ Thinking{row.streaming ? '…' : ''}</summary>
      <div className="reasoning-body">{row.text}</div>
    </details>
  )
}

function ToolCard({ row }: { row: TranscriptRow }) {
  const tool = row.tool
  if (tool === undefined) return null
  const icon = tool.status === 'running' ? '…' : tool.status === 'ok' ? '✓' : '✗'
  return (
    <details className={`row tool tool-${tool.status}`}>
      <summary>
        <span className="tool-icon">{icon}</span> {tool.name}{' '}
        <span className="tool-args">{tool.argsText}</span>
      </summary>
      {tool.resultFull ? <pre className="tool-result">{tool.resultFull}</pre> : null}
      {tool.errorText ? <div className="tool-error">{tool.errorText}</div> : null}
    </details>
  )
}
