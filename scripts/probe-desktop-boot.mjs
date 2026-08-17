/**
 * Desktop boot + send probe — M0 nail B, headless edition.
 *
 * Boots the Agent Host exactly like src/main/main.mjs does (same
 * startHost() → utilityProcess.fork path, same execArgv) but without a
 * BrowserWindow, so the desktop runtime (Electron's embedded Node — v24.x,
 * NOT the system Node) can be smoke-tested from a script:
 *
 *   npm run probe:desktop
 *
 * Two phases:
 *   1. boot    — `hello` + `session/attached` must arrive.
 *   2. send    — a message is driven through host.send(); a full turn
 *                (turn/start → … → turn/end) must flow back over the port.
 *
 * With the default FAKE key the turn ends in a 401 error turn — that is a
 * PASS for the loop (it proves renderer→host→LLM→host→renderer all wire up);
 * set a real DEEPSEEK_API_KEY to also see text-delta streaming. Never
 * touches the shared ~/.dsh-cc/sessions.sqlite (throwaway store).
 *
 * exit 0 = loop proven · 1 = early host exit · 3 = timeout.
 */
import { app } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

app.disableHardwareAcceleration()
app.commandLine.appendSwitch('disable-gpu')
app.commandLine.appendSwitch('disable-gpu-compositing')
app.commandLine.appendSwitch('in-process-gpu')

const realKey = process.env.DEEPSEEK_API_KEY !== undefined && process.env.DEEPSEEK_API_KEY !== ''
const probeHome = mkdtempSync(join(tmpdir(), 'dsh-desktop-boot-'))
process.env.DEEPSEEK_API_KEY ??= 'sk-fake-desktop-probe-000000'
process.env.DSH_HOME = probeHome
process.env.DSH_DESKTOP_USER_DATA = probeHome
process.env.DSH_CC_SESSION_ROOT = join(probeHome, 'sessions.sqlite')

console.log(
  `[probe] electron=${process.versions.electron} node=${process.versions.node} uv=${process.versions.uv} key=${realKey ? 'real' : 'fake'}`,
)

const { startHost } = await import('../packages/desktop/src/main/host-process.mjs')

let host
let attached = false
let sent = false
let sawTurnStart = false
let sawTurnEnd = false
let streamedChars = 0
let turnError

const watchdog = setTimeout(() => {
  console.log(`[probe] FAIL — timeout (attached=${attached} sent=${sent} turnStart=${sawTurnStart} turnEnd=${sawTurnEnd})`)
  app.exit(3)
}, 90_000)
watchdog.unref()

function finish(code, verdict) {
  console.log(`[probe] ${verdict}`)
  try { host?.shutdown() } catch {}
  setTimeout(() => app.exit(code), 2_000).unref()
}

app.whenReady().then(() => {
  host = startHost({
    onEvent: (event) => {
      if (event === null || typeof event !== 'object') return
      const brief = JSON.stringify(event).slice(0, 200)
      if (event.type !== 'session/event') console.log(`[probe:event] ${brief}`)

      if (event.type === 'session/attached' && !attached) {
        attached = true
        console.log(`[probe] boot OK — session ${event.sessionId}; now sending a turn…`)
        sent = true
        host.send({ v: 1, type: 'send', text: '你好，介绍一下你自己' })
        return
      }

      if (event.type === 'session/event') {
        const wire = event.event ?? {}
        if (wire.type === 'turn/start') sawTurnStart = true
        if (wire.type === 'assistant/chunk') {
          const chunk = wire.data?.chunk
          if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
            streamedChars += chunk.text.length
            if (streamedChars <= 60) process.stdout.write(chunk.text)
          }
          if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') {
            turnError = chunk.reason.failure?.message ?? 'turn error'
          }
        }
        if (wire.type === 'turn/end' && !sawTurnEnd) {
          sawTurnEnd = true
          if (streamedChars > 0) {
            finish(0, `PASS — streamed ${streamedChars} chars of real text through the Electron loop`)
          } else if (turnError !== undefined) {
            finish(0, `PASS — full turn loop proven (fake key surfaced expected error: ${turnError})`)
          } else {
            finish(0, 'PASS — turn completed')
          }
        }
      }
    },
    onExit: (code) => {
      console.log(`[probe] host exit code=${code} attached=${attached} sent=${sent}`)
      if (!sawTurnEnd) app.exit(1)
    },
  })
})
