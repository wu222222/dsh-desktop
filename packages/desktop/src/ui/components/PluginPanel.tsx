import { useEffect, useMemo, useState } from 'react'
import { store } from '../store'

export function PluginPanel() {
  const [adding, setAdding] = useState(false)
  const [entryId, setEntryId] = useState('')
  const [moduleName, setModuleName] = useState('')
  const [configText, setConfigText] = useState('')
  const [localError, setLocalError] = useState('')
  const managedCount = useMemo(() => store.plugins.filter((plugin) => plugin.managed).length, [store.plugins])

  useEffect(() => {
    if (!store.pluginOpen) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') store.togglePlugins() }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [store.pluginOpen])

  if (!store.pluginOpen) return null
  const save = () => {
    try {
      const config = configText.trim() === '' ? undefined : JSON.parse(configText)
      store.savePlugin({ entryId, moduleName, enabled: true, ...(config !== undefined ? { config } : {}) })
      setLocalError('')
      setAdding(false)
      setEntryId('')
      setModuleName('')
      setConfigText('')
    } catch (error) {
      setLocalError(`配置 JSON 无效：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return (
    <div className="settings-layer" onMouseDown={(event) => { if (event.target === event.currentTarget) store.togglePlugins() }}>
      <aside className="settings-panel plugin-panel" aria-label="插件管理">
        <header><div><strong>Harness 插件</strong><span>{store.plugins.length} 个运行条目 · {managedCount} 个由 Desktop 管理</span></div><button type="button" onClick={store.togglePlugins}>×</button></header>
        <div className="plugin-warning">插件拥有与本地代码相同的权限。这里只加载已经安装的包或明确的本地模块；变更需重启生效。</div>
        {store.pluginMessage ? <div className="settings-success">{store.pluginMessage}</div> : null}
        {store.pluginsError || localError ? <div className="settings-error">{localError || store.pluginsError}</div> : null}
        <div className="plugin-list">
          {store.pluginsLoading ? <div className="picker-state"><span className="spinner" />正在读取 Loader 清单…</div> : null}
          {store.plugins.map((plugin) => (
            <div className="plugin-row" key={plugin.entryId}>
              <i data-phase={plugin.fiberPhase ?? 'none'} />
              <span><strong>{plugin.entryId}</strong><small>{plugin.moduleName}</small></span>
              <span className="plugin-phase">{plugin.restartRequired ? '待重启' : plugin.fiberPhase ?? (plugin.enabled ? '未运行' : '已停用')}</span>
              {plugin.managed ? <>
                <button type="button" onClick={() => store.togglePlugin(plugin.entryId, !plugin.enabled)}>{plugin.enabled ? '停用' : '启用'}</button>
                <button type="button" className="danger" onClick={() => { if (window.confirm(`从 Desktop 清单移除 ${plugin.entryId}？\n不会删除插件源码。`)) store.removePlugin(plugin.entryId) }}>移除</button>
              </> : <span className="readonly-label">内置 · 只读</span>}
            </div>
          ))}
        </div>
        {adding ? <div className="plugin-add-form">
          <label><span>条目 ID</span><input autoFocus value={entryId} onChange={(e) => setEntryId(e.target.value)} placeholder="my-plugin" /></label>
          <label><span>模块名或本地文件说明符</span><input value={moduleName} onChange={(e) => setModuleName(e.target.value)} placeholder="@scope/dsh-plugin 或 file:///…" /></label>
          <label><span>配置 JSON <small>可选</small></span><textarea rows={5} value={configText} onChange={(e) => setConfigText(e.target.value)} placeholder={'{\n  "option": true\n}'} /></label>
          <div><button type="button" onClick={() => setAdding(false)}>取消</button><button type="button" className="primary" onClick={save}>保存到清单</button></div>
        </div> : <button type="button" className="plugin-add" onClick={() => setAdding(true)}>＋ 添加外部插件</button>}
      </aside>
    </div>
  )
}
