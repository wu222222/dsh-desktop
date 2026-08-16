/** Official attachment-store probe: renderer-style base64 draft -> durable
 * ImageAttachmentRef in the session log -> authorized byte readback. */
import { app } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const dshHome = mkdtempSync(path.join(tmpdir(), 'dsh-attachment-probe-'))
process.env.DSH_HOME = dshHome
process.env.DSH_CC_SESSION_ROOT = path.join(dshHome, 'sessions.sqlite')
process.env.DEEPSEEK_API_KEY = 'sk-fake-attachment-probe-000000'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const { startHost } = await import(pathToFileURL(path.join(process.cwd(), 'packages', 'desktop', 'src', 'main', 'host-process.mjs')).href)

let failures = 0
const checks = (name, condition) => {
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${name}`)
  if (!condition) failures++
}
const waitFor = (predicate, timeoutMs, label) => new Promise((resolve, reject) => {
  const deadline = Date.now() + timeoutMs
  const timer = setInterval(() => {
    const value = predicate()
    if (value !== undefined) { clearInterval(timer); resolve(value) }
    else if (Date.now() > deadline) { clearInterval(timer); reject(new Error(`timeout: ${label}`)) }
  }, 40)
})

let attached
let userMessage
let readback
const rejected = []
let host

app.whenReady().then(async () => {
  host = startHost({
    onEvent: (event) => {
      if (event?.type === 'session/attached') attached = event.sessionId
      if (event?.type === 'session/event' && event.event?.type === 'user/message') {
        if (event.event.data?.source?.kind === 'user' && event.event.data?.content?.some?.((block) => block.type === 'image')) userMessage = event.event
      }
      if (event?.type === 'attachment/data') readback = event
      if (event?.type === 'send/rejected') rejected.push(event)
    },
    onExit: () => {},
  })

  try {
    await waitFor(() => attached, 90_000, 'attach')
    host.send({
      v: 1,
      type: 'send',
      text: '请描述这张测试图片',
      images: [{ mediaType: 'image/png', base64: PNG, name: 'pixel.png' }],
    })
    const event = await waitFor(() => userMessage, 30_000, 'user message with attachment')
    const image = event.data.content.find((block) => block.type === 'image')
    checks('draft is replaced by a durable image block', image?.attachment?.attachmentId?.startsWith('sha256:'))
    checks('session log never contains base64 bytes or a local path', !JSON.stringify(event).includes(PNG) && !JSON.stringify(event).includes(dshHome))
    checks('validated metadata records the original name and dimensions', image?.attachment?.name === 'pixel.png' && image?.attachment?.width === 1 && image?.attachment?.height === 1)
    checks('send was not rejected', rejected.length === 0)

    host.send({ v: 1, type: 'attachment/read', requestId: 'read-1', attachment: image.attachment })
    const data = await waitFor(() => readback, 20_000, 'attachment readback')
    checks('authorized readback returns the same immutable bytes', data.base64 === PNG && data.mediaType === 'image/png')
    console.log(`\n${failures === 0 ? 'ATTACHMENT HOST PASS' : `${failures} CHECK(S) FAILED`}`)
    host.shutdown()
    setTimeout(() => app.exit(failures === 0 ? 0 : 1), 1_000)
  } catch (error) {
    console.log('[attachment-host] FAIL —', String(error))
    try { host.shutdown() } catch {}
    app.exit(1)
  }
})

setTimeout(() => app.exit(3), 150_000).unref()
