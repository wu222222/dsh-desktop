import { useEffect, useRef } from 'react'
import { store } from '../store'
import { RowView } from './rows'

export function Transcript() {
  const ref = useRef<HTMLDivElement>(null)
  const version = store.version

  // Keep the newest row in view as content streams in.
  useEffect(() => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
  }, [version])

  const rows = store.state.rows
  return (
    <main className="transcript" ref={ref} aria-live="polite">
      {store.preview ? (
        <div className="preview-banner">
          <span><strong>只读预览</strong> 这段对话来自 DSH Web；Desktop 不会写入或锁定它。</span>
          <button type="button" onClick={store.restoreLiveSession}>返回当前 Desktop 会话</button>
        </div>
      ) : null}
      {rows.length === 0 ? (
        <div className="empty-state">
          <div className="empty-orbit"><span>D</span></div>
          <p className="eyebrow">DEEPSEEK HARNESS · DESKTOP</p>
          <h2>{store.status === 'booting' ? '正在连接 Agent Host' : '今天想构建什么？'}</h2>
          <p>{store.status === 'booting' ? 'Harness 服务树启动后即可开始。' : '发送一条消息开始，或从左侧打开 Desktop / DSH Web 历史会话。'}</p>
          {store.status !== 'booting' ? (
            <div className="quick-actions">
              <button type="button" onClick={() => store.send('请先分析当前项目结构，并告诉我最值得优先处理的问题。')}><span>⌁</span>分析当前项目</button>
              <button type="button" onClick={() => store.openHelp()}><span>/</span>查看命令</button>
              <button type="button" onClick={store.toggleProviders}><span>◇</span>选择模型</button>
            </div>
          ) : null}
          <div className="shortcut-hints">
            <span><kbd>Ctrl</kbd>+<kbd>N</kbd> 新会话</span>
            <span><kbd>Ctrl</kbd>+<kbd>K</kbd> 聚焦输入</span>
            <span><kbd>Ctrl</kbd>+<kbd>,</kbd> 模型设置</span>
            <span><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> 轨迹</span>
          </div>
        </div>
      ) : null}
      <div className="transcript-inner">
        {rows.map((row) => <RowView key={row.id} row={row} />)}
      </div>
      {store.fatalError !== '' ? <div className="row error">{store.fatalError}</div> : null}
    </main>
  )
}
