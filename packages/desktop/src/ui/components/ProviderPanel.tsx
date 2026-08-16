import { useState } from 'react'
import { store } from '../store'

export function ProviderPanel() {
  const [adding, setAdding] = useState(false)
  const [providerId, setProviderId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [baseURL, setBaseURL] = useState('')
  const [api, setApi] = useState('openai-completions')
  const [modelIds, setModelIds] = useState('')
  const [apiKey, setApiKey] = useState('')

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

  return (
    <div className="drawer-scrim" onMouseDown={(event) => {
      if (event.target === event.currentTarget) store.toggleProviders()
    }}>
      <aside className="provider-panel" aria-label="模型与服务商">
        <div className="drawer-head">
          <div><span>Harness 配置</span><h2>模型与服务商</h2></div>
          <button type="button" className="icon-btn" onClick={store.toggleProviders} aria-label="关闭">×</button>
        </div>
        <p className="drawer-intro">选择下一次请求使用的模型，或添加 OpenAI 兼容端点。密钥由 Harness credentials 安全保存，不会回显。</p>

        {!adding ? (
          <>
            <div className="provider-list">
              {store.providersLoading ? <div className="panel-empty"><span className="spinner" />正在读取 Harness 模型目录…</div> : null}
              {store.providersError ? <div className="panel-error">{store.providersError}</div> : null}
              {store.providers.map((provider) => (
                <section className="provider-card" key={provider.id}>
                  <div className="provider-card-head">
                    <span className="provider-avatar">{provider.name.slice(0, 1).toUpperCase()}</span>
                    <div><strong>{provider.name}</strong><span>{provider.id}</span></div>
                    <span className={`credential-state ${provider.credential?.configured ? 'ready' : ''}`}>
                      {provider.credential?.configured ? '已配置' : provider.active ? '可用' : '未启用'}
                    </span>
                  </div>
                  {provider.models.length > 0 ? (
                    <div className="model-list">
                      {provider.models.map((model) => {
                        const selected = store.state.metrics.provider === provider.id && store.state.metrics.model === model.id
                        return (
                          <button type="button" className={selected ? 'selected' : ''} key={model.id} onClick={() => store.selectModel(provider.id, model.id)}>
                            <span><strong>{model.name || model.id}</strong><small>{model.id}</small></span>
                            <i>{selected ? '✓' : '→'}</i>
                          </button>
                        )
                      })}
                    </div>
                  ) : <div className="provider-dormant">配置此服务商后会显示模型</div>}
                </section>
              ))}
            </div>
            <button type="button" className="add-provider" onClick={() => setAdding(true)}>＋ 添加 OpenAI 兼容服务商</button>
          </>
        ) : (
          <div className="provider-form">
            <button type="button" className="back-link" onClick={() => setAdding(false)}>← 返回模型列表</button>
            <label><span>服务商 ID</span><input value={providerId} onChange={(e) => setProviderId(e.target.value)} placeholder="例如 siliconflow" /></label>
            <label><span>显示名称</span><input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="例如 SiliconFlow" /></label>
            <label><span>API Base URL</span><input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} placeholder="https://api.example.com/v1" /></label>
            <label><span>API 协议</span><select value={api} onChange={(e) => setApi(e.target.value)}><option value="openai-completions">OpenAI Chat Completions</option><option value="openai-responses">OpenAI Responses</option></select></label>
            <label><span>模型 ID <small>逗号或换行分隔</small></span><textarea rows={3} value={modelIds} onChange={(e) => setModelIds(e.target.value)} placeholder="deepseek-v3.2, qwen3-coder" /></label>
            <label><span>API Key <small>仅写入，不回显</small></span><input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-…" autoComplete="new-password" /></label>
            {store.providersError ? <div className="panel-error">{store.providersError}</div> : null}
            {store.providerSaveMessage ? <div className="panel-success">{store.providerSaveMessage}</div> : null}
            <button type="button" className="btn btn-primary save-provider" onClick={save}>保存并启用服务商</button>
          </div>
        )}
      </aside>
    </div>
  )
}
