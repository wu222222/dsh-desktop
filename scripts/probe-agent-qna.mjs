/**
 * Deterministic Desktop Q&A probe.
 *
 * Starts a tiny local DeepSeek-compatible streaming endpoint, then drives the
 * real renderer composer. This proves a successful Agent turn without a real
 * API key or network access:
 *
 *   npm run probe:qna
 *
 * The request still traverses BrowserWindow -> preload -> Host -> official
 * DeepSeek adapter -> local SSE server -> Host -> renderer -> transcript.
 */
import { app, BrowserWindow, ipcMain } from 'electron'
import http from 'node:http'
import path from 'node:path'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')
app.commandLine.appendSwitch('disable-gpu-compositing')
app.commandLine.appendSwitch('in-process-gpu')

const answer = '这是本地问答沙箱的回答，Agent 流程已经跑通。'
const prompt = '请用一句话确认本地问答测试是否成功。'
const dshHome = mkdtempSync(path.join(tmpdir(), 'dsh-qna-probe-'))
process.env.DEEPSEEK_API_KEY = 'sk-local-qna-probe'
process.env.DEEPSEEK_BASE_URL = ''
process.env.DSH_HOME = dshHome
process.env.DSH_DESKTOP_USER_DATA = dshHome
process.env.DSH_CC_SESSION_ROOT = path.join(dshHome, 'sessions.sqlite')
app.setPath('userData', dshHome)

let requestCount = 0
let requestBody
const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/chat/completions') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  requestCount += 1
  try {
    requestBody = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    res.writeHead(400).end('invalid json')
    return
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const id = `qna-probe-${requestCount}`
  const write = (payload) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', choices: [payload] })}\n\n`)
  write({ index: 0, delta: { role: 'assistant', content: answer.slice(0, 18) }, finish_reason: null })
  await new Promise((resolve) => setTimeout(resolve, 10))
  write({ index: 0, delta: { content: answer.slice(18) }, finish_reason: null })
  await new Promise((resolve) => setTimeout(resolve, 10))
  res.write(`data: ${JSON.stringify({
    id,
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 24, completion_tokens: 16, prompt_cache_hit_tokens: 0 },
  })}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
})

let win
let host
let rendererReady = false
let attached = false
let sent = false
let sendPending = false
let done = false
const errors = []
const wireEvents = []

function finish(code, message) {
  if (done) return
  done = true
  console.log(code === 0 ? `[qna] PASS — ${message}` : `[qna] FAIL — ${message}`)
  try { host?.shutdown() } catch {}
  try { server.close() } catch {}
  setTimeout(() => app.exit(code), 1_500).unref()
}

async function trySend() {
  if (!rendererReady || !attached || sent || sendPending || done) return
  sendPending = true
  try {
    const result = await win.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('.composer textarea')
      if (!ta) return 'no-textarea'
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(ta, ${JSON.stringify(prompt)})
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      return 'sent'
    })()`)
    console.log('[qna] composer:', result)
    if (result === 'sent') sent = true
  } catch {
    // React may still be committing the first render; retry below.
  } finally {
    sendPending = false
  }
  if (!sent && !done && win && !win.isDestroyed()) setTimeout(trySend, 100)
}

const timeout = setTimeout(() => finish(1, 'timeout waiting for a successful turn'), 45_000)
timeout.unref()

server.listen(0, '127.0.0.1', async () => {
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  if (!port) return finish(1, 'local mock server did not start')
  process.env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${port}`

  const here = path.dirname(fileURLToPath(import.meta.url))
  const repoRoot = path.resolve(here, '..')
  const entry = path.join(repoRoot, 'packages', 'desktop', 'dist', 'renderer', 'index.html')
  const preload = path.join(repoRoot, 'packages', 'desktop', 'src', 'preload', 'preload.mjs')
  if (!existsSync(entry)) return finish(1, 'built renderer missing; run npm run ui:build')

  const { startHost } = await import(
    pathToFileURL(path.join(repoRoot, 'packages', 'desktop', 'src', 'main', 'host-process.mjs')).href,
  )

  await app.whenReady()
  win = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, preload },
  })
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) errors.push(message)
  })
  ipcMain.on('dsh-cc:ui', (_event, command) => host?.send(command))
  win.webContents.on('did-finish-load', async () => {
    for (let i = 0; i < 60; i++) {
      if (await win.webContents.executeJavaScript('typeof window.dshcc === "object"').catch(() => false)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    rendererReady = true
    trySend()
  })
  win.loadFile(entry)

  host = startHost({
    onEvent: (event) => {
      if (!event || typeof event !== 'object') return
      if (event.type === 'session/attached') {
        attached = true
        console.log(`[qna] session attached: ${event.sessionId}`)
        trySend()
      }
      if (event.type === 'session/event') wireEvents.push(event.event)
      if (win && !win.isDestroyed()) win.webContents.send('dsh-cc:host', event)
    },
    onExit: (code) => {
      if (!done) finish(1, `host exited before verification (code ${code})`)
    },
  })

  setTimeout(async () => {
    if (done) return
    try {
      const report = await win.webContents.executeJavaScript(`(() => {
        const user = document.querySelector('.row.user')
        const assistant = document.querySelector('.row.assistant')
        return {
          user: user?.textContent ?? '',
          assistant: assistant?.textContent ?? '',
          composerEmpty: !document.querySelector('.composer textarea')?.value,
        }
      })()`)
      const types = new Set(wireEvents.map((event) => event?.type))
      const hasTurn = types.has('turn/start') && types.has('turn/end')
      const hasAssistant = types.has('assistant/chunk') && types.has('assistant/message')
      const bodyHasPrompt = Array.isArray(requestBody?.messages)
        && requestBody.messages.some((message) => String(message.content ?? '').includes(prompt))
      const ok = requestCount >= 1 && bodyHasPrompt && hasTurn && hasAssistant
        && report.user.includes(prompt) && report.assistant.includes(answer)
        && report.composerEmpty && errors.length === 0
      if (!ok) {
        return finish(1, JSON.stringify({ requestCount, bodyHasPrompt, hasTurn, hasAssistant, report, errors }))
      }
      finish(0, `request=${requestCount}, answer rendered, turn events complete`)
    } catch (error) {
      finish(1, String(error))
    }
  }, 12_000)
})
