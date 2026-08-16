import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ImageAttachmentWire, ToolDiffWire, TranscriptRow, TranscriptTurnMeta } from '@dsh-cc/core'
import { renderMarkdown } from '../markdown'
import { store } from '../store'

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Clipboard can be unavailable in restricted renderers; keep the row usable.
  }
}

function CopyButton({ text, icon = false }: { text: string; icon?: boolean }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="copy-btn"
      title={copied ? '已复制' : '复制'}
      onClick={() => {
        void copyText(text)
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1200)
      }}
    >
      {copied ? (icon ? '✓' : '已复制') : (icon ? '⧉' : '复制')}
    </button>
  )
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  return minutes < 60 ? `${minutes}m ${rest}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

function turnMetaLabel(turn: TranscriptTurnMeta): string {
  const parts: string[] = []
  if (turn.durationMs !== undefined) parts.push(`用时 ${formatDuration(turn.durationMs)}`)
  if (turn.outputTokens !== undefined) parts.push(`${formatTokens(turn.outputTokens)} tok`)
  if (turn.ttftMs !== undefined) parts.push(`首 token ${formatDuration(turn.ttftMs)}`)
  if (turn.tps !== undefined) parts.push(`${turn.tps.toFixed(1)} tok/s`)
  return parts.join(' · ')
}

export function RowView({ row }: { row: TranscriptRow }) {
  switch (row.kind) {
    case 'user':
      return (
        <div className="row user">
          <div className="message-content">
            {row.images ? <MessageImages images={row.images} align="end" /> : null}
            {row.text ? <span className="user-text">{row.text}</span> : null}
          </div>
          <div className="message-actions">
            {row.text ? <CopyButton text={row.text} icon /> : null}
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
        </div>
      )
    case 'assistant':
      return <AssistantRow row={row} />
    case 'reasoning':
      return <ReasoningBlock row={row} />
    case 'tool':
      return <ToolCard row={row} />
    case 'workflow':
      return <WorkflowCard row={row} />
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
  const feedback = row.messageId ? store.messageFeedback.get(row.messageId) : undefined
  return (
    <div className="row assistant">
      {row.images ? <MessageImages images={row.images} align="start" /> : null}
      <div className="md" dangerouslySetInnerHTML={{ __html: html }} />
      {row.streaming ? <span className="caret" /> : null}
      {row.deliverables?.length ? <ProducedFiles paths={row.deliverables} /> : null}
      <div className="message-actions">
        {row.text ? <CopyButton text={row.text} icon /> : null}
        {!row.streaming && row.turn?.endSeq !== undefined && store.preview === null ? (
          <button
            type="button"
            className="branch-btn"
            title={`/rewind ${row.turn.endSeq} — 从该已闭合回合末尾创建分支`}
            onClick={() => store.runCommand(`/rewind ${row.turn!.endSeq!}`)}
          >⑂ 分支</button>
        ) : null}
        {row.turn && !row.streaming ? <span className="turn-meta" title={`回合 #${row.turn.number}`}>{turnMetaLabel(row.turn)}</span> : null}
        {!row.streaming && row.messageId && store.preview === null ? (
          <div className="message-feedback-actions" title={feedback?.note}>
            <button
              type="button"
              className={feedback?.rating === 'positive' ? 'selected' : ''}
              title={feedback?.rating === 'positive' ? '撤销好评' : '这条回复有帮助'}
              onClick={() => store.rateMessage(row.messageId!, 'positive')}
            >↑</button>
            <button
              type="button"
              className={feedback?.rating === 'negative' ? 'selected negative' : ''}
              title={feedback?.rating === 'negative' ? '撤销改进意见' : '记录改进意见（可附备注）'}
              onClick={() => {
                if (feedback?.rating === 'negative') {
                  store.rateMessage(row.messageId!, 'negative')
                  return
                }
                const note = window.prompt('可选：说明这条回复哪里需要改进', feedback?.note ?? '')
                if (note !== null) store.rateMessage(row.messageId!, 'negative', note.trim() || undefined)
              }}
            >↓</button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

function ProducedFiles({ paths }: { paths: string[] }) {
  return (
    <div className="produced-files">
      <span>生成文件</span>
      <div>
        {paths.slice(0, 6).map((path) => (
          <button type="button" key={path} title={path} onClick={() => void store.openFile(path)}>
            {basename(path)}
          </button>
        ))}
        {paths.length > 6 ? <em>+ {paths.length - 6} 个</em> : null}
      </div>
    </div>
  )
}

function basename(path: string): string {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return at === -1 ? path : path.slice(at + 1)
}

function MessageImages({ images, align }: { images: ImageAttachmentWire[]; align: 'start' | 'end' }) {
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    for (const image of images) store.requestAttachment(image)
  }, [images])

  const opened = open === null ? undefined : images.find((image) => image.attachmentId === open)
  const openedView = opened === undefined ? undefined : store.attachments.get(opened.attachmentId)
  return (
    <>
      <div className={`message-images ${align}`}>
        {images.map((image) => {
          const view = store.attachments.get(image.attachmentId)
          if (view?.status === 'ready' && view.dataUrl) {
            return <button type="button" className="message-image" key={image.attachmentId} onClick={() => setOpen(image.attachmentId)} title={image.name ?? '查看原图'}>
              <img src={view.dataUrl} alt={image.name ?? '消息图片'} />
            </button>
          }
          return <div className={`message-image-placeholder ${view?.status ?? 'loading'}`} key={image.attachmentId} title={view?.error}>
            {view?.status === 'error' ? '图片读取失败' : '图片加载中…'}
          </div>
        })}
      </div>
      {openedView?.status === 'ready' && openedView.dataUrl ? (
        <div className="image-lightbox" role="dialog" aria-label="原图预览" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setOpen(null)
        }}>
          <button type="button" onClick={() => setOpen(null)} aria-label="关闭">×</button>
          <img src={openedView.dataUrl} alt={opened?.name ?? '原图'} />
        </div>
      ) : null}
    </>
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
  const view = tool.presentation
  const icon = tool.status === 'running' ? '…' : tool.status === 'ok' ? '✓' : '✗'
  return (
    <details className={`row tool tool-${tool.status} tool-card-${view?.card ?? 'generic'}`}>
      <summary>
        <span className="tool-icon">{icon}</span>
        <span className="tool-title">{view?.title ?? tool.name}</span>{' '}
        {!view?.title ? <span className="tool-args">{tool.argsText}</span> : null}
      </summary>
      {view?.locations?.length ? (
        <div className="tool-locations">
          {view.locations.map((location) => <code key={`${location.path}:${location.line ?? ''}`}>{location.path}{location.line ? `:${location.line}` : ''}</code>)}
        </div>
      ) : null}
      {view?.card === 'diff' && view.diffs?.length ? <ToolDiffs diffs={view.diffs} /> : null}
      {view?.card === 'terminal' && view.output ? <ToolTerminal output={view.output} exitCode={view.exitCode} signal={view.signal} /> : null}
      {view?.card === 'read' && view.output ? <ToolRead output={view.output} title={view.title} /> : null}
      {view?.card !== 'terminal' && view?.card !== 'diff' && view?.card !== 'read' && tool.resultFull ? <pre className="tool-result">{tool.resultFull}</pre> : null}
      {tool.errorText ? <div className="tool-error">{tool.errorText}</div> : null}
    </details>
  )
}

const ANSI_RE = /\x1b\[([0-9;]*)m/g

function parseAnsi(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let last = 0
  let color: string | undefined
  let bold = false
  let key = 0
  let match: RegExpExecArray | null
  ANSI_RE.lastIndex = 0
  while ((match = ANSI_RE.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(
        <span key={key++} style={{ color, fontWeight: bold ? 700 : undefined }}>{text.slice(last, match.index)}</span>,
      )
    }
    const codes = match[1] === '' ? [0] : match[1].split(';').map(Number)
    for (const code of codes) {
      if (code === 0) {
        color = undefined
        bold = false
      } else if (code === 1) {
        bold = true
      } else if (code >= 30 && code <= 37) {
        color = ['#e06c75', '#d19a66', '#98c379', '#61afef', '#c678dd', '#56b6c2', '#abb2bf'][code - 30]
      } else if (code >= 90 && code <= 97) {
        color = ['#ff7b72', '#f2cc60', '#7ee787', '#79c0ff', '#d2a8ff', '#39c5cf', '#e6edf3'][code - 90]
      }
    }
    last = ANSI_RE.lastIndex
  }
  if (last < text.length) {
    nodes.push(
      <span key={key++} style={{ color, fontWeight: bold ? 700 : undefined }}>{text.slice(last)}</span>,
    )
  }
  return nodes
}

function ToolTerminal({ output, exitCode, signal }: { output: string; exitCode?: number; signal?: string }) {
  return (
    <div className="tool-result terminal-output">
      <div className="tool-block-head">
        <span>终端</span>
        <CopyButton text={output} />
      </div>
      <pre>{parseAnsi(output)}</pre>
      {typeof exitCode === 'number' ? (
        <span className={`exit-code ${exitCode === 0 ? 'ok' : 'error'}`}>exit {exitCode}</span>
      ) : null}
      {signal !== undefined ? <span className="exit-code error">signal {signal}</span> : null}
    </div>
  )
}

function ToolRead({ output, title }: { output: string; title?: string }) {
  const lines = useMemo(() => output.replace(/\n$/, '').split('\n'), [output])
  return (
    <div className="tool-result read-output">
      <div className="tool-block-head">
        <span>{title ?? '文件'}</span>
        <span>{lines.length} 行</span>
        <CopyButton text={output} />
      </div>
      <div className="read-lines">
        {lines.map((line, index) => (
          <div className="read-line" key={index}>
            <span className="read-line-no">{index + 1}</span>
            <code>{line || ' '}</code>
          </div>
        ))}
      </div>
    </div>
  )
}

function copyDiffText(diff: ToolDiffWire): string {
  const parts = [`--- ${diff.path}`]
  if (diff.oldText !== null && diff.oldText !== '') parts.push(`- ${diff.oldText}`)
  parts.push(`+ ${diff.newText}`)
  return parts.join('\n')
}

function ToolDiffs({ diffs }: { diffs: ToolDiffWire[] }) {
  return <div className="tool-diffs">{diffs.map((diff) => (
    <section key={diff.path}>
      <header>
        <span>{diff.path}</span>
        <CopyButton text={copyDiffText(diff)} />
      </header>
      {diff.oldText !== null && diff.oldText !== '' ? <pre className="diff-old">{clipDiff(diff.oldText)}</pre> : null}
      <pre className="diff-new">{clipDiff(diff.newText)}</pre>
    </section>
  ))}</div>
}

function clipDiff(text: string): string {
  const lines = text.split('\n')
  return lines.length > 80 ? `${lines.slice(0, 80).join('\n')}\n… ${lines.length - 80} 行已折叠` : text
}

function WorkflowCard({ row }: { row: TranscriptRow }) {
  const workflow = row.workflow
  if (!workflow) return null
  const phases = new Map<string, typeof workflow.members>()
  for (const member of workflow.members) {
    const phase = member.phase ?? '未分组'
    phases.set(phase, [...(phases.get(phase) ?? []), member])
  }
  const done = workflow.status === 'completed'
  return (
    <details className={`row workflow workflow-${workflow.status}`} open={!done}>
      <summary>
        <span className={`workflow-dot ${workflow.status}`} />
        <strong>{workflow.name}</strong>
        <span>{workflow.members.length} 个 Agent</span>
        <em>{workflowLabel(workflow.status)}</em>
      </summary>
      <div className="workflow-phases">
        {[...phases].map(([phase, members]) => (
          <section key={phase}>
            <header><span>{phase}</span><small>{members.filter((member) => member.status === 'completed').length}/{members.length}</small></header>
            {members.map((member) => (
              <div className="workflow-member" key={member.seq} title={member.childId}>
                <i className={member.status} />
                <span>{member.label}</span>
                <small>{workflowLabel(member.status)}</small>
              </div>
            ))}
          </section>
        ))}
      </div>
    </details>
  )
}

function workflowLabel(status: string): string {
  return ({ running: '运行中', completed: '完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' } as Record<string, string>)[status] ?? status
}
