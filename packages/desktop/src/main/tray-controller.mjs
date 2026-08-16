/**
 * Electron tray + notification controller.
 *
 * Default close still QUITS the app. Only after the user enables the tray
 * menu's "关闭到托盘" checkbox does the window close button hide instead —
 * no silent zombie process, no accidental tray-only startup.
 */
import { app, Menu, nativeImage, Notification, Tray } from 'electron'
import {
  STATE_LABELS,
  foldLifecycleEvent,
  questionNotificationKey,
  turnNotificationKey,
  turnNotificationMessage,
} from './lifecycle.mjs'

const COLORS = {
  idle: [0x7f, 0xb2, 0xe5],
  working: [0xe5, 0xc0, 0x7f],
  question: [0xa8, 0xcc, 0xec],
  error: [0xe5, 0x8f, 0x8f],
}

/** Build a solid-color tray icon (1×1 RGBA bitmap resized to 16×16). */
export function buildStateIcon(state) {
  const rgb = COLORS[state] ?? COLORS.idle
  const bitmap = Buffer.from([...rgb, 255])
  const image = nativeImage.createFromBitmap(bitmap, { width: 1, height: 1 })
  return image.resize({ width: 16, height: 16, quality: 'best' })
}

export class DesktopTrayController {
  constructor(options) {
    this.isDev = options.isDev ?? !app.isPackaged
    this.getWindow = options.getWindow
    this.createWindow = options.createWindow
    this.sendCommand = options.sendCommand ?? (() => {})
    this.TrayImpl = options.TrayImpl ?? Tray
    this.MenuImpl = options.MenuImpl ?? Menu
    this.NotificationImpl = options.NotificationImpl ?? Notification
    this.state = 'idle'
    this.agentWorking = false
    this.sessionId = ''
    this.closeToTray = false
    this.isQuitting = false
    this.win = undefined
    this.tray = undefined
    this.notifiedTurns = new Set()
    this.notifiedQuestions = new Set()
    this.currentNotification = undefined
    this.currentNotificationClick = undefined
    this.detachWindow = () => {}
    this.createTray()
  }

  attachWindow(win) {
    if (this.win !== undefined) this.detachWindow()
    this.win = win
    const onClose = (event) => {
      if (this.isQuitting || !this.closeToTray) return
      event.preventDefault()
      this.win?.hide()
      this.updateTray()
    }
    win.on('close', onClose)
    this.detachWindow = () => {
      if (win !== undefined && !win.isDestroyed()) win.removeListener('close', onClose)
    }
    this.updateTray()
  }

  handleHostEvent(event) {
    if (event === null || typeof event !== 'object') return
    if (event.type === 'session/attached' && typeof event.sessionId === 'string') {
      this.sessionId = event.sessionId
    }
    const context = { state: this.state, agentWorking: this.agentWorking }
    foldLifecycleEvent(context, event)
    this.state = context.state
    this.agentWorking = context.agentWorking

    this.updateTray()

    if (event.type === 'question/ask') {
      const key = questionNotificationKey(event)
      if (key !== undefined && !this.notifiedQuestions.has(key)) {
        const message = { title: 'dsh-cc desktop', body: '模型正在等待你的回答' }
        if (this.maybeNotify(key, this.notifiedQuestions, message)) {
          // key recorded by maybeNotify
        }
      }
      return
    }
    if (event.type === 'question/dismiss') {
      try {
        this.currentNotification?.removeAllListeners?.('click')
      } catch {
        // best effort
      }
      this.currentNotification = undefined
      this.currentNotificationClick = undefined
      return
    }
    if (event.type === 'session/event') {
      const wire = event.event
      if (wire?.type !== 'turn/end') return
      const key = turnNotificationKey(event.sessionId, wire.data?.turn)
      const message = turnNotificationMessage(wire.data?.reason?.kind)
      if (key !== undefined && message !== undefined && !this.notifiedTurns.has(key)) {
        this.maybeNotify(key, this.notifiedTurns, message)
      }
      return
    }
  }

  maybeNotify(key, seen, message) {
    if (!this.shouldNotify() || seen.has(key)) return false
    seen.add(key)
    try {
      const notification = new this.NotificationImpl({ title: message.title, body: message.body, silent: true })
      const onClick = () => this.showWindow()
      notification.on('click', onClick)
      notification.show()
      if (this.currentNotification !== undefined) {
        this.currentNotification.removeListener?.('click', this.currentNotificationClick)
      }
      this.currentNotification = notification
      this.currentNotificationClick = onClick
      return true
    } catch {
      seen.delete(key)
      return false
    }
  }

  shouldNotify() {
    const win = this.win
    if (win === undefined || win.isDestroyed()) return false
    return !win.isVisible() || !win.isFocused()
  }

  showWindow() {
    let win = this.getWindow()
    if (win === undefined || win.isDestroyed()) {
      this.createWindow()
      win = this.getWindow()
    }
    if (win === undefined) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    this.updateTray()
  }

  setCloseToTray(enabled) {
    this.closeToTray = Boolean(enabled)
    this.updateTray()
  }

  newSession() {
    this.showWindow()
    try {
      this.sendCommand({ v: 1, type: 'command/run', requestId: `tray-${Math.random().toString(16).slice(2)}`, text: '/new' })
    } catch {
      // Host is shutting down; window state will surface the error.
    }
  }

  quit() {
    this.isQuitting = true
    this.destroy()
    app.quit()
  }

  destroy() {
    this.detachWindow()
    try {
      this.tray?.destroy()
    } catch {
      // best effort
    }
    this.tray = undefined
    try {
      this.currentNotification?.removeAllListeners?.('click')
    } catch {
      // best effort
    }
    this.currentNotification = undefined
    this.currentNotificationClick = undefined
  }

  updateTray() {
    if (this.tray === undefined) return
    const icon = buildStateIcon(this.state)
    this.tray.setImage?.(icon)
    this.tray.setToolTip?.(`dsh-cc desktop · ${STATE_LABELS[this.state] ?? this.state}`)
    this.tray.setContextMenu?.(this.buildMenu())
  }

  buildMenu() {
    const sessionLabel = this.sessionId === ''
      ? '尚无会话'
      : `会话 ${this.sessionId.slice(0, 8)}… · ${STATE_LABELS[this.state] ?? this.state}`
    const template = [
      { label: '显示窗口', click: () => this.showWindow() },
      { label: sessionLabel, enabled: false },
      { type: 'separator' },
      { label: '新建会话', click: () => this.newSession() },
      { label: '关闭到托盘', type: 'checkbox', checked: this.closeToTray, click: (item) => this.setCloseToTray(item.checked) },
      { type: 'separator' },
      { label: '退出', click: () => this.quit() },
    ]
    return this.MenuImpl.buildFromTemplate(template)
  }

  createTray() {
    const icon = buildStateIcon(this.state)
    this.tray = new this.TrayImpl(icon)
    this.tray.on?.('click', () => this.showWindow())
    this.tray.on?.('double-click', () => this.showWindow())
    this.updateTray()
  }
}
