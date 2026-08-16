import { useEffect, useMemo, useRef, useState } from 'react'
import type { JobWire } from '@dsh-cc/core'
import { store } from '../store'

export function HarnessActivity() {
  const [open, setOpen] = useState<'jobs' | 'agents' | null>(null)
  const [clock, setClock] = useState(Date.now())
  const root = useRef<HTMLDivElement>(null)
  const liveJobs = store.jobs.filter((job) => job.status === 'running' || job.status === 'stopping').length

  useEffect(() => {
    if (open !== 'jobs' || liveJobs === 0) return
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [open, liveJobs])

  useEffect(() => {
    if (open === null) return
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(null)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const jobs = useMemo(() => [...store.jobs].sort((a, b) => {
    const aLive = a.status === 'running' || a.status === 'stopping'
    const bLive = b.status === 'running' || b.status === 'stopping'
    if (aLive !== bLive) return aLive ? -1 : 1
    return aLive ? a.startedAt - b.startedAt : (b.finishedAt ?? b.startedAt) - (a.finishedAt ?? a.startedAt)
  }), [store.jobs])

  if (store.jobs.length === 0 && store.subagents.length === 0) return null
  return (
    <div className="harness-activity" ref={root}>
      {store.jobs.length > 0 ? (
        <button type="button" className={open === 'jobs' ? 'active' : ''} onClick={() => setOpen(open === 'jobs' ? null : 'jobs')}>
          ◴ <span>任务</span>{liveJobs > 0 ? <b>{liveJobs}</b> : null}
        </button>
      ) : null}
      {store.subagents.length > 0 ? (
        <button type="button" className={open === 'agents' ? 'active' : ''} onClick={() => setOpen(open === 'agents' ? null : 'agents')}>
          ⑂ <span>Agent</span><b>{store.subagents.filter((item) => item.kind === 'child').length}</b>
        </button>
      ) : null}
      {open === 'jobs' ? (
        <div className="activity-popover jobs-popover">
          <header><strong>后台任务</strong><span>{store.jobs.length}</span></header>
          <div>{jobs.map((job) => <JobRow key={job.id} job={job} clock={clock} />)}</div>
        </div>
      ) : null}
      {open === 'agents' ? (
        <div className="activity-popover agents-popover">
          <header><strong>子 Agent</strong><span>{store.subagents.length}</span></header>
          <div>{store.subagents.map((entry) => entry.kind === 'child' ? (
            <div className="subagent-row" key={entry.id} style={{ paddingLeft: `${10 + Math.max(0, entry.depth - 1) * 14}px` }} title={entry.id}>
              <i className={entry.activity} />
              <span><strong>{entry.label ?? entry.id.slice(0, 8)}</strong><small>{entry.mode === 'continuable' ? '可继续' : '单次'} · {entry.activity === 'running' ? '运行中' : '已停止'}</small></span>
            </div>
          ) : (
            <div className="subagent-row diagnostic" key={entry.id} style={{ paddingLeft: `${10 + Math.max(0, entry.depth - 1) * 14}px` }}>
              <i /><span><strong>{entry.id.slice(0, 8)}</strong><small>{entry.reason}</small></span>
            </div>
          ))}</div>
        </div>
      ) : null}
    </div>
  )
}

function JobRow({ job, clock }: { job: JobWire; clock: number }) {
  const end = job.finishedAt ?? clock
  const status = job.detail ?? ({ running: '运行中', stopping: '停止中', completed: '完成', killed: '已停止', failed: '失败' } as Record<string, string>)[job.status]
  return (
    <div className={`job-row job-${job.status}`}>
      <i />
      <span><strong>{job.label}</strong><small>{job.kind} · {status}</small></span>
      <time>{duration(Math.max(0, end - job.startedAt))}</time>
    </div>
  )
}

function duration(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
