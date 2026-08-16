import { useState } from 'react'
import { store } from '../store'

const GOAL_PHASE = {
  active: '进行中',
  paused: '已暂停',
  blocked: '受阻',
  complete: '已完成',
} as const

/** Harness context that should remain visible without entering transcript. */
export function ContextDock() {
  const [todosOpen, setTodosOpen] = useState(false)
  const goal = store.state.goal?.phase === 'complete' ? undefined : store.state.goal
  const todos = store.state.todos
  if (goal === undefined && todos.length === 0) return null

  const done = todos.filter((todo) => todo.status === 'completed').length
  const active = todos.find((todo) => todo.status === 'in_progress')

  return (
    <div className="context-dock" aria-label="会话工作上下文">
      {todos.length > 0 ? (
        <section className={`context-card todo-card${todosOpen ? ' open' : ''}`}>
          <button type="button" className="context-card-main" onClick={() => setTodosOpen((open) => !open)} aria-expanded={todosOpen}>
            <span className="context-card-icon">✓</span>
            <span className="context-card-copy">
              <strong>任务 {done}/{todos.length}</strong>
              <small>{active?.content ?? (done === todos.length ? '全部完成' : '等待下一项')}</small>
            </span>
            <span className="context-chevron">{todosOpen ? '⌃' : '⌄'}</span>
          </button>
          {todosOpen ? (
            <div className="todo-list">
              {todos.map((todo, index) => (
                <div className={`todo-line ${todo.status}`} key={`${index}:${todo.content}`}>
                  <span>{todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '●' : '○'}</span>
                  <span>{todo.content}</span>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {goal !== undefined ? (
        <section className={`context-card goal-card ${goal.phase}`}>
          <div className="context-card-main">
            <span className="context-card-icon">◎</span>
            <span className="context-card-copy">
              <strong>目标 · {GOAL_PHASE[goal.phase]}</strong>
              <small title={goal.objective}>{goal.objective}</small>
            </span>
            <span className="goal-rounds">{goal.roundsStarted}/{goal.maxGoalRounds}</span>
          </div>
          {goal.blockedReason ? <div className="goal-blocked">{goal.blockedReason.message}</div> : null}
          <div className="goal-actions">
            {goal.phase === 'active' ? <button type="button" onClick={() => store.runCommand('/goal pause')}>暂停</button> : null}
            {goal.phase === 'paused' || goal.phase === 'blocked' ? <button type="button" onClick={() => store.runCommand('/goal resume')}>继续</button> : null}
            <button type="button" onClick={() => {
              if (window.confirm('清除当前目标？目标历史仍会保留在会话日志中。')) store.runCommand('/goal clear')
            }}>清除</button>
          </div>
        </section>
      ) : null}
    </div>
  )
}
