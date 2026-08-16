/**
 * Command-menu renderer probe — loads the built React renderer in a hidden
 * window and verifies the slash-command UX without a host:
 *
 *   - typing `/` merges Desktop commands with the official Harness directory;
 *   - `/resume ` shows the argument hint;
 *   - `/help` opens the registry help panel (and is NOT a user message);
 *   - an unknown command renders a local error (and is NOT sent to a host);
 *   - `/model` reaches the command bridge as `command/run`, never as `send`.
 *
 *   npm run probe:command-ui
 */
import { app, BrowserWindow, ipcMain } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const entry = path.join(repoRoot, 'packages', 'desktop', 'dist', 'renderer', 'index.html')
const preload = path.join(repoRoot, 'packages', 'desktop', 'src', 'preload', 'preload.mjs')

if (!existsSync(entry)) {
  console.log('[command-ui] FAIL — built renderer missing. Run `npm run ui:build` first.')
  process.exit(1)
}

const uiCommands = []
ipcMain.on('dsh-cc:ui', (_event, command) => uiCommands.push(command))

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, preload },
  })

  const type = async (text) => {
    await win.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('.composer textarea');
      const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      set.call(ta, ${JSON.stringify(text)});
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return ta.value;
    })()`)
  }

  const key = async (keyName) => {
    await win.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('.composer textarea');
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(keyName)}, bubbles: true, cancelable: true }));
    })()`)
  }

  const dom = () =>
    win.webContents.executeJavaScript(`(() => ({
      menuItems: [...document.querySelectorAll('.slash-item')].map((el) => el.textContent),
      hint: document.querySelector('.slash-hint')?.textContent ?? '',
      helpOpen: !!document.querySelector('.help-panel'),
      notices: [...document.querySelectorAll('.row.notice')].map((el) => el.textContent).join(' | '),
      userRows: document.querySelectorAll('.row.user').length,
      composer: document.querySelector('.composer textarea')?.value ?? '',
      goal: document.querySelector('.goal-card')?.textContent ?? '',
      todos: document.querySelector('.todo-card')?.textContent ?? '',
      plan: document.querySelector('.composer-mode-chip.plan')?.textContent ?? '',
      permission: document.querySelector('.permission-select select')?.value ?? '',
      harnessHelp: [...document.querySelectorAll('.help-item.harness')].map((el) => el.textContent),
      activityButtons: [...document.querySelectorAll('.harness-activity > button')].map((el) => el.textContent),
      jobRows: document.querySelectorAll('.job-row').length,
      subagentRows: document.querySelectorAll('.subagent-row').length,
    }))()`)

  win.webContents.on('did-finish-load', async () => {
    for (let i = 0; i < 50; i++) {
      if (await win.webContents.executeJavaScript('typeof window.dshcc === "object"').catch(() => false)) break
      await sleep(100)
    }

    const sessionId = 'command-ui-session'
    win.webContents.send('dsh-cc:host', { v: 1, type: 'session/attached', sessionId, resumed: false, cwd: 'F:\\workspace' })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'commands/listed', sessionId, items: [
      { name: 'feedback', description: 'record feedback', inputHint: '<text>' },
      { name: 'goal', description: 'manage persistent goal', inputHint: '[objective or action]' },
      { name: 'permission', description: 'switch access preset', inputHint: '[preset]' },
      { name: 'plan', description: 'toggle plan mode', inputHint: '[message or off]' },
    ] })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'permission/state', sessionId, current: 'danger-full-access', options: [
      { value: 'workspace-write', name: 'Workspace Write' },
      { value: 'danger-full-access', name: 'Full Access' },
    ] })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'session/event', sessionId, event: {
      type: 'todo/write', seq: 1, data: { todos: [
        { content: '审计官方能力', status: 'completed' },
        { content: '接通 Desktop UI', status: 'in_progress' },
      ] },
    } })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'session/event', sessionId, event: {
      type: 'goal/change', seq: 2, data: {
        operation: 'create', roundsStarted: 2,
        goal: { id: 'goal-1', revision: 1, objective: '补齐 Harness 工作流能力', phase: 'active', maxGoalRounds: 8 },
      },
    } })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'session/event', sessionId, event: {
      type: 'plan/mode', seq: 3, data: { active: true },
    } })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'jobs/listed', sessionId, items: [
      { id: 'bash-1', kind: 'bash', label: 'npm test', status: 'running', startedAt: Date.now() - 2000 },
      { id: 'bash-2', kind: 'bash', label: 'npm build', status: 'completed', startedAt: Date.now() - 5000, finishedAt: Date.now() - 1000 },
    ] })
    win.webContents.send('dsh-cc:host', { v: 1, type: 'subagents/listed', sessionId, items: [
      { id: 'child-1', parentId: sessionId, depth: 1, kind: 'child', activity: 'running', mode: 'continuable', label: 'Reviewer', hasChildren: false },
    ] })
    await sleep(100)

    await type('/')
    await sleep(50)
    let report = await dom()
    check('typing / merges Desktop and Harness commands', report.menuItems.length === 10)
    check('menu shows /help and /new', report.menuItems.some((t) => t.includes('/help')) && report.menuItems.some((t) => t.includes('/new')))
    check('menu shows official /goal and /plan', report.menuItems.some((t) => t.includes('/goal')) && report.menuItems.some((t) => t.includes('/plan')))
    check('Todo and Goal context cards fold official events', report.todos.includes('1/2') && report.goal.includes('补齐 Harness 工作流能力'))
    check('Plan and permission controls reflect official state', report.plan.includes('Plan') && report.permission === 'danger-full-access')
    check('jobs and subagents only surface as compact activity actions', report.activityButtons.some((text) => text.includes('任务')) && report.activityButtons.some((text) => text.includes('Agent')))
    await win.webContents.executeJavaScript(`document.querySelector('.harness-activity > button').click()`)
    await sleep(50)
    report = await dom()
    check('job popover retains live and settled official records', report.jobRows === 2)
    await win.webContents.executeJavaScript(`document.querySelector('.harness-activity > button').click()`)
    await win.webContents.executeJavaScript(`document.querySelectorAll('.harness-activity > button')[1].click()`)
    await sleep(50)
    report = await dom()
    check('subagent directory renders durable child identity and activity', report.subagentRows === 1)
    await win.webContents.executeJavaScript(`document.querySelectorAll('.harness-activity > button')[1].click()`)

    await type('/resume ')
    await sleep(50)
    report = await dom()
    check('argument hint appears for /resume', report.hint.includes('<sessionId>'))

    await type('/help')
    await key('Enter')
    await sleep(100)
    report = await dom()
    check('/help opens the registry help panel', report.helpOpen)
    check('/help includes live Harness command metadata', report.harnessHelp.some((text) => text.includes('/goal')))
    check('/help is not sent as a user message', report.userRows === 0)
    await key('Escape')
    await sleep(50)
    report = await dom()
    check('Escape closes the help panel', !report.helpOpen)

    await type('/nope')
    await key('Enter')
    await sleep(100)
    report = await dom()
    check('unknown command renders a local error', report.notices.includes('未知命令 /nope'))
    check('unknown command is not a user message', report.userRows === 0)

    const before = uiCommands.length
    await type('/model')
    await key('Enter')
    await sleep(100)
    report = await dom()
    const command = uiCommands[before]
    check('/model reaches the command bridge', command?.type === 'command/run' && command?.text === '/model')
    check('no model command leaked as a user message', report.userRows === 0)

    const beforeOfficial = uiCommands.length
    await type('/goal pause')
    await key('Enter')
    await sleep(100)
    check('official /goal reaches command/run instead of send', uiCommands[beforeOfficial]?.type === 'command/run' && uiCommands[beforeOfficial]?.text === '/goal pause')

    const beforePlan = uiCommands.length
    await win.webContents.executeJavaScript(`document.querySelector('.composer-mode-chip.plan').click()`)
    await sleep(50)
    check('Plan chip exits through official /plan off', uiCommands[beforePlan]?.type === 'command/run' && uiCommands[beforePlan]?.text === '/plan off')

    const beforePermission = uiCommands.length
    await win.webContents.executeJavaScript(`(() => {
      const select = document.querySelector('.permission-select select');
      const set = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
      set.call(select, 'workspace-write');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await sleep(50)
    check('permission control uses official /permission command', uiCommands[beforePermission]?.type === 'command/run' && uiCommands[beforePermission]?.text === '/permission workspace-write')

    console.log(`\n${failures === 0 ? 'COMMAND UI PASS' : `${failures} CHECK(S) FAILED`}`)
    app.exit(failures === 0 ? 0 : 1)
  })

  win.loadFile(entry)
})
