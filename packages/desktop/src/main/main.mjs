/**
 * dsh-cc desktop — Electron main process.
 *
 * Process model: main (window/tray/lifecycle) ⇄ utilityProcess (Agent
 * Host: the DSH cordis tree) ⇄ renderer (React UI). Events flow
 * host → main → renderer; commands flow renderer → main → host.
 *
 * Tray/notification policy lives in tray-controller.mjs. Default window
 * close still quits; "关闭到托盘" is opt-in.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { startHost } from './host-process.mjs'
import { DesktopTrayController } from './tray-controller.mjs'
import { appUserModelId } from './lifecycle.mjs'
import { NativeSessionState } from './native-session-state.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

// Do not share Electron's generic `%APPDATA%\\Electron` cache with unrelated
// apps or older probes. A dedicated userData root also makes packaged/dev
// instances predictable; tests can override it with DSH_DESKTOP_USER_DATA.
app.setPath(
  'userData',
  process.env.DSH_DESKTOP_USER_DATA || path.join(app.getPath('appData'), 'dsh-cc-desktop'),
)

// Some Windows environments ship an Electron GPU process that cannot load
// its native graphics dependency (exit code 0xC0000135). The conversation UI
// does not require hardware acceleration, so keep startup deterministic by
// disabling it by default. Set DSH_DESKTOP_GPU=1 to opt back in when the host
// machine has a healthy Electron GPU stack.
if (process.env.DSH_DESKTOP_GPU !== '1') {
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-gpu')
  app.commandLine.appendSwitch('disable-gpu-compositing')
  app.commandLine.appendSwitch('in-process-gpu')
}

// Stable AppUserModelID: separate dev vs packaged identities so Windows
// notification/taskbar grouping never mixes development and release builds.
app.setAppUserModelId(appUserModelId(app.isPackaged))

/** Built React renderer (Vite output). `npm run desktop` runs ui:build first. */
const rendererEntry = path.join(here, '..', '..', 'dist', 'renderer', 'index.html')

let host
let win
let tray
let shuttingDown = false
const nativeSessions = new NativeSessionState()

function createWindow() {
  win = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 720,
    minHeight: 480,
    title: 'dsh-cc desktop',
    backgroundColor: '#10141a',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      // ESM preload requires sandbox off; the preload surface stays a
      // contextBridge whitelist either way.
      sandbox: false,
      preload: path.join(here, '..', 'preload', 'preload.mjs'),
    },
  })
  win.loadFile(
    existsSync(rendererEntry)
      ? rendererEntry
      : path.join(here, '..', 'renderer', 'index.html'),
  )
  tray?.attachWindow(win)
  win.on('closed', () => {
    win = undefined
  })
}

function forwardToRenderer(event) {
  if (win && !win.isDestroyed()) win.webContents.send('dsh-cc:host', event)
}

function forwardEverywhere(event) {
  nativeSessions.observe(event)
  forwardToRenderer(event)
  try {
    tray?.handleHostEvent(event)
  } catch (error) {
    console.error('[tray]', error)
  }
}

function sendHost(command) {
  try {
    host?.send(command)
  } catch (error) {
    console.error('[host-send]', error)
  }
}

function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  try {
    tray?.destroy()
  } catch (error) {
    console.error('[tray-cleanup]', error)
  }
  try {
    host?.shutdown()
  } catch (error) {
    console.error('[host-cleanup]', error)
  }
}

app.whenReady().then(() => {
  // The product UI owns all commands; remove Chromium's default File/Edit…
  // menu so the conversation workspace gets the full window chrome.
  Menu.setApplicationMenu(null)
  tray = new DesktopTrayController({
    getWindow: () => win,
    createWindow,
    sendCommand: sendHost,
    isDev: !app.isPackaged,
  })

  createWindow()

  try {
    host = startHost({
      onEvent: forwardEverywhere,
      onExit: (code) => {
        forwardEverywhere({
          v: 1,
          type: 'error',
          where: 'host-lifecycle',
          message: `agent host exited (code ${code}) — restart the app to reboot the tree`,
        })
      },
    })
  } catch (error) {
    // Worker entry missing — still open the window so the error is visible.
    const message = error instanceof Error ? error.message : String(error)
    forwardEverywhere({ v: 1, type: 'error', where: 'host-fork', message })
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

ipcMain.on('dsh-cc:ui', (_ipcEvent, command) => {
  sendHost(command)
})

ipcMain.handle('dsh-cc:open-path', async (_ipcEvent, requestedPath) => {
  const allowed = nativeSessions.openablePath(requestedPath)
  if (allowed === undefined) return { ok: false, message: '该路径不是当前会话成功生成的文件' }
  const error = await shell.openPath(allowed)
  return error === '' ? { ok: true, message: '已打开' } : { ok: false, message: error }
})

ipcMain.handle('dsh-cc:export-session', async (_ipcEvent, sessionId) => {
  const selected = nativeSessions.exportSnapshot(sessionId)
  if (selected === undefined) return { ok: false, message: '找不到当前选择的会话' }
  const result = await dialog.showSaveDialog(win, {
    title: '导出会话事件',
    defaultPath: `dsh-session-${String(selected.sessionId).slice(0, 12)}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  })
  if (result.canceled || !result.filePath) return { ok: false, message: '已取消导出' }
  const artifact = {
    format: 'dsh-desktop-session-events/v1',
    exportedAt: new Date().toISOString(),
    session: {
      sessionId: selected.sessionId,
      source: selected.source,
      ...(selected.title ? { title: selected.title } : {}),
      ...(selected.cwd ? { cwd: selected.cwd } : {}),
    },
    events: selected.events,
  }
  await writeFile(result.filePath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8')
  return { ok: true, message: `已导出 ${selected.events.length} 条事件` }
})

ipcMain.handle('dsh-cc:choose-workspace', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: '选择新会话工作目录',
    properties: ['openDirectory', 'createDirectory'],
  })
  return result.canceled || result.filePaths.length === 0
    ? { ok: false, message: '已取消选择' }
    : { ok: true, path: result.filePaths[0] }
})

app.on('before-quit', () => {
  shutdown()
})

app.on('window-all-closed', () => {
  // With "关闭到托盘" enabled the close handler hides the window instead of
  // closing it, so this branch is the ordinary quit path.
  shutdown()
  app.quit()
})
