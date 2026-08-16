import { useState } from 'react'
import { store } from '../store'
import { ContextBar, TpsBadge } from './StatusMetrics'
import { HarnessActivity } from './HarnessActivity'

const STATUS_LABEL: Record<string, string> = {
  booting: '正在启动', idle: '已就绪', working: '思考中', locked: '会话占用', error: '发生错误',
}

export function Topbar() {
  const [exportMessage, setExportMessage] = useState('')
  const viewedId = store.preview?.sessionId ?? store.sessionId
  const title = store.preview?.title || store.state.title || (viewedId ? `会话 ${viewedId.slice(0, 8)}` : '新会话')
  const cwd = store.preview?.cwd ?? store.cwd

  return (
    <header className="topbar">
      <div className="topbar-main">
        <div className="conversation-heading">
          {!store.sidebarOpen ? <button type="button" className="icon-btn nav-open" onClick={store.toggleSidebar} aria-label="打开会话侧栏">☰</button> : null}
          <div>
            <div className="title-line">
              <h1>{title}</h1>
              {store.preview ? <span className="readonly-chip">DSH Web · 只读</span> : null}
            </div>
            <span className="cwd" title={cwd}>{cwd || '等待工作目录'}</span>
          </div>
        </div>
        <div className="topbar-actions">
          <div className="metrics"><ContextBar /><TpsBadge /></div>
          <HarnessActivity />
          <button type="button" className="workspace-btn" title="查看与管理 Harness 插件" onClick={store.togglePlugins}>⬡ <span>插件</span></button>
          {!store.preview ? <button type="button" className="workspace-btn" title="选择目录并创建新会话" onClick={() => void store.chooseWorkspace()}>⌂ <span>工作区</span></button> : null}
          {viewedId ? <button type="button" className="export-btn" title={exportMessage || '导出当前所选会话的事件快照'} onClick={async () => {
            const result = await window.dshcc.exportSession(viewedId)
            setExportMessage(result.message)
            window.setTimeout(() => setExportMessage(''), 3000)
          }}>⇩ <span>{exportMessage || '导出'}</span></button> : null}
          <span className={`status-pill status-${store.status}`}><i />{STATUS_LABEL[store.status] ?? store.status}</span>
        </div>
      </div>
      <nav className="conversation-tabs" role="tablist" aria-label="会话视图">
        <button
          type="button"
          role="tab"
          aria-selected={!store.trajectoryOpen}
          className={!store.trajectoryOpen ? 'active' : undefined}
          data-view="chat"
          onClick={() => { if (store.trajectoryOpen) store.toggleTrajectory() }}
        >对话</button>
        <button
          type="button"
          role="tab"
          aria-selected={store.trajectoryOpen}
          className={store.trajectoryOpen ? 'active' : undefined}
          data-view="trajectory"
          onClick={() => { if (!store.trajectoryOpen) store.toggleTrajectory() }}
        >轨迹</button>
      </nav>
    </header>
  )
}
