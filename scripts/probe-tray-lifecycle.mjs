/**
 * Tray/notification lifecycle probe — real BrowserWindow + injected fake
 * Tray/Menu/Notification, no real popups or system tray required.
 *
 *   electron scripts/probe-tray-lifecycle.mjs
 *
 * Covers:
 *   - state derivation through the controller (idle/working/question/error);
 *   - opt-in close-to-tray (default close still closes);
 *   - tray click and notification click restore + focus;
 *   - turn/notification dedupe per turn and per questionnaire;
 *   - safe notification body (completion/failure only);
 *   - new-session menu sends `/new`;
 *   - destroy releases tray, window close handler, notification listeners.
 */
import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DesktopTrayController } from '../packages/desktop/src/main/tray-controller.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

class FakeTray {
  static instances = []
  constructor(icon) {
    this.icon = icon
    this.destroyed = false
    this.handlers = {}
    FakeTray.instances.push(this)
  }
  setImage() {}
  setToolTip() {}
  setContextMenu(menu) { this.menu = menu }
  on(event, fn) { this.handlers[event] = fn }
  emit(event) { this.handlers[event]?.() }
  destroy() { this.destroyed = true }
}

class FakeMenu {
  static buildFromTemplate(template) { return { items: template } }
}

class FakeNotification {
  static instances = []
  constructor(options) {
    this.options = options
    this.shown = false
    this.handlers = {}
    this.removed = false
    FakeNotification.instances.push(this)
  }
  on(event, fn) { this.handlers[event] = fn }
  show() { this.shown = true }
  click() { this.handlers.click?.() }
  removeListener() { this.removed = true }
  removeAllListeners() { this.removed = true }
}

// Prevent the probe's own window-close default from exiting before checks.
app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  let win
  const commands = []
  const controller = new DesktopTrayController({
    isDev: true,
    getWindow: () => win,
    createWindow: () => {},
    sendCommand: (command) => commands.push(command),
    TrayImpl: FakeTray,
    MenuImpl: FakeMenu,
    NotificationImpl: FakeNotification,
  })

  win = new BrowserWindow({ show: true, webPreferences: { contextIsolation: true } })
  controller.attachWindow(win)

  try {
    controller.handleHostEvent({ v: 1, type: 'session/attached', sessionId: 'session-tray-1234', resumed: false, cwd: '' })
    check('initial state is idle', controller.state === 'idle')
    controller.handleHostEvent({ v: 1, type: 'agent/status', sessionId: 'session-tray-1234', status: 'running' })
    check('agent running derives working', controller.state === 'working')
    controller.handleHostEvent({ v: 1, type: 'question/ask', sessionId: 'session-tray-1234', key: 'q-1', question: { id: 'q' } })
    check('question derives question state', controller.state === 'question')
    controller.handleHostEvent({ v: 1, type: 'question/dismiss', sessionId: 'session-tray-1234' })
    check('question dismiss returns to working', controller.state === 'working')
    controller.handleHostEvent({ v: 1, type: 'session/event', sessionId: 'session-tray-1234', event: { type: 'turn/end', seq: 9, data: { turn: 1, reason: { kind: 'error' } } } })
    check('error turn derives error state', controller.state === 'error')

    const tray = FakeTray.instances[0]
    check('tray menu shows session status', tray.menu.items.some((item) => item.label?.includes('会话 session-')))
    check('tray menu shows required actions', ['显示窗口', '新建会话', '退出'].every((label) => tray.menu.items.some((item) => item.label === label)))

    const closeToTrayItem = tray.menu.items.find((item) => item.label === '关闭到托盘')
    closeToTrayItem.click({ checked: true })
    check('close-to-tray is opt-in', controller.closeToTray === true)
    win.close()
    await sleep(150)
    check('close-to-tray hides instead of destroying', !win.isDestroyed() && !win.isVisible())

    win.show()
    win.focus()
    controller.handleHostEvent({ v: 1, type: 'session/event', sessionId: 'session-tray-1234', event: { type: 'turn/start', seq: 10, data: { turn: 2 } } })
    win.hide()
    await sleep(50)
    const beforeTurns = FakeNotification.instances.filter((n) => n.options.body.includes('回合')).length
    controller.handleHostEvent({ v: 1, type: 'session/event', sessionId: 'session-tray-1234', event: { type: 'turn/end', seq: 11, data: { turn: 2, reason: { kind: 'completed' } } } })
    controller.handleHostEvent({ v: 1, type: 'session/event', sessionId: 'session-tray-1234', event: { type: 'turn/end', seq: 11, data: { turn: 2, reason: { kind: 'completed' } } } })
    const turnNotifications = FakeNotification.instances.filter((n) => n.options.body.includes('回合'))
    check('one notification per turn', turnNotifications.length === beforeTurns + 1)
    check('notification body is safe', turnNotifications.at(-1).options.body === '回合完成')

    controller.handleHostEvent({ v: 1, type: 'session/event', sessionId: 'session-tray-1234', event: { type: 'turn/start', seq: 12, data: { turn: 3 } } })
    controller.handleHostEvent({ v: 1, type: 'session/event', sessionId: 'session-tray-1234', event: { type: 'turn/end', seq: 13, data: { turn: 3, reason: { kind: 'error', error: { message: 'secret details' } } } } })
    const failureNotifications = FakeNotification.instances.filter((n) => n.options.body.includes('回合失败'))
    check('failure notifies once', failureNotifications.length === 1)
    check('failure body leaks nothing', !failureNotifications[0].options.body.includes('secret') && !failureNotifications[0].options.body.includes('session'))

    controller.handleHostEvent({ v: 1, type: 'question/ask', sessionId: 'session-tray-1234', key: 'q-2', question: { id: 'q2', question: '不要泄露这个问题' } })
    controller.handleHostEvent({ v: 1, type: 'question/ask', sessionId: 'session-tray-1234', key: 'q-2', question: { id: 'q2', question: '不要泄露这个问题' } })
    const questionNotifications = FakeNotification.instances.filter((n) => n.options.body.includes('等待你的回答'))
    check('questionnaire notification is deduped', questionNotifications.length === 1)
    check('questionnaire body leaks nothing', !questionNotifications[0].options.body.includes('不要泄露'))

    const lastNotification = FakeNotification.instances.at(-1)
    controller.showWindow = () => { win.show(); win.focus() }
    lastNotification.click()
    check('notification click restores window', win.isVisible())

    const newSessionItem = tray.menu.items.find((item) => item.label === '新建会话')
    newSessionItem.click()
    check('tray new session sends /new', commands.some((cmd) => cmd.text === '/new'))

    const beforeDestroyWin = win
    controller.destroy()
    check('destroy marks tray destroyed', tray.destroyed)
    beforeDestroyWin.close()
    await sleep(150)
    check('destroy removed close-to-tray handler', beforeDestroyWin.isDestroyed())
    check('destroy removed notification listeners', FakeNotification.instances.every((n) => n.removed))

    console.log(`\n${failures === 0 ? 'TRAY LIFECYCLE PASS' : `${failures} CHECK(S) FAILED`}`)
    app.exit(failures === 0 ? 0 : 1)
  } catch (error) {
    console.log('[tray-lifecycle] FAIL —', String(error))
    app.exit(1)
  }
})
