import { useEffect } from 'react'
import { store } from '../store'
import { ProviderPanelContent } from './ProviderPanel'
import { PluginPanelContent } from './PluginPanel'

export function SettingsPanel() {
  useEffect(() => {
    if (!store.settingsOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') store.closeSettings()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [store.settingsOpen])

  if (!store.settingsOpen) return null

  const tab = store.settingsTab
  return (
    <div className="settings-layer" onMouseDown={(event) => { if (event.target === event.currentTarget) store.closeSettings() }}>
      <aside className="settings-panel settings-panel-unified" aria-label="设置">
        <header>
          <div><strong>设置</strong><span>{tab === 'models' ? '模型与服务商' : 'Harness 插件'}</span></div>
          <button type="button" onClick={store.closeSettings}>×</button>
        </header>
        <nav className="settings-tabs" role="tablist" aria-label="设置分类">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'models'}
            className={tab === 'models' ? 'active' : ''}
            onClick={() => store.setSettingsTab('models')}
          >模型设置</button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'plugins'}
            className={tab === 'plugins' ? 'active' : ''}
            onClick={() => store.setSettingsTab('plugins')}
          >插件设置</button>
        </nav>
        <div className="settings-tab-body">
          {tab === 'models' ? <ProviderPanelContent /> : <PluginPanelContent />}
        </div>
      </aside>
    </div>
  )
}
