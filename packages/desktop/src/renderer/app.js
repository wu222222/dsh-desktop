/**
 * M0 spike renderer — plain DOM transcript over the dsh-cc bridge.
 * No framework yet: the react-dom port of the cc-tui component layer is
 * M2 work; this page exists to prove the host→window event pipe end to end.
 */

const transcript = document.getElementById('transcript')
const input = document.getElementById('input')
const sendBtn = document.getElementById('send-btn')
const cancelBtn = document.getElementById('cancel-btn')
const statusPill = document.getElementById('status-pill')
const sessionLabel = document.getElementById('session-label')

let bootNoticesCleared = false
let streamingBlock = null
let working = false

function clearBootNotices() {
  if (bootNoticesCleared) return
  bootNoticesCleared = true
  transcript.innerHTML = ''
}

function setStatus(text, kind) {
  statusPill.textContent = text
  statusPill.className = `pill pill-${kind}`
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function appendRow(className, text) {
  clearBootNotices()
  const row = el('div', `row ${className}`)
  row.textContent = text
  transcript.appendChild(row)
  transcript.scrollTop = transcript.scrollHeight
  return row
}

function ensureStreamingBlock() {
  if (streamingBlock) return streamingBlock
  clearBootNotices()
  streamingBlock = el('div', 'row assistant')
  transcript.appendChild(streamingBlock)
  return streamingBlock
}

function extractText(data) {
  if (data === null || data === undefined) return ''
  if (typeof data === 'string') return data
  if (typeof data !== 'object') return ''
  if (typeof data.delta === 'string') return data.delta
  if (typeof data.text === 'string') return data.text
  const content = data.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    // Content blocks carry a `type`; the transcript shows text blocks only
    // (reasoning / tool blocks have their own rendering later).
    return content
      .map((b) => {
        if (!b || typeof b !== 'object' || typeof b.text !== 'string') return ''
        if (b.type !== undefined && b.type !== 'text') return ''
        return b.text
      })
      .join('')
  }
  return ''
}

function truncate(text, max = 160) {
  const flat = String(text).replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max) + '…' : flat
}

function onSessionEvent(event) {
  const data = event.data
  switch (event.type) {
    case 'user/message': {
      const text = extractText(data)
      if (text) appendRow('user', text)
      break
    }
    case 'assistant/chunk': {
      // Wire shape: { turn, step, chunk: { type: 'text-delta' | 'reasoning-delta' | …, text? } }
      const chunk = data && data.chunk
      if (!chunk || chunk.type !== 'text-delta' || typeof chunk.text !== 'string' || chunk.text === '') break
      const block = ensureStreamingBlock()
      block.textContent += chunk.text
      transcript.scrollTop = transcript.scrollHeight
      break
    }
    case 'assistant/message': {
      if (!streamingBlock) {
        // Wire shape: { turn, step, message: { role, content: [...blocks] } }
        const text = extractText((data && data.message) || data)
        if (text) appendRow('assistant', text)
      }
      streamingBlock = null
      break
    }
    case 'tool/call': {
      const name = data && data.name ? data.name : '?'
      const args = data && (data.argsText || data.args) ? truncate(data.argsText || data.args, 80) : ''
      appendRow('tool', `⚙ ${name} ${args}`)
      break
    }
    case 'tool/result': {
      const name = data && data.name ? data.name : '?'
      const failed = data && data.errorText
      appendRow(failed ? 'tool tool-error' : 'tool tool-ok', `${failed ? '✗' : '✓'} ${name}`)
      break
    }
    case 'turn/start':
      working = true
      setStatus('working…', 'working')
      streamingBlock = null
      break
    case 'turn/end':
      working = false
      setStatus('idle', 'idle')
      streamingBlock = null
      break
    case 'session/title':
      break
    default:
      break
  }
}

function onEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object') return
  switch (envelope.type) {
    case 'hello':
      setStatus('idle', 'idle')
      appendRow('notice', `host pid=${envelope.pid} · node ${envelope.nodeVersion} · ${envelope.electron ? 'electron utilityProcess' : 'plain node'}`)
      appendRow('notice', `sessions: ${envelope.sessionsRoot}`)
      break
    case 'session/attached':
      sessionLabel.textContent = `${envelope.resumed ? 'resumed' : 'session'} ${String(envelope.sessionId).slice(0, 8)}…`
      appendRow('notice', envelope.resumed ? `已恢复会话 ${envelope.sessionId}` : `新会话 ${envelope.sessionId}`)
      break
    case 'session/event':
      onSessionEvent(envelope.event)
      break
    case 'agent/status':
      if (envelope.status !== 'running' && !working) setStatus(envelope.status, 'idle')
      break
    case 'error':
      appendRow('error', `[${envelope.where}] ${envelope.message}`)
      if (envelope.where === 'boot' || envelope.where === 'host-exit') setStatus('error', 'error')
      break
    default:
      break
  }
}

window.dshcc.onEvent(onEnvelope)

function sendCurrent() {
  const text = input.value.trim()
  if (text === '') return
  input.value = ''
  window.dshcc.send(text)
}

sendBtn.addEventListener('click', sendCurrent)
cancelBtn.addEventListener('click', () => window.dshcc.cancel())
input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    sendCurrent()
  }
})
input.focus()
