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
import { app, BrowserWindow, ipcMain, Menu } from 'electron'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { startHost } from './host-process.mjs'
import { DesktopTrayController } from './tray-controller.mjs'
import { appUserModelId } from './lifecycle.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

// Stable AppUserModelID: separate dev vs packaged identities so Windows
// notification/taskbar grouping never mixes development and release builds.
app.setAppUserModelId(appUserModelId(app.isPackaged))

/** Built React renderer (Vite output). `npm run desktop` runs ui:build first. */
const rendererEntry = path.join(here, '..', '..', 'dist', 'renderer', 'index.html')

let host
let win
let tray
let shuttingDown = false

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

app.on('before-quit', () => {
  shutdown()
})

app.on('window-all-closed', () => {
  // With "关闭到托盘" enabled the close handler hides the window instead of
  // closing it, so this branch is the ordinary quit path.
  shutdown()
  app.quit()
})
