import { useEffect, useMemo, useState } from 'react'
import { store } from '../store'

type PanelView = 'models' | 'providers' | 'add'

/** Daily switching stays small; provider configuration is secondary. */
export function ProviderPanel() {
  const [view, setView] = useState<PanelView>('models')
  const [query, setQuery] = useState('')
  const [providerId, setProviderId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [baseURL, setBaseURL] = useState('')
  const [api, setApi] = useState('openai-completions')
  const [modelIds, setModelIds] = useState('')
  const [apiKey, setApiKey] = useState('')

  useEffect(() => {
    if (!store.providerOpen) return
    setView('models')
    setQuery('')
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') store.toggleProviders()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [store.providerOpen])

  useEffect(() => {
    if (view === 'add' && store.providerSaveMessage !== '' && store.providersError === '') {
      setView('providers')
    }
  }, [view, store.providerSaveMessage, store.providersError])

  const activeProviders = useMemo(
    () => store.providers.filter((provider) => provider.active),
    [store.providers],
  )
  const modelGroups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return activeProviders
      .map((provider) => ({
        provider,
        models: provider.models.filter((model) => needle === '' ||
          provider.name.toLowerCase().includes(needle) ||
          provider.id.toLowerCase().includes(needle) ||
          model.name.toLowerCase().includes(needle) ||
          model.id.toLowerCase().includes(needle)),
      }))
      .filter((group) => group.models.length > 0)
  }, [activeProviders, query])

  if (!store.providerOpen) return null

  const save = (): void => {
    store.addProvider({
      providerId,
      displayName,
      baseURL,
      api,
      modelIds: modelIds.split(/[\n,]/).map((id) => id.trim()).filter(Boolean),
      apiKey,
    })
    setApiKey('')
  }

  const title = view === 'models' ? '选择模型' : view === 'providers' ? '服务商' : '添加服务商'

  return (
    <div className="model-picker-layer" onMouseDown={(event) => {
      if (event.target === event.currentTarget) store.toggleProviders()
    }}>
      <aside className="model-popover" aria-label={title}>
        <div className="model-popover-head">
          {view !== 'models' ? (
            <button type="button" className="picker-back" onClick={() => setView(view === 'add' ? 'providers' : 'models')} aria-label="返回">←</button>
          ) : <span className="picker-symbol" aria-hidden="true">◇</span>}
          <strong>{title}</strong>
          <button type="button" className="picker-close" onClick={store.toggleProviders} aria-label="关闭">×</button>
        </div>

        {view === 'models' ? (
          <>
            <label className="model-search">
              <span aria-hidden="true">⌕</span>
              <input autoFocus type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索模型" />
            </label>
            <div className="model-groups">
              {store.providersLoading ? <div className="picker-state"><span className="spinner" />正在读取模型…</div> : null}
              {store.providersError ? <div className="picker-error">{store.providersError}</div> : null}
              {!store.providersLoading && modelGroups.length === 0 && !store.providersError ? <div className="picker-state">没有匹配的模型</div> : null}
              {modelGroups.map(({ provider, models }) => (
                <section className="model-group" key={provider.id}>
                  <div className="model-group-label">
                    <span>{provider.name}</span>
                    {provider.credential?.configured ? <i title="凭据已配置" /> : null}
                  </div>
                  {models.map((model) => {
                    const selected = store.state.metrics.provider === provider.id && store.state.metrics.model === model.id
                    return (
                      <button type="button" className={`model-option${selected ? ' selected' : ''}`} key={model.id} onClick={() => store.selectModel(provider.id, model.id)}>
                        <span><strong>{model.name || model.id}</strong>{model.name !== model.id ? <small>{model.id}</small> : null}</span>
                        {selected ? <i aria-label="当前模型">✓</i> : null}
                      </button>
                    )
                  })}
                </section>
              ))}
            </div>
            <button type="button" className="manage-providers" onClick={() => setView('providers')}>
              <span>管理服务商</span><span>{activeProviders.length} 个已接入 · ›</span>
            </button>
          </>
        ) : view === 'providers' ? (
          <div className="provider-manage">
            <p>这里只显示已经启用的服务商。</p>
            {store.providerSaveMessage ? <div className="picker-success">{store.providerSaveMessage}</div> : null}
            <div className="provider-rows">
              {activeProviders.map((provider) => (
                <div className="provider-row" key={provider.id}>
                  <span className={`provider-dot${provider.credential?.configured ? ' ready' : ''}`} />
                  <span><strong>{provider.name}</strong><small>{provider.models.length} 个模型</small></span>
                  <span>{provider.credential?.configured ? '已配置' : '可用'}</span>
                </div>
              ))}
            </div>
            <button type="button" className="provider-add-row" onClick={() => setView('add')}>＋ 添加 OpenAI 兼容服务商</button>
          </div>
        ) : (
          <div className="provider-form compact-provider-form">
            <p>填写最少信息即可接入；高级字段仍可在 Harness settings 中管理。</p>
            <div className="form-grid">
              <label><span>服务商 ID</span><input autoFocus value={providerId} onChange={(e) => setProviderId(e.target.value)} placeholder="siliconflow" /></label>
              <label><span>显示名称 <small>可选</small></span><input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="SiliconFlow" /></label>
            </div>
            <label><span>API 地址</span><input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} placeholder="https://api.example.com/v1" /></label>
            <label><span>协议</span><select value={api} onChange={(e) => setApi(e.target.value)}><option value="openai-completions">Chat Completions</option><option value="openai-responses">Responses API</option></select></label>
            <label><span>模型 ID <small>逗号或换行分隔</small></span><textarea rows={2} value={modelIds} onChange={(e) => setModelIds(e.target.value)} placeholder="deepseek-v3.2, qwen3-coder" /></label>
            <label><span>API Key <small>只写，不回显</small></span><input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-…" autoComplete="new-password" /></label>
            {store.providersError ? <div className="picker-error">{store.providersError}</div> : null}
            <div className="compact-form-actions"><button type="button" className="btn btn-primary" onClick={save}>添加</button></div>
          </div>
        )}
      </aside>
    </div>
  )
}
