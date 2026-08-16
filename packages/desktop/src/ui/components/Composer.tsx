import { useRef, useState } from 'react'
import type { ImageDraftWire, ImageMediaTypeWire, SubagentWire } from '@dsh-cc/core'
import { matchCommands, parseSlashCommand } from '@dsh-cc/core'
import { store } from '../store'
import { ContextDock } from './ContextDock'
import { ContextBar, TpsBadge } from './StatusMetrics'

interface MenuCommand {
  id: string
  usage: string
  summary: string
  args: readonly { required: boolean }[]
  kind: 'command' | 'skill' | 'reference'
}

interface DraftImage extends ImageDraftWire {
  id: string
  dataUrl: string
  bytes: number
}

const IMAGE_TYPES = new Set<ImageMediaTypeWire>(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_IMAGES = 20

async function imageDraft(file: File): Promise<DraftImage> {
  if (!IMAGE_TYPES.has(file.type as ImageMediaTypeWire)) throw new Error(`${file.name || '图片'}：仅支持 PNG、JPEG、WebP、GIF`)
  if (file.size > MAX_IMAGE_BYTES) throw new Error(`${file.name || '图片'}：单张不能超过 5 MB`)
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图片读取失败'))
    reader.onerror = () => reject(reader.error ?? new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
  const comma = dataUrl.indexOf(',')
  if (comma < 0) throw new Error('图片编码失败')
  return {
    id: crypto.randomUUID(),
    mediaType: file.type as ImageMediaTypeWire,
    base64: dataUrl.slice(comma + 1),
    dataUrl,
    bytes: file.size,
    ...(file.name ? { name: file.name } : {}),
  }
}

function commandName(input: string): string {
  const token = input.trimStart().slice(1).split(/\s/, 1)[0]
  return token.toLowerCase()
}

export function Composer() {
  const [text, setText] = useState('')
  const [menuIndex, setMenuIndex] = useState(0)
  const [images, setImages] = useState<DraftImage[]>([])
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const working = store.state.working
  const locked = store.locked !== null
  const readonly = store.preview !== null
  const slash = text.trimStart().startsWith('/')
  const atMatch = /(^|\s)@([^\s]*)$/.exec(text)
  const at = atMatch !== null
  const needle = slash ? commandName(text) : at ? (atMatch?.[2] ?? '').toLowerCase() : ''
  const localMatches: MenuCommand[] = slash ? [...matchCommands(text)].map((command) => ({
    id: command.id,
    usage: command.usage,
    summary: command.summary,
    args: command.args,
    kind: 'command',
  })) : []
  const remoteMatches: MenuCommand[] = slash
    ? store.harnessCommands
      .filter((command) => needle === '' || command.name.startsWith(needle) || command.name.includes(needle))
      .map((command) => ({
        id: command.name,
        usage: `/${command.name}${command.inputHint ? ` ${command.inputHint}` : ''}`,
        summary: command.description,
        args: command.inputHint ? [{ required: false }] : [],
        kind: 'command',
      }))
    : []
  const skillMatches: MenuCommand[] = slash
    ? store.skills
      .filter((skill) => needle === '' || skill.name.startsWith(needle) || skill.name.includes(needle))
      .map((skill) => ({
        id: skill.name,
        usage: `/${skill.name} `,
        summary: skill.description || '加载 Skill 指令内容',
        args: [],
        kind: 'skill',
      }))
    : []
  const referenceMatches: MenuCommand[] = at
    ? store.subagents
      .filter((entry): entry is Extract<SubagentWire, { kind: 'child' }> => entry.kind === 'child')
      .filter((entry) => {
        const label = entry.label ?? entry.id
        return needle === '' || label.toLowerCase().includes(needle) || entry.id.toLowerCase().includes(needle)
      })
      .map((entry) => ({
        id: entry.id,
        usage: `@${entry.label ?? entry.id.slice(0, 8)} `,
        summary: entry.mode === 'continuable' ? '可继续子 Agent' : '单次子 Agent',
        args: [],
        kind: 'reference',
      }))
    : []
  const matches = [...localMatches, ...remoteMatches, ...skillMatches, ...referenceMatches]
  const selectedIndex = Math.min(menuIndex, Math.max(0, matches.length - 1))
  const selected = matches[selectedIndex]

  const executeSlash = (raw: string): void => {
    const parsed = parseSlashCommand(raw)
    if (!parsed.ok) {
      if (parsed.reason === 'unknown') {
        const official = store.harnessCommands.some((command) => command.name === parsed.command.toLowerCase())
        if (official) {
          store.runCommand(raw)
          setText('')
          return
        }
        const officialNames = store.harnessCommands.map((command) => `/${command.name}`).join(' ')
        store.rejectLocalCommand(`未知命令 /${parsed.command}。可用：/help /new /resume /compact /model /rewind${officialNames ? ` ${officialNames}` : ''}`)
      } else if (parsed.reason === 'missing-args') {
        store.rejectLocalCommand(`缺少参数。用法：${parsed.spec.usage}`)
      } else if (parsed.reason === 'extra-args') {
        store.rejectLocalCommand(`该命令不接受参数。用法：${parsed.spec.usage}`)
      } else {
        store.rejectLocalCommand('不是斜杠命令')
      }
      return
    }
    if (parsed.spec.id === 'help') {
      store.openHelp()
      setText('')
      return
    }
    // Commands go to the Host command executor; never to Agent.followup.
    store.runCommand(raw)
    setText('')
  }

  const replaceAtToken = (replacement: string): void => {
    const match = /(^|\s)@[^\s]*$/.exec(text)
    if (match === null) {
      setText(`${text}${text && !text.endsWith(' ') ? ' ' : ''}${replacement}`)
      return
    }
    const prefix = text.slice(0, match.index)
    const leading = match[1]
    setText(`${prefix}${leading}${replacement}`)
  }

  const runSelected = (): void => {
    if (selected === undefined) {
      if (at) {
        setText(text.replace(/(^|\s)@[^\s]*$/, '$1'))
        return
      }
      executeSlash(text)
      return
    }
    if (selected.kind === 'reference') {
      replaceAtToken(selected.usage)
      return
    }
    if (selected.kind === 'skill') {
      setText(`/${selected.id} `)
      return
    }
    const requiresArgs = selected.args.some((arg) => arg.required)
    if (!text.includes(' ') && requiresArgs) {
      // Complete the command token so the user can type the argument.
      setText(`/${selected.id} `)
      return
    }
    executeSlash(`/${selected.id}${text.includes(' ') ? text.slice(text.indexOf(' ')) : ''}`)
  }

  const clickCommand = (specId: string, hasArgs: boolean, kind: MenuCommand['kind']): void => {
    if (kind === 'reference') {
      const target = store.subagents.find((entry): entry is Extract<SubagentWire, { kind: 'child' }> => entry.id === specId && entry.kind === 'child')
      replaceAtToken(`@${target?.label ?? specId.slice(0, 8)} `)
      return
    }
    if (kind === 'skill') {
      setText(`/${specId} `)
      return
    }
    if (specId === 'help') {
      store.openHelp()
      setText('')
      return
    }
    if (hasArgs) {
      setText(`/${specId} `)
      return
    }
    store.runCommand(`/${specId}`)
    setText('')
  }

  const send = () => {
    if (locked || readonly) return
    if (slash) {
      if (images.length > 0) {
        store.rejectLocalCommand('斜杠命令不能携带图片；请先移除附件或改发普通消息')
        return
      }
      const token = commandName(text)
      const isCommand = [...localMatches, ...remoteMatches].some((command) => command.id === token)
      const isSkill = skillMatches.some((skill) => skill.id === token)
      if (isCommand) {
        executeSlash(text)
        return
      }
      if (isSkill) {
        const trimmed = text.trim()
        store.send(trimmed)
        setText('')
        return
      }
      store.rejectLocalCommand(`未知命令 /${token}。可用：/help /new /resume /compact /model /rewind${store.harnessCommands.map((command) => ` /${command.name}`).join('')}`)
      return
    }
    const trimmed = text.trim()
    if (trimmed === '' && images.length === 0) return
    store.send(trimmed, images.map(({ mediaType, base64, name }) => ({ mediaType, base64, ...(name ? { name } : {}) })))
    setText('')
    setImages([])
  }

  const addImages = async (files: Iterable<File>): Promise<void> => {
    const candidates = [...files].filter((file) => file.type.startsWith('image/'))
    if (candidates.length === 0) return
    if (images.length + candidates.length > MAX_IMAGES) {
      store.rejectLocalCommand(`每条消息最多 ${MAX_IMAGES} 张图片`)
      return
    }
    try {
      const next = await Promise.all(candidates.map(imageDraft))
      setImages((current) => [...current, ...next].slice(0, MAX_IMAGES))
    } catch (error) {
      store.rejectLocalCommand(error instanceof Error ? error.message : String(error))
    }
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if ((slash || at) && matches.length > 0) runSelected()
      else send()
      return
    }
    if (event.key === 'Tab' && (slash || at) && matches.length > 0) {
      event.preventDefault()
      runSelected()
      return
    }
    if (event.key === 'Escape' && (slash || at)) {
      event.preventDefault()
      if (at) setText(text.replace(/(^|\s)@[^\s]*$/, '$1'))
      else setText('')
      return
    }
    if (event.key === 'ArrowDown' && (slash || at) && matches.length > 1) {
      event.preventDefault()
      setMenuIndex((index) => (index + 1) % matches.length)
      return
    }
    if (event.key === 'ArrowUp' && (slash || at) && matches.length > 1) {
      event.preventDefault()
      setMenuIndex((index) => (index - 1 + matches.length) % matches.length)
    }
  }

  return (
    <footer className="composer-shell">
      <ContextDock />
      <div
        className={`composer${dragging ? ' dragging' : ''}`}
        onDragEnter={(event) => { event.preventDefault(); setDragging(true) }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          void addImages(event.dataTransfer.files)
        }}
      >
      {images.length > 0 ? (
        <div className="attachment-rail" aria-label="待发送图片">
          {images.map((image) => (
            <div className="draft-image" key={image.id} title={`${image.name ?? '图片'} · ${(image.bytes / 1024).toFixed(0)} KB`}>
              <img src={image.dataUrl} alt={image.name ?? '待发送图片'} />
              <button type="button" onClick={() => setImages((current) => current.filter((item) => item.id !== image.id))} aria-label="移除图片">×</button>
            </div>
          ))}
        </div>
      ) : null}
      <textarea
        rows={2}
        disabled={locked || readonly}
        placeholder={readonly ? '这是 DSH Web 只读预览 — 返回 Desktop 会话后可继续对话' : locked ? '会话已被占用 — 关闭占用窗口后重试' : '向 Harness 发送消息…'}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setMenuIndex(0)
        }}
        onPaste={(event) => {
          const files = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'))
          if (files.length > 0) {
            event.preventDefault()
            void addImages(files)
          }
        }}
        onKeyDown={onKeyDown}
      />
      {(slash || at) && matches.length > 0 && !locked ? (
        <div className={`slash-menu${at ? ' reference-menu' : ''}`} role="listbox">
          {matches.map((spec, index) => (
            <button
              type="button"
              key={`${spec.kind}:${spec.id}`}
              className={`slash-item${index === selectedIndex ? ' selected' : ''}`}
              onMouseEnter={() => setMenuIndex(index)}
              onClick={() => clickCommand(spec.id, spec.args.some((arg) => arg.required), spec.kind)}
            >
              <span className="slash-usage">{spec.usage}</span>
              <span className="slash-summary">{spec.summary}</span>
            </button>
          ))}
          {selected !== undefined ? (
            <div className="slash-hint">
              <span>{selected.usage}</span>
              <span> · {selected.summary}</span>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="composer-actions">
        <input ref={fileInput} className="attachment-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple onChange={(event) => {
          if (event.target.files) void addImages(event.target.files)
          event.target.value = ''
        }} />
        <button type="button" className="composer-attach-button" onClick={() => fileInput.current?.click()} disabled={locked || readonly} title="添加图片（也可粘贴或拖放）">＋</button>
        <button type="button" className="composer-model-button" onClick={store.toggleProviders} title={`${store.state.metrics.provider || ''}/${store.state.metrics.model || ''}`}>
          <span aria-hidden="true">◇</span><strong>{store.state.metrics.model || '选择模型'}</strong><span>⌄</span>
        </button>
        <button type="button" className="composer-agent-button" onClick={store.toggleAgentPresets} disabled={locked || readonly || working} title="选择 Agent 模式">
          <span>◎</span><strong>{(store.agentPresets.find((preset) => preset.id === store.currentAgentPreset)?.name ?? store.currentAgentPreset) || 'Agent'}</strong><span>⌄</span>
        </button>
        {store.state.planMode ? (
          <button type="button" className="composer-mode-chip plan" onClick={() => store.runCommand('/plan off')} disabled={locked || readonly} title="退出 Plan mode">
            Plan ×
          </button>
        ) : null}
        {store.permissionOptions.length > 0 && store.state.permission.preset ? (
          <label className="permission-select" title="当前会话权限预设">
            <span aria-hidden="true">⌁</span>
            <select
              value={store.state.permission.preset}
              disabled={locked || readonly || working}
              onChange={(event) => {
                const next = event.target.value
                if (next === 'danger-full-access' && !window.confirm('Full access 将允许工具在无需审批的情况下访问工作区外文件。确定切换吗？')) return
                store.runCommand(`/permission ${next}`)
              }}
            >
              {store.permissionOptions.map((option) => <option key={option.value} value={option.value}>{option.name}</option>)}
            </select>
          </label>
        ) : null}
        <span className="composer-hint">Enter 发送 · Shift Enter 换行</span>
        <button className="icon-btn stop-btn" onClick={() => store.cancel()} disabled={!working || locked || readonly} title="中断当前回合">
          ■
        </button>
        <button className="send-btn" onClick={send} disabled={locked || readonly || (text.trim() === '' && images.length === 0)} title="发送">
          ↑
        </button>
      </div>
      </div>
      <div className="composer-metrics">
        <ContextBar />
        <TpsBadge />
      </div>
    </footer>
  )
}
