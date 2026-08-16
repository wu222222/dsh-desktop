import { store } from '../store'
import { ContextBar, TpsBadge } from './StatusMetrics'

const STATUS_LABEL: Record<string, string> = {
  booting: '正在启动', idle: '已就绪', working: '思考中', locked: '会话占用', error: '发生错误',
}

export function Topbar() {
  const metrics = store.state.metrics
  const viewedId = store.preview?.sessionId ?? store.sessionId
  const title = store.preview?.title || store.state.title || (viewedId ? `会话 ${viewedId.slice(0, 8)}` : '新会话')
  const cwd = store.preview?.cwd ?? store.cwd

  return (
    <header className="topbar">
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
        <button type="button" className="model-switch" onClick={store.toggleProviders} title="切换模型或添加服务商">
          <span className="model-provider">{metrics.provider || 'provider'}</span>
          <strong>{metrics.model || '选择模型'}</strong><span>⌄</span>
        </button>
        <span className={`status-pill status-${store.status}`}><i />{STATUS_LABEL[store.status] ?? store.status}</span>
      </div>
    </header>
  )
}
