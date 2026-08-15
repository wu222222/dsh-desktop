import { store } from '../store'

function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString()
}

export function LockNotice() {
  const locked = store.locked
  if (locked === null) return null
  const owner = locked.owner
  return (
    <section className="lock-panel" role="alert">
      <div className="lock-title">🔒 会话已被另一个 Desktop 实例占用</div>
      <div className="lock-body">
        两个 Agent 同时向同一会话追加事件会造成语义交错，因此本窗口不会静默抢锁。
        {owner !== undefined ? (
          <ul>
            <li>会话：{locked.sessionId}</li>
            <li>占用进程：PID {owner.pid} · {owner.hostname}</li>
            <li>实例：{owner.instanceId}</li>
            <li>最近续租：{formatTime(owner.lastRenewAt)}</li>
            <li>租约到期：{formatTime(owner.expiresAt)}</li>
          </ul>
        ) : (
          <p>锁状态元数据不可读，请稍后重试；若占用进程已退出，租约过期后会自动回收。</p>
        )}
        <p>关闭占用该会话的窗口后点击「重试」，或直接退出本窗口。</p>
      </div>
      <div className="lock-actions">
        <button type="button" className="btn btn-ghost" onClick={() => window.close()}>
          退出
        </button>
        <button type="button" className="btn btn-primary" onClick={() => store.retryLock()}>
          重试
        </button>
      </div>
    </section>
  )
}
