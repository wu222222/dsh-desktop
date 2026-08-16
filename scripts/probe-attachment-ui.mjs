/** Renderer attachment probe: clipboard image draft, image-only send, lazy
 * history readback and lightbox. No Host or API call. */
import { app, BrowserWindow, ipcMain } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const entry = path.join(root, 'packages', 'desktop', 'dist', 'renderer', 'index.html')
const preload = path.join(root, 'packages', 'desktop', 'src', 'preload', 'preload.mjs')
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
if (!existsSync(entry)) process.exit(1)

const commands = []
ipcMain.on('dsh-cc:ui', (_event, command) => commands.push(command))
let failures = 0
const check = (name, condition) => {
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${name}`)
  if (!condition) failures++
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

app.whenReady().then(() => {
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, preload } })
  win.webContents.on('did-finish-load', async () => {
    win.webContents.send('dsh-cc:host', { v: 1, type: 'session/attached', sessionId: 'attachment-ui', resumed: false, cwd: 'F:\\workspace' })
    await sleep(100)
    await win.webContents.executeJavaScript(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(PNG)}), c => c.charCodeAt(0));
      const file = new File([bytes], 'pixel.png', { type: 'image/png' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      document.querySelector('.composer textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    })()`)
    await sleep(150)
    let report = await win.webContents.executeJavaScript(`(() => ({
      drafts: document.querySelectorAll('.draft-image').length,
      sendDisabled: document.querySelector('.send-btn').disabled,
    }))()`)
    check('pasted image appears in the draft rail', report.drafts === 1)
    check('image-only message enables Send', report.sendDisabled === false)

    await win.webContents.executeJavaScript(`document.querySelector('.send-btn').click()`)
    await sleep(80)
    const sent = commands.find((command) => command.type === 'send')
    check('image-only send carries one base64 draft', sent?.text === '' && sent?.images?.length === 1 && sent.images[0].base64 === PNG)
    report = await win.webContents.executeJavaScript(`document.querySelectorAll('.draft-image').length`)
    check('accepted draft clears from the composer', report === 0)

    const attachment = { attachmentId: 'sha256:probe', mediaType: 'image/png', bytes: 68, width: 1, height: 1, name: 'pixel.png' }
    win.webContents.send('dsh-cc:host', { v: 1, type: 'session/event', sessionId: 'attachment-ui', event: {
      type: 'user/message', seq: 4, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '图片消息' }, { type: 'image', attachment }] },
    } })
    await sleep(100)
    const read = commands.find((command) => command.type === 'attachment/read')
    check('history image is lazily resolved through Host', read?.attachment?.attachmentId === 'sha256:probe')
    win.webContents.send('dsh-cc:host', { v: 1, type: 'attachment/data', requestId: read.requestId, attachmentId: 'sha256:probe', mediaType: 'image/png', base64: PNG })
    await sleep(100)
    report = await win.webContents.executeJavaScript(`(() => ({
      images: document.querySelectorAll('.message-image img').length,
      src: document.querySelector('.message-image img')?.getAttribute('src') ?? '',
    }))()`)
    check('resolved image renders from an in-memory data URL', report.images === 1 && report.src.startsWith('data:image/png;base64,'))
    await win.webContents.executeJavaScript(`document.querySelector('.message-image').click()`)
    await sleep(30)
    check('clicking history image opens the lightbox', await win.webContents.executeJavaScript(`!!document.querySelector('.image-lightbox')`))
    console.log(`\n${failures === 0 ? 'ATTACHMENT UI PASS' : `${failures} CHECK(S) FAILED`}`)
    app.exit(failures === 0 ? 0 : 1)
  })
  win.loadFile(entry)
})
