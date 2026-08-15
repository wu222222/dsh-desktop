/**
 * dsh-cc desktop — Electron main process (M0 spike).
 *
 * Process model: main (window/tray/lifecycle) ⇄ utilityProcess (Agent
 * Host: the DSH cordis tree) ⇄ renderer (spike transcript UI). Events flow
 * host → main → renderer; commands flow renderer → main → host.
 */
import { app, BrowserWindow, ipcMain } from 'electron'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { startHost } from './host-process.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

/** Built React renderer (Vite output). `npm run desktop` runs ui:build first. */
const rendererEntry = path.join(here, '..', '..', 'dist', 'renderer', 'index.html')

let host
let win

function createWindow() {
  win = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 720,
    minHeight: 480,
    title: 'dsh-cc desktop (M0 spike)',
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
      : // Renderer not built yet — load the legacy DOM spike so the window is
        // never blank; `npm run desktop` builds the React renderer first.
        path.join(here, '..', 'renderer', 'index.html'),
  )
  win.on('closed', () => {
    win = undefined
  })
}

function forwardToRenderer(event) {
  if (win && !win.isDestroyed()) win.webContents.send('dsh-cc:host', event)
}

app.whenReady().then(() => {
  try {
    host = startHost({
      onEvent: forwardToRenderer,
      onExit: (code) => {
        forwardToRenderer({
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
    app.whenReady().then(() => {
      createWindow()
      forwardToRenderer({ v: 1, type: 'error', where: 'host-fork', message })
    })
    createWindow()
    return
  }
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

ipcMain.on('dsh-cc:ui', (_ipcEvent, command) => {
  if (host) host.send(command)
})

app.on('window-all-closed', () => {
  if (host) host.shutdown()
  app.quit()
})
