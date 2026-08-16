import { useEffect } from 'react'
import { store } from '../store'

export function AgentPresetPanel() {
  useEffect(() => {
    if (!store.agentPresetOpen) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') store.toggleAgentPresets() }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [store.agentPresetOpen])

  if (!store.agentPresetOpen) return null
  return (
    <div className="settings-layer" onMouseDown={(event) => { if (event.target === event.currentTarget) store.toggleAgentPresets() }}>
      <aside className="settings-panel preset-panel" aria-label="Agent 模式">
        <header><div><strong>Agent 模式</strong><span>{store.agentPresetBlank ? '当前空白会话可直接切换' : '将用所选模式创建新会话'}</span></div><button type="button" onClick={store.toggleAgentPresets}>×</button></header>
        {store.agentPresetError ? <div className="settings-error">{store.agentPresetError}</div> : null}
        <div className="preset-grid">
          {store.agentPresets.map((preset) => (
            <button
              type="button"
              key={preset.id}
              className={`preset-card${preset.id === store.currentAgentPreset ? ' selected' : ''}`}
              disabled={preset.broken !== undefined}
              onClick={() => store.selectAgentPreset(preset.id)}
            >
              <span className="preset-icon">{preset.id === 'standard' ? 'S' : preset.id === 'code' ? 'P' : preset.id === 'minimal' ? 'M' : preset.id === 'cordis' ? 'C' : 'A'}</span>
              <span><strong>{preset.name}</strong><small>{preset.description ?? preset.id}</small></span>
              <em>{preset.broken ? '损坏' : preset.id === store.currentAgentPreset ? '当前' : preset.trust === 'user' ? '自定义' : ''}</em>
            </button>
          ))}
        </div>
        <footer>模式决定模型可见的工具、Skills、提示词与工作流能力；已有对话不会被原地换掉。</footer>
      </aside>
    </div>
  )
}
