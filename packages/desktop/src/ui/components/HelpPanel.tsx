import { useEffect } from 'react'
import { COMMAND_SPECS } from '@dsh-cc/core'
import { store } from '../store'

export function HelpPanel() {
  useEffect(() => {
    if (!store.helpOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        store.closeHelp()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [store.helpOpen])

  if (!store.helpOpen) return null
  return (
    <section className="help-panel" role="dialog" aria-label="命令帮助">
      <div className="help-title">命令帮助</div>
      <div className="help-list">
        {COMMAND_SPECS.map((spec) => (
          <div className="help-item" key={spec.id}>
            <div className="help-usage">{spec.usage}</div>
            <div className="help-desc">{spec.description}</div>
            {spec.args.map((arg) => (
              <div className="help-arg" key={arg.name}>
                <code>{arg.placeholder}</code>（{arg.required ? '必填' : '可选'}）{arg.description}
              </div>
            ))}
          </div>
        ))}
        {store.harnessCommands.map((command) => (
          <div className="help-item harness" key={command.name}>
            <div className="help-usage">/{command.name}{command.inputHint ? ` ${command.inputHint}` : ''}</div>
            <div className="help-desc">{command.description}</div>
            <div className="help-source">Harness 官方命令</div>
          </div>
        ))}
      </div>
      <div className="help-actions">
        <button type="button" className="btn btn-primary" onClick={() => store.closeHelp()}>
          关闭
        </button>
      </div>
    </section>
  )
}
