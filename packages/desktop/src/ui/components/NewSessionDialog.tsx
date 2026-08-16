import { useEffect } from 'react'
import { store } from '../store'

export function NewSessionDialog() {
  useEffect(() => {
    if (!store.newSessionOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') store.closeNewSessionDialog()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [store.newSessionOpen])

  if (!store.newSessionOpen) return null

  const hasWorkspace = store.cwd !== ''
  return (
    <div className="settings-layer" onMouseDown={(event) => { if (event.target === event.currentTarget) store.closeNewSessionDialog() }}>
      <aside className="settings-panel new-session-dialog" aria-label="新建会话">
        <header>
          <div><strong>新建会话</strong><span>选择一个工作目录开始</span></div>
          <button type="button" onClick={store.closeNewSessionDialog}>×</button>
        </header>
        <div className="new-session-body">
          <div className="new-session-current">
            <span className="new-session-label">当前工作区</span>
            <code>{hasWorkspace ? store.cwd : '尚未选择工作区'}</code>
          </div>
          <div className="new-session-actions">
            <button type="button" className="btn btn-primary" disabled={!hasWorkspace} onClick={store.createNewSessionCurrentWorkspace}>
              使用当前工作区
            </button>
            <button type="button" className="btn" onClick={store.createNewSessionWithWorkspace}>
              选择工作区…
            </button>
            <button type="button" className="btn btn-ghost" onClick={store.createNewSessionCurrentWorkspace}>
              跳过（默认）
            </button>
          </div>
          <p className="new-session-hint">工作区通常在新会话创建时选择；之后仍可在会话中切换。</p>
        </div>
      </aside>
    </div>
  )
}
