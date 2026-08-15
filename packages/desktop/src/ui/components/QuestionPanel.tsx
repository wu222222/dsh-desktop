import { useEffect, useState } from 'react'
import { store } from '../store'

/**
 * Desktop questionnaire panel — the renderer half of the DSH
 * user-interaction seam. One question per panel; answers flow back to the
 * Host QuestionBridge through the preload whitelist.
 */
export function QuestionPanel() {
  const active = store.activeQuestion
  if (active === null) return null
  return <QuestionForm key={active.key} />
}

function QuestionForm() {
  const active = store.activeQuestion
  if (active === null) return null
  const { question, position, total, answered } = active
  const options = question.options ?? []
  const multiSelect = question.multiSelect === true
  const [focused, setFocused] = useState(options.length > 0 ? 0 : -1)
  const [checked, setChecked] = useState<ReadonlySet<number>>(() => new Set())
  const [mode, setMode] = useState<'options' | 'custom'>(options.length > 0 ? 'options' : 'custom')
  const [customText, setCustomText] = useState('')
  const [error, setError] = useState<string | null>(null)

  const selectedLabels = (): string[] =>
    [...checked].sort((a, b) => a - b)
      .map((index) => options[index]?.label)
      .filter((label): label is string => label !== undefined)

  const submitOptions = (): void => {
    if (multiSelect) {
      const selected = selectedLabels()
      if (selected.length === 0) {
        setError('至少选择一个选项，或填写自定义回答')
        return
      }
      store.answerQuestion(selected)
      return
    }
    const label = options[focused]?.label
    if (label === undefined) {
      setError('至少选择一个选项，或填写自定义回答')
      return
    }
    store.answerQuestion([label])
  }

  const submitCustom = (): void => {
    const custom = customText.trim()
    if (custom === '') {
      setError('先输入回答内容再提交')
      return
    }
    store.answerQuestion(multiSelect ? selectedLabels() : [], custom)
  }

  const submit = (): void => {
    setError(null)
    if (mode === 'custom') submitCustom()
    else submitOptions()
  }

  const toggle = (index: number): void => {
    if (!multiSelect) {
      setFocused(index)
      setError(null)
      return
    }
    setChecked((previous) => {
      const next = new Set(previous)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
    setError(null)
  }

  // Keyboard parity with the TUI questionnaire: Enter submits, Esc aborts
  // (or returns from the custom field), Tab switches to the custom field.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (mode === 'custom' && options.length > 0) {
          setMode('options')
          setError(null)
        } else {
          store.abortQuestion()
        }
        return
      }
      if (event.key === 'Tab' && mode === 'options' && options.length > 0) {
        event.preventDefault()
        setMode('custom')
        setError(null)
        return
      }
      if (event.key === 'Enter' && mode === 'options') {
        event.preventDefault()
        submitOptions()
        return
      }
      if (event.key === 'Enter' && mode === 'custom') {
        event.preventDefault()
        submit()
      }
      if (event.key === 'ArrowDown' && mode === 'options' && options.length > 1) {
        event.preventDefault()
        setFocused((index) => (index + 1) % options.length)
      }
      if (event.key === 'ArrowUp' && mode === 'options' && options.length > 1) {
        event.preventDefault()
        setFocused((index) => (index - 1 + options.length) % options.length)
      }
      if (event.key === ' ' && mode === 'options' && multiSelect) {
        event.preventDefault()
        toggle(focused)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  const remaining = total - answered
  const title = `📋 提问 · 第 ${position}/${total} 题${remaining > 1 ? ` · 还剩 ${remaining} 题` : ''}`

  return (
    <section className="question-panel" role="dialog" aria-label={title}>
      <div className="question-title">{title}</div>
      {question.header !== undefined ? (
        <div className="question-header">◈ {question.header}</div>
      ) : null}
      <div className="question-text">{question.question}</div>
      {question.detail !== undefined ? (
        <div className="question-detail">
          {question.detail.split('\n').map((line, index) => (
            <div key={index}>{line}</div>
          ))}
        </div>
      ) : null}

      {mode === 'options' ? (
        <div className="question-options">
          {options.map((option, index) => {
            const selected = multiSelect ? checked.has(index) : index === focused
            return (
              <button
                type="button"
                key={option.label}
                className={`question-option${selected ? ' selected' : ''}`}
                onClick={() => {
                  if (!multiSelect) {
                    store.answerQuestion([option.label])
                    return
                  }
                  toggle(index)
                }}
              >
                <span className="question-radio">{multiSelect ? (selected ? '☑' : '☐') : selected ? '●' : '○'}</span>
                <span>
                  <span className="question-option-label">{option.label}</span>
                  {option.description !== undefined ? (
                    <span className="question-option-desc">{option.description}</span>
                  ) : null}
                </span>
              </button>
            )
          })}
        </div>
      ) : (
        <div className="question-custom">
          <textarea
            rows={3}
            autoFocus
            placeholder="自定义回答…"
            value={customText}
            onChange={(event) => setCustomText(event.target.value)}
          />
        </div>
      )}

      {error !== null ? <div className="question-error">{error}</div> : null}
      <div className="question-actions">
        <span className="question-hint">
          {mode === 'custom'
            ? 'Enter 提交 · Esc 取消'
            : `${multiSelect ? '点击多选 · ' : ''}Tab 自定义 · Esc 中断`}
        </span>
        <div className="question-buttons">
          {mode === 'options' && options.length > 0 ? (
            <button type="button" className="btn btn-ghost" onClick={() => { setMode('custom'); setError(null) }}>
              自定义
            </button>
          ) : null}
          <button type="button" className="btn btn-ghost" onClick={() => store.abortQuestion()}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={submit}>
            提交
          </button>
        </div>
      </div>
    </section>
  )
}
