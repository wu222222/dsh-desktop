/**
 * Desktop lifecycle state derivation + notification dedupe rules — pure and
 * Electron-free so probes can verify the policy without a window/tray.
 */

export const STATE_LABELS = {
  idle: '空闲',
  working: '工作中',
  question: '等待问卷',
  error: '错误',
}

/** Stable Windows AppUserModelID: dev and packaged identities stay apart. */
export function appUserModelId(isPackaged) {
  return isPackaged ? 'com.dshcc.desktop' : 'com.dshcc.desktop.dev'
}

/** Fold one host envelope into the tray state. */
export function foldLifecycleEvent(context, event) {
  if (event === null || typeof event !== 'object') return
  const type = event.type
  switch (type) {
    case 'session/attached':
      context.state = 'idle'
      context.agentWorking = false
      return
    case 'agent/status': {
      context.agentWorking = event.status === 'running'
      if (context.state !== 'question') context.state = context.agentWorking ? 'working' : 'idle'
      return
    }
    case 'question/ask':
      context.state = 'question'
      return
    case 'question/dismiss':
      if (context.state === 'question') context.state = context.agentWorking ? 'working' : 'idle'
      return
    case 'session/locked':
      context.state = 'error'
      return
    case 'error':
      context.state = 'error'
      return
    case 'session/event': {
      const wire = event.event
      if (wire?.type === 'turn/start') {
        context.agentWorking = true
        context.state = 'working'
      } else if (wire?.type === 'turn/end') {
        context.agentWorking = false
        context.state = wire.data?.reason?.kind === 'error' ? 'error' : 'idle'
      }
      return
    }
    default:
      return
  }
}

/** Stable per-turn notification key. */
export function turnNotificationKey(sessionId, turn) {
  if (typeof sessionId !== 'string' || sessionId === '') return undefined
  if (typeof turn !== 'number' || !Number.isInteger(turn)) return undefined
  return `${sessionId}:turn:${turn}`
}

/** Stable per-questionnaire notification key. */
export function questionNotificationKey(event) {
  if (event === null || typeof event !== 'object') return undefined
  if (typeof event.key === 'string' && event.key !== '') return `${event.sessionId ?? ''}:${event.key}`
  if (typeof event.question?.id === 'string' && event.question.id !== '') return `${event.sessionId ?? ''}:${event.question.id}`
  return undefined
}

/** Default turn notification body — completion/failure only, no content leak. */
export function turnNotificationMessage(kind) {
  if (kind === 'error') return { title: 'dsh-cc desktop', body: '回合失败' }
  if (kind === 'completed' || kind === undefined || kind === '') return { title: 'dsh-cc desktop', body: '回合完成' }
  return undefined
}
