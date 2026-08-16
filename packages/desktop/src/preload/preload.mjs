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
  send(text, images) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'send', text, ...(images?.length ? { images } : {}) })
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
  listSessions(requestId, offset, limit, query, source) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'sessions/list', requestId, offset, limit, query, source })
  },
  previewSession(requestId, sessionId) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'session/preview', requestId, sessionId })
  },
  renameSession(requestId, sessionId, title) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'session/rename', requestId, sessionId, title })
  },
  archiveSession(requestId, sessionId) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'session/archive', requestId, sessionId })
  },
  renameWorkspace(requestId, workspaceId, title) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'workspace/rename', requestId, workspaceId, title })
  },
  listProviders(requestId) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'providers/list', requestId })
  },
  listSkills(requestId) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'skills/list', requestId })
  },
  addProvider(requestId, draft) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'provider/add', requestId, draft })
  },
  selectModel(requestId, provider, model) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'model/select', requestId, provider, model })
  },
  listAgentPresets(requestId) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'agent-presets/list', requestId })
  },
  selectAgentPreset(requestId, agentPreset) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'agent-presets/select', requestId, agentPreset })
  },
  listPlugins(requestId) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'plugins/list', requestId })
  },
  savePlugin(requestId, entry) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'plugins/save', requestId, ...entry })
  },
  togglePlugin(requestId, entryId, enabled) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'plugins/toggle', requestId, entryId, enabled })
  },
  removePlugin(requestId, entryId) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'plugins/remove', requestId, entryId })
  },
  listMessageFeedback(requestId, sessionId) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'message-feedback/list', requestId, sessionId })
  },
  putMessageFeedback(requestId, sessionId, messageId, rating, note, ifVersion) {
    ipcRenderer.send('dsh-cc:ui', {
      v: 1, type: 'message-feedback/put', requestId, sessionId, messageId, rating, note, ifVersion,
    })
  },
  deleteMessageFeedback(requestId, sessionId, messageId, ifVersion) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'message-feedback/delete', requestId, sessionId, messageId, ifVersion })
  },
  readAttachment(requestId, attachment) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'attachment/read', requestId, attachment })
  },
  openPath(path) {
    return ipcRenderer.invoke('dsh-cc:open-path', path)
  },
  exportSession(sessionId) {
    return ipcRenderer.invoke('dsh-cc:export-session', sessionId)
  },
  chooseWorkspace() {
    return ipcRenderer.invoke('dsh-cc:choose-workspace')
  },
  createWorkspaceSession(requestId, cwd) {
    ipcRenderer.send('dsh-cc:ui', { v: 1, type: 'workspace/new', requestId, cwd })
  },
})
