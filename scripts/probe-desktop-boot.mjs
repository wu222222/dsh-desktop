/**
 * Desktop boot probe — M0 nail B, headless edition.
 *
 * Boots the Agent Host exactly like src/main/main.mjs does (same
 * startHost() → utilityProcess.fork path, same execArgv) but without a
 * BrowserWindow, so the desktop runtime (Electron's embedded Node — v24.x,
 * NOT the system Node) can be smoke-tested from a script:
 *
 *   npm run probe:desktop
 *
 * Success = `hello` + `session/attached` events arrive → exit 0.
 * Any boot error / early host exit → exit 1. No hello within 90s → exit 3.
 *
 * Uses a FAKE key and a throwaway session store by default — the probe
 * never needs a real DEEPSEEK_API_KEY and never touches the shared
 * ~/.dsh-cc/sessions.sqlite.
 */
import { app } from 'electron'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DEEPSEEK_API_KEY ??= 'sk-fake-desktop-probe-000000'
process.env.DSH_CC_SESSION_ROOT ??= join(tmpdir(), 'dsh-desktop-probe.sqlite')

console.log(
  `[probe] electron=${process.versions.electron} node=${process.versions.node} uv=${process.versions.uv}`,
)

const { startHost } = await import('../packages/desktop/src/main/host-process.mjs')

let attached = false
const watchdog = setTimeout(() => {
  console.log('[probe] FAIL — no session/attached within 90s')
  app.exit(3)
}, 90_000)
watchdog.unref()

app.whenReady().then(() => {
  const host = startHost({
    onEvent: (event) => {
      if (event === null || typeof event !== 'object') return
      console.log(`[probe:event] ${JSON.stringify(event).slice(0, 220)}`)
      if (event.type === 'session/attached') {
        attached = true
        console.log(`[probe] PASS — cordis tree up in the Electron runtime, session ${event.sessionId}`)
        host.shutdown()
        setTimeout(() => app.exit(0), 2_500).unref()
      }
    },
    onExit: (code) => {
      console.log(`[probe] host exit code=${code} attached=${attached}`)
      if (!attached) app.exit(1)
    },
  })
  // Keep a reference so lint/GC stay honest; the supervisor owns lifecycle.
  void host
})
