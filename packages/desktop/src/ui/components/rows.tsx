import { useEffect, useMemo, useState } from 'react'
import type { ImageAttachmentWire, ToolDiffWire, TranscriptRow } from '@dsh-cc/core'
import { renderMarkdown } from '../markdown'
import { store } from '../store'

export function RowView({ row }: { row: TranscriptRow }) {
  switch (row.kind) {
    case 'user':
      return (
        <div className="row user">
          <div className="message-content">
            {row.images ? <MessageImages images={row.images} align="end" /> : null}
            {row.text ? <span className="user-text">{row.text}</span> : null}
          </div>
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
      {view?.card === 'terminal' && view.output ? <pre className="tool-result terminal-output">{view.output}</pre> : null}
      {view?.card !== 'terminal' && view?.card !== 'diff' && tool.resultFull ? <pre className="tool-result">{tool.resultFull}</pre> : null}
      {view?.card === 'terminal' && typeof view.exitCode === 'number' ? <span className={`exit-code ${view.exitCode === 0 ? 'ok' : 'error'}`}>exit {view.exitCode}</span> : null}
      {tool.errorText ? <div className="tool-error">{tool.errorText}</div> : null}
    </details>
  )
}

function ToolDiffs({ diffs }: { diffs: ToolDiffWire[] }) {
  return <div className="tool-diffs">{diffs.map((diff) => (
    <section key={diff.path}>
      <header>{diff.path}</header>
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
