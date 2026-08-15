/**
 * Preload whitelist — the ONLY surface the renderer gets. Keep it tiny:
 * one event subscription, the M0 command set. (contextIsolation stays on.)
 */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('dshcc', {
  /** Subscribe to host envelopes; returns an unsubscribe function. */
  onEvent(callback) {
    const listener = (_event, envelope) => callback(envelope)
    ipcRenderer.on('dsh-cc:host', listener)
    return () => ipcRenderer.removeListener('dsh-cc:host', listener)
  },
  send(text) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'send', text })
  },
  cancel() {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'cancel' })
  },
  answerQuestion(selected, custom) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'question/answer', selected, custom })
  },
  abortQuestion() {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'question/abort' })
  },
  retryLock() {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'lock/retry' })
  },
  runCommand(text, requestId) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'command/run', requestId, text })
  },
  listSessions(requestId, offset, limit, query) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'sessions/list', requestId, offset, limit, query })
  },
})
